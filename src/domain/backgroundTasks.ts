/** Reusable status contract for long-running local work. More task producers
 * can use the same Activity view without adding bespoke progress to every UI.
 * A stage with no measured denominator never claims a percent complete. */
export type BackgroundTaskState = 'running' | 'complete' | 'error';
export interface BackgroundTask {
  id: string;
  label: string;
  phase: string;
  completed: number;
  total: number | null;
  unit: string;
  detail: string;
  state: BackgroundTaskState;
  updatedAtMs: number;
}

export const BACKGROUND_TASK_EVENT = 'background-tasks-updated';

/** Percent applies to the *current stage*, not the whole multi-stage job. */
export function activityPercent(task: BackgroundTask): number | null {
  const { completed, total } = task;
  if (task.state !== 'running' || total === null || !Number.isFinite(total) ||
      !Number.isFinite(completed) || total <= 0 || completed < 0) return null;
  return Math.min(100, Math.max(0, Math.floor(completed / total * 100)));
}

function displayNumber(value: number): string {
  return Math.max(0, value).toLocaleString('en-US', {maximumFractionDigits:0});
}
function displayBytes(bytes: number): string {
  if (bytes < 1024) return displayNumber(bytes) + ' B';
  if (bytes < 1024 ** 2) return (bytes / 1024).toFixed(1) + ' KiB';
  if (bytes < 1024 ** 3) return (bytes / 1024 ** 2).toFixed(1) + ' MiB';
  return (bytes / 1024 ** 3).toFixed(2) + ' GiB';
}
export function activityCountLabel(task: BackgroundTask): string | null {
  if (task.state !== 'running' || task.total === null || task.total <= 0) return null;
  const formatter = task.unit === 'bytes' ? displayBytes : displayNumber;
  return formatter(Math.min(task.completed, task.total)) + ' / ' +
    formatter(task.total) + (task.unit === 'bytes' ? '' : ' ' + task.unit);
}
