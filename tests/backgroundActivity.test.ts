import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  activityPercent, activityCountLabel, BACKGROUND_TASK_EVENT
} from '../src/domain/backgroundTasks.ts';
import type { BackgroundTask } from '../src/domain/backgroundTasks.ts';

const running: BackgroundTask = {
  id:'journal-indexing',label:'Journal catalog indexing',
  phase:'Reading Elite Dangerous journals',completed:512,total:1024,
  unit:'bytes',detail:'Importing new journal events',
  state:'running',updatedAtMs:1764000000000
};

test('stage progress is measured, bounded and never a fabricated overall percent',()=>{
  assert.equal(activityPercent(running),50);
  assert.equal(activityCountLabel(running),'512 B / 1.0 KiB');
  assert.equal(activityPercent({...running,completed:0,total:null}),null);
  assert.equal(activityPercent({...running,completed:0,total:0}),null);
  assert.equal(activityPercent({...running,completed:2000,total:1024}),100);
  assert.equal(activityPercent({...running,completed:Number.NaN}),null);
  assert.equal(activityPercent({...running,state:'complete'}),null);
  assert.equal(activityCountLabel({...running,completed:199,total:null}),null);
  assert.equal(activityCountLabel({...running,completed:45,total:120,unit:'systems'}),'45 / 120 systems');
});

test('activity view subscribes, snapshots after subscription, and provides persistent completed status',()=>{
  const view=readFileSync(new URL('../src/ui/BackgroundActivity.tsx',import.meta.url),'utf8');
  const service=readFileSync(new URL('../src/services/catalog.ts',import.meta.url),'utf8');
  const main=readFileSync(new URL('../src-tauri/src/main.rs',import.meta.url),'utf8');
  const tracker=readFileSync(new URL('../src-tauri/src/background_tasks.rs',import.meta.url),'utf8');
  assert.equal(BACKGROUND_TASK_EVENT,'background-tasks-updated');
  // Issue #162: the activity control lives in the masthead status cluster.
  assert.match(readFileSync(new URL('../src/ui/Masthead.tsx',import.meta.url),'utf8'),/<BackgroundActivity desktop=\{desktop\}\/>/);
  assert.match(view,/subscribeBackgroundTasks\(tasks =>/);
  assert.doesNotMatch(view, /@tauri-apps\/api\/event/);
  assert.match(service, /import \{ listen \} from '@tauri-apps\/api\/event'/);
  assert.match(service, /listen<BackgroundTask\[\]>\(BACKGROUND_TASK_EVENT/);
  const boundaries=readFileSync(new URL('../scripts/check-module-boundaries.mjs',import.meta.url),'utf8');
  assert.match(boundaries, /'services\/catalog\.ts': \[[^\]]*'@tauri-apps\/api\/event'/);
  assert.match(view,/getBackgroundTasks\(\)\.then\(snapshot/);
  assert.match(view,/!receivedEvent/);
  assert.match(view,/task\.state==='complete'/);
  assert.match(view,/tasks\.some\(task => task\.state === 'error'\)/);
  assert.match(view,/hasError && <span className="activity-state">Attention<\/span>/);
  assert.match(service,/invoke<BackgroundTask\[\]>\('get_background_tasks'\)/);
  assert.match(main,/get_background_tasks/);
  assert.match(tracker,/pub const EVENT: &str = "background-tasks-updated"/);
});

test('real indexing work emits measured progress without six-second idle-poll spam',()=>{
  const records=readFileSync(new URL('../src-tauri/src/records.rs',import.meta.url),'utf8');
  const systems=readFileSync(new URL('../src-tauri/src/system_records.rs',import.meta.url),'utf8');
  const catalog=readFileSync(new URL('../src-tauri/src/catalog.rs',import.meta.url),'utf8');
  const main=readFileSync(new URL('../src-tauri/src/main.rs',import.meta.url),'utf8');
  assert.match(records,/pub fn backfill_with_progress/);
  assert.match(systems,/pub fn backfill_with_progress/);
  assert.match(catalog,/journal_bytes_total/);
  assert.match(catalog,/starting_offset/);
  assert.match(catalog,/reports\.get\(\) > 0/);
  assert.match(catalog,/Saving journal catalog/);
  // Package C-R: the refresh outcome is settled in one pure, Rust-tested
  // function; idle polls stay silent and a stale failure is resolved once.
  const tracker=readFileSync(new URL('../src-tauri/src/background_tasks.rs',import.meta.url),'utf8');
  assert.match(tracker,/unchanged journal polling never makes a visible task/i);
  assert.match(tracker,/fn a_successful_idle_poll_resolves_a_previous_failure_once/);
  assert.match(main,/activity\.settle_journal\(/);
  assert.match(main,/background\.snapshot\(\)/);
});
