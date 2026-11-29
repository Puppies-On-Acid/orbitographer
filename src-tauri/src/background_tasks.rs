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

    /// Apply `update`; publish only when it reports a change.
    fn publish(&self, update: impl FnOnce(&mut Vec<BackgroundTask>) -> bool, force: bool) {
        let mut guard = self.inner.lock().unwrap_or_else(|poison| poison.into_inner());
        if !update(&mut guard.tasks) {
            return;
        }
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
                start_task(tasks, id, label, now_ms());
                true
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
                true
            },
            is_new_phase,
        );
    }

    /// Record how a journal refresh ended (see [`settle_journal`]).
    pub fn settle_journal(&self, started: bool, outcome: JournalRefresh<'_>) {
        self.publish(|tasks| settle_journal(tasks, started, outcome, now_ms()), true);
    }
}

pub const JOURNAL_LABEL: &str = "Journal catalog indexing";

/// How one journal refresh ended, as far as the Activity view is concerned.
#[derive(Clone, Copy, Debug)]
pub enum JournalRefresh<'a> {
    /// The import succeeded. `complete` is false when a journal file was
    /// deferred for a later retry: never reported as Complete or Recovered.
    Succeeded {
        message: &'a str,
        complete: bool,
    },
    Failed(&'a str),
}

fn start_task(tasks: &mut Vec<BackgroundTask>, id: &str, label: &str, now: u64) {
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
            updated_at_ms: now,
        },
    );
    tasks.truncate(8);
}

fn finish_task(task: &mut BackgroundTask, phase: &str, state: &str, detail: &str, now: u64) {
    task.phase = phase.into();
    task.state = state.into();
    task.detail = detail.into();
    task.total = None;
    task.updated_at_ms = now;
}

