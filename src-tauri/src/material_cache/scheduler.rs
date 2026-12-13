use super::{
    busy,
    format::{Digest, MAX_PIXELS},
    Pixels, Store,
};
use std::{
    collections::{HashMap, VecDeque},
    io,
    sync::{Arc, Mutex},
};
use tokio::sync::{watch, Notify};

pub const STAGING_BYTES: usize = 96 * 1024 * 1024;
const READ_WAITERS: usize = 32;
type Outcome = Option<Arc<Delivery>>;
type Key = (u64, Digest, usize);

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Priority {
    Background,
    Scene,
    Selected,
}

pub struct Delivery {
    pub(super) pixels: Pixels,
    _lease: Slot,
}

impl AsRef<[u8]> for Delivery {
    fn as_ref(&self) -> &[u8] {
        &self.pixels.bytes
    }
}

impl Delivery {
    pub fn metrics(&self) -> super::Metrics {
        self.pixels.metrics
    }

    pub fn layout(&self) -> super::Layout {
        self.pixels.layout
    }
}

pub struct Scheduler {
    limit: usize,
    dispatch: Mutex<Dispatch>,
    wake: Notify,
    inflight: Mutex<HashMap<Key, watch::Receiver<Outcome>>>,
}

#[derive(Default)]
struct Dispatch {
    serial: u64,
    active: usize,
    writing: bool,
    staging: usize,
    waiting: VecDeque<Job>,
}

#[derive(Clone, Copy)]
struct Job {
    id: u64,
    priority: Priority,
    write: bool,
    bytes: usize,
}

struct Waiter {
    owner: Arc<Scheduler>,
    id: u64,
}

impl Drop for Waiter {
    fn drop(&mut self) {
        self.owner.dispatch.lock().expect("cache scheduler").waiting.retain(|job| job.id != self.id);
        self.owner.wake.notify_waiters();
    }
}

pub struct Slot {
    owner: Arc<Scheduler>,
    job: Job,
}

impl Drop for Slot {
    fn drop(&mut self) {
        let mut dispatch = self.owner.dispatch.lock().expect("cache scheduler");
        dispatch.active -= 1;
        dispatch.staging -= self.job.bytes;
        if self.job.write {
            dispatch.writing = false;
        }
        drop(dispatch);
        self.owner.wake.notify_waiters();
    }
}

impl Scheduler {
    #[cfg(all(test, any(windows, target_os = "linux")))]
    pub fn counts(&self) -> (usize, usize, usize) {
        let state = self.dispatch.lock().unwrap();
        (state.active, state.waiting.len(), state.staging)
    }

    pub fn new(limit: usize) -> Arc<Self> {
        Arc::new(Self {
            limit: limit.clamp(1, 2),
            dispatch: Mutex::new(Dispatch::default()),
            wake: Notify::new(),
            inflight: Mutex::new(HashMap::new()),
        })
    }

    pub async fn acquire(self: &Arc<Self>, priority: Priority, write: bool, bytes: usize) -> io::Result<Slot> {
        self.acquire_until(priority, write, bytes, || true).await
    }

    async fn acquire_until(
        self: &Arc<Self>,
        priority: Priority,
        write: bool,
        bytes: usize,
        keep: impl Fn() -> bool,
    ) -> io::Result<Slot> {
        if bytes == 0 || bytes > MAX_PIXELS {
            return Err(busy());
        }
        let job = {
            let mut dispatch = self.dispatch.lock().expect("cache scheduler");
            let queued = dispatch.waiting.iter().filter(|job| job.write == write).count();
            if queued >= (if write { 1 } else { READ_WAITERS }) || (write && dispatch.staging + bytes > STAGING_BYTES) {
                return Err(busy());
            }
            dispatch.serial += 1;
            let job = Job { id: dispatch.serial, priority, write, bytes };
            dispatch.waiting.push_back(job);
            job
        };
        let _waiter = Waiter { owner: self.clone(), id: job.id };
        loop {
            if !keep() {
                return Err(busy());
            }
            let wake = self.wake.notified();
            tokio::pin!(wake);
            wake.as_mut().enable();
            {
                let mut state = self.dispatch.lock().expect("cache scheduler");
                let next = state
                    .waiting
                    .iter()
                    .enumerate()
                    .filter(|(_, job)| (!job.write || !state.writing) && state.staging + job.bytes <= STAGING_BYTES)
                    .max_by_key(|(_, job)| (job.priority, std::cmp::Reverse(job.id)));
                if let Some((index, next)) = next {
                    if next.id == job.id && state.active < self.limit {
                        state.waiting.remove(index);
                        state.active += 1;
                        state.staging += job.bytes;
                        state.writing |= job.write;
                        return Ok(Slot { owner: self.clone(), job });
                    }
                }
            }
            let _ = tokio::time::timeout(std::time::Duration::from_millis(25), wake).await;
        }
    }

    pub async fn read(
        self: &Arc<Self>,
        store: Arc<Store>,
        epoch: u64,
        recipe: Digest,
        bytes: usize,
        priority: Priority,
    ) -> Outcome {
        let key = (epoch, recipe, bytes);
        let mut receiver = {
            let mut flights = self.inflight.lock().expect("cache read flights");
            if let Some(receiver) = flights.get(&key) {
                receiver.clone()
            } else {
                if flights.len() >= READ_WAITERS + self.limit {
                    return None;
                }
                let (sender, receiver) = watch::channel(None);
                flights.insert(key, receiver.clone());
                let scheduler = self.clone();
                tokio::spawn(async move {
                    // The flight map holds one subscription so a later waiter can share
                    // the result. Drop abandoned flights before dispatch, even while queued.
                    let outcome =
                        match scheduler.acquire_until(priority, false, bytes, || sender.receiver_count() > 1).await {
                            Ok(slot) if sender.receiver_count() > 1 => tokio::task::spawn_blocking(move || {
                                let result = store.read(epoch, recipe, bytes).ok()??;
                                Some(Arc::new(Delivery { pixels: result, _lease: slot }))
                            })
                            .await
                            .ok()
                            .flatten(),
                            _ => None,
                        };
                    scheduler.inflight.lock().expect("cache read flights").remove(&key);
                    sender.send_replace(outcome);
                });
                receiver
            }
        };
        receiver.changed().await.ok()?;
        let outcome = receiver.borrow().clone();
        outcome
    }
}
