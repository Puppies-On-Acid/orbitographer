/**
 * Orrery redraw pacing (M3 P9 Phase D).
 *
 * The orrery redraws at most ~30 times per second (requirements: ~30 FPS
 * animation, low GPU use beside Elite Dangerous). Comparing each animation
 * frame with the LAST render time quantised that cap to whole display
 * refreshes: on a 100 Hz display a render needed four 10 ms refreshes, so
 * camera orbit/zoom and time animation ran at ~24-25 fps (measured on the
 * owner's display, Phase D). A due time that advances by exactly one interval
 * per render keeps the AVERAGE at the intended rate on any refresh rate
 * (alternating 30/40 ms frames at 100 Hz), while never rendering twice within
 * half an interval (also after an idle period).
 */
export const RENDER_INTERVAL_MS = 1000 / 30;

/** Time the next redraw is due after a render at `now` whose due time was `due`. */
export function nextRenderDue(due: number, now: number, interval = RENDER_INTERVAL_MS): number {
  return Math.max(due + interval, now + interval / 2);
}
