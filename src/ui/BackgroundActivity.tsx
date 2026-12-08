import { useEffect, useRef, useState } from 'react';
import { activityCountLabel, activityPercent } from '../domain/backgroundTasks.ts';
import type { BackgroundTask } from '../domain/backgroundTasks.ts';
import { getBackgroundTasks, subscribeBackgroundTasks } from '../services/catalog.ts';

export function BackgroundActivity({ desktop }: { desktop: boolean }) {
  const [tasks, setTasks] = useState<BackgroundTask[]>([]);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  // Subscribe before taking the snapshot: an import that was already active
  // must appear, and an event racing a slow snapshot must not be overwritten.
  useEffect(() => {
    if (!desktop) return;
    let cancelled = false;
    let receivedEvent = false;
    let unlisten: (() => void) | null = null;
    void subscribeBackgroundTasks(tasks => {
      if (cancelled) return;
      receivedEvent = true;
      setTasks(tasks);
    }).then(stop => {
      if (cancelled) { stop(); return; }
      unlisten = stop;
      return getBackgroundTasks().then(snapshot => {
        if (!cancelled && !receivedEvent) setTasks(snapshot);
      });
    }).catch(() => {
      // An unavailable event bridge does not block catalog operations.
      if (!cancelled && !receivedEvent) {
        void getBackgroundTasks().then(snapshot => {
          if (!cancelled && !receivedEvent) setTasks(snapshot);
        }).catch(() => undefined);
      }
    });
    return () => { cancelled = true; unlisten?.(); };
  }, [desktop]);

  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('pointerdown', dismiss);
    window.addEventListener('keydown', escape);
    return () => {
      window.removeEventListener('pointerdown', dismiss);
      window.removeEventListener('keydown', escape);
    };
  }, [open]);

  if (!desktop) return null;
  const active = tasks.filter(task => task.state === 'running');
  const hasError = tasks.some(task => task.state === 'error');
  const latest = tasks[0];
  const indicator = active.length ? 'busy' : hasError ? 'failed' : 'idle';

  return <div className="background-activity" ref={root}>
    <button type="button" className={'activity-trigger '+indicator}
      aria-expanded={open} aria-controls="background-activity-panel"
      title="Show background tasks and journal-indexing progress"
      onClick={() => setOpen(value => !value)}>
      <span className="activity-indicator" aria-hidden="true"/>
      Activity
      {active.length>0 && <span className="activity-running">{active.length} running</span>}
      {active.length===0 && latest?.state==='complete' && <span className="activity-state">Ready</span>}
      {active.length===0 && hasError && <span className="activity-state">Attention</span>}
    </button>
    {open && <div id="background-activity-panel" className="activity-panel"
      role="region" aria-label="Background activity">
      <div className="activity-heading">
        <strong>Background Activity</strong>
        <button type="button" onClick={()=>setOpen(false)}
          aria-label="Close background activity">×</button>
      </div>
      <p className="activity-explanation">Indexing continues while you explore. Percentages describe the current stage, not the entire job.</p>
      {tasks.length===0 && <p className="activity-empty">No background indexing has been recorded in this session.</p>}
      {tasks.map(task => {
        const percent = activityPercent(task);
        const count = activityCountLabel(task);
        return <div className={'activity-task '+task.state} key={task.id}>
          <div className="activity-task-top">
            <strong>{task.label}</strong>
            <span className="activity-task-status">
              {task.state==='running'?'In progress':task.state==='complete'?'Complete':'Failed'}
            </span>
          </div>
          <div className="activity-task-phase">{task.phase}</div>
          {task.state==='running' && (percent!==null
            ? <div className="activity-progress-row">
                <progress max={100} value={percent} aria-label={task.phase+' progress'}/>
                <span>{percent}%</span>
              </div>
            : <div className="activity-indeterminate" role="status">Working · progress total not yet known</div>)}
          {count && <div className="activity-task-count">{count}</div>}
          {task.detail && <div className="activity-task-detail">{task.detail}</div>}
          {task.state!=='running' && <div className="activity-task-time">
            {new Date(task.updatedAtMs).toLocaleTimeString()}
          </div>}
        </div>;
      })}
    </div>}
  </div>;
}
