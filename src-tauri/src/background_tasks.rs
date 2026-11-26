//! Shared status channel for bounded, user-visible background operations.
//! Commands return a snapshot; events carry the same snapshot so a webview
//! that subscribes after a task begins never loses progress or completion.
use serde::Serialize;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};

pub const EVENT: &str = "background-tasks-updated";
pub const JOURNAL_ID: &str = "journal-indexing";

#[derive(Clone, Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct BackgroundTask {
    pub id: String,
    pub label: String,
    pub phase: String,
    pub completed: u64,
    /// None means no reliable denominator: the UI must NOT invent a percent.
    pub total: Option<u64>,
    pub unit: String,
    pub detail: String,
    pub state: String,
    pub updated_at_ms: u64,
}

struct Inner {
    tasks: Vec<BackgroundTask>,
    last_emitted: Option<Instant>,
}
#[derive(Clone)]
pub struct BackgroundTasks {
    app: AppHandle,
    inner: Arc<Mutex<Inner>>,
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

impl BackgroundTasks {
    pub fn new(app: AppHandle) -> Self {
        Self { app, inner: Arc::new(Mutex::new(Inner { tasks: Vec::new(), last_emitted: None })) }
    }

    pub fn snapshot(&self) -> Vec<BackgroundTask> {
        self.inner.lock().unwrap_or_else(|poison| poison.into_inner()).tasks.clone()
    }

    fn publish(&self, update: impl FnOnce(&mut Vec<BackgroundTask>), force: bool) {
        let mut guard = self.inner.lock().unwrap_or_else(|poison| poison.into_inner());
        update(&mut guard.tasks);
        let now = Instant::now();
        if !force && guard.last_emitted.is_some_and(|last| now.duration_since(last) < Duration::from_millis(150)) {
            return;
        }
        guard.last_emitted = Some(now);
        let snapshot = guard.tasks.clone();
        drop(guard);
        // UI subscribers are best-effort; an async snapshot command also
        // recovers state if events were emitted before the listener was ready.
        let _ = self.app.emit(EVENT, snapshot);
    }

    pub fn start(&self, id: &str, label: &str) {
        self.publish(
            |tasks| {
                tasks.retain(|task| task.id != id);
                tasks.insert(
                    0,
                    BackgroundTask {
                        id: id.to_string(),
                        label: label.to_string(),
                        phase: "Preparing".into(),
                        completed: 0,
                        total: None,
                        unit: String::new(),
                        detail: String::new(),
                        state: "running".into(),
                        updated_at_ms: now_ms(),
                    },
                );
                tasks.truncate(8);
            },
            true,
        );
    }

    pub fn progress(&self, id: &str, phase: &str, completed: u64, total: Option<u64>, unit: &str, detail: &str) {
        let is_new_phase = {
            let guard = self.inner.lock().unwrap_or_else(|poison| poison.into_inner());
            guard.tasks.iter().find(|task| task.id == id).is_some_and(|task| task.phase != phase)
        };
        self.publish(
            |tasks| {
                if let Some(task) = tasks.iter_mut().find(|task| task.id == id && task.state == "running") {
                    task.phase = phase.to_string();
                    task.completed = completed;
                    task.total = total;
                    task.unit = unit.to_string();
                    task.detail = detail.to_string();
                    task.updated_at_ms = now_ms();
                }
            },
            is_new_phase,
        );
    }

    pub fn finish(&self, id: &str, result: Result<&str, &str>) {
        self.publish(
            |tasks| {
                if let Some(task) = tasks.iter_mut().find(|task| task.id == id) {
                    match result {
                        Ok(message) => {
                            task.phase = "Complete".into();
                            task.state = "complete".into();
                            task.detail = message.to_string();
                        }
                        Err(message) => {
                            task.phase = "Failed".into();
                            task.state = "error".into();
                            task.detail = message.to_string();
                        }
                    }
                    task.total = None;
                    task.updated_at_ms = now_ms();
                }
            },
            true,
        );
    }
}