/// Apply a finished journal refresh to the task list and report whether it
/// changed. `started` means the import reported progress, which created a
/// visible running task.
fn settle_journal(tasks: &mut Vec<BackgroundTask>, started: bool, outcome: JournalRefresh<'_>, now: u64) -> bool {
    match outcome {
        JournalRefresh::Failed(message) => {
            if !started {
                start_task(tasks, JOURNAL_ID, JOURNAL_LABEL, now);
            }
            match tasks.iter_mut().find(|task| task.id == JOURNAL_ID) {
                Some(task) => finish_task(task, "Failed", "error", message, now),
                None => return false,
            }
            true
        }
        // A refresh that reported progress ends Complete only when no journal
        // file was deferred. Otherwise it is Partially indexed (Attention),
        // matching the deferred-file error, until a complete refresh follows.
        JournalRefresh::Succeeded { message, complete } if started => {
            let (phase, state) = if complete { ("Complete", "complete") } else { ("Partially indexed", "error") };
            match tasks.iter_mut().find(|task| task.id == JOURNAL_ID) {
                Some(task) => finish_task(task, phase, state, message, now),
                None => return false,
            }
            true
        }
        // A complete, quiet success after a failure (for example a restored
        // journal folder or a released database lock) resolves that failure
        // once. Otherwise unchanged journal polling never makes a visible task.
        JournalRefresh::Succeeded { message, complete: true } => {
            match tasks.iter_mut().find(|task| task.id == JOURNAL_ID && task.state == "error") {
                Some(task) => finish_task(task, "Recovered", "complete", message, now),
                None => return false,
            }
            true
        }
        JournalRefresh::Succeeded { complete: false, .. } => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn journal(tasks: &[BackgroundTask]) -> &BackgroundTask {
        tasks.iter().find(|task| task.id == JOURNAL_ID).expect("journal task")
    }
    const QUIET: JournalRefresh<'static> =
        JournalRefresh::Succeeded { message: "Journal indexing recovered", complete: true };

    #[test]
    fn ordinary_idle_polls_stay_silent() {
        let mut tasks = Vec::new();
        for _ in 0..5 {
            assert!(!settle_journal(&mut tasks, false, QUIET, 1));
        }
        assert!(tasks.is_empty(), "an unchanged poll must not create an Activity entry");

        start_task(&mut tasks, JOURNAL_ID, JOURNAL_LABEL, 1);
        assert!(settle_journal(&mut tasks, true, JournalRefresh::Succeeded { message: "ready", complete: true }, 2));
        for now in 3..8 {
            assert!(!settle_journal(&mut tasks, false, QUIET, now), "a completed task is not republished");
        }
        let task = journal(&tasks);
        assert_eq!((task.state.as_str(), task.detail.as_str(), task.updated_at_ms), ("complete", "ready", 2));
    }

    #[test]
    fn a_successful_idle_poll_resolves_a_previous_failure_once() {
        let mut tasks = Vec::new();
        // A missing journal folder fails before any progress was reported.
        assert!(settle_journal(&mut tasks, false, JournalRefresh::Failed("Journal directory not found"), 10));
        assert_eq!((journal(&tasks).state.as_str(), journal(&tasks).phase.as_str()), ("error", "Failed"));

        // The folder is restored; the next poll succeeds with nothing new.
        assert!(settle_journal(&mut tasks, false, QUIET, 20), "the recovery must be published");
        let task = journal(&tasks);
        assert_eq!((task.state.as_str(), task.phase.as_str()), ("complete", "Recovered"));
        assert_eq!(task.detail, "Journal indexing recovered");
        assert_eq!(task.updated_at_ms, 20);
        assert_eq!(tasks.len(), 1);

        // Later idle polls stay silent: no completion notice every six seconds.
        for now in 21..30 {
            assert!(!settle_journal(&mut tasks, false, QUIET, now));
        }
        assert_eq!(journal(&tasks).updated_at_ms, 20);
    }

    #[test]
    fn a_partial_recovery_keeps_the_failure_and_progress_is_untouched() {
        let mut tasks = Vec::new();
        assert!(settle_journal(&mut tasks, false, JournalRefresh::Failed("database is locked"), 1));
        // A file was deferred: the import is not fully healthy yet.
        let partial = JournalRefresh::Succeeded { message: "recovered", complete: false };
        assert!(!settle_journal(&mut tasks, false, partial, 2));
        assert_eq!((journal(&tasks).state.as_str(), journal(&tasks).detail.as_str()), ("error", "database is locked"));

        // A running import is never marked recovered by a quiet result.
        start_task(&mut tasks, JOURNAL_ID, JOURNAL_LABEL, 3);
        assert!(!settle_journal(&mut tasks, false, QUIET, 4));
        assert_eq!(journal(&tasks).state, "running");

        // A failure after progress keeps its message and replaces the running task.
        assert!(settle_journal(&mut tasks, true, JournalRefresh::Failed("disk full"), 5));
        assert_eq!((journal(&tasks).state.as_str(), journal(&tasks).detail.as_str()), ("error", "disk full"));
        assert_eq!(tasks.len(), 1);
    }

    #[test]
    fn a_refresh_with_progress_that_defers_a_file_is_partial_until_a_complete_refresh() {
        let mut tasks = Vec::new();
        start_task(&mut tasks, JOURNAL_ID, JOURNAL_LABEL, 1);
        let partial = JournalRefresh::Succeeded {
            message: "Catalog updated · 1 journal file deferred and will be retried",
            complete: false,
        };
        assert!(settle_journal(&mut tasks, true, partial, 2));
        let task = journal(&tasks);
        // Never Complete / Catalog ready while a journal file is still deferred.
        assert_eq!((task.state.as_str(), task.phase.as_str()), ("error", "Partially indexed"));
        assert_eq!(task.detail, "Catalog updated · 1 journal file deferred and will be retried");
        assert_eq!(task.total, None);

        // Further quiet polls that still defer the file change nothing.
        let still = JournalRefresh::Succeeded { message: "still deferred", complete: false };
        for now in 3..6 {
            assert!(!settle_journal(&mut tasks, false, still, now));
        }
        assert_eq!(journal(&tasks).updated_at_ms, 2);

        // The next complete quiet refresh resolves the condition exactly once.
        assert!(settle_journal(&mut tasks, false, QUIET, 6));
        assert_eq!((journal(&tasks).state.as_str(), journal(&tasks).phase.as_str()), ("complete", "Recovered"));
        for now in 7..10 {
            assert!(!settle_journal(&mut tasks, false, QUIET, now));
        }

        // A later complete refresh with progress is reported as Complete again.
        start_task(&mut tasks, JOURNAL_ID, JOURNAL_LABEL, 10);
        assert!(settle_journal(&mut tasks, true, JournalRefresh::Succeeded { message: "ready", complete: true }, 11));
        assert_eq!((journal(&tasks).state.as_str(), journal(&tasks).phase.as_str()), ("complete", "Complete"));
        assert_eq!(tasks.len(), 1);
    }
}
