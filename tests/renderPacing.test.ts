import test from 'node:test';
import assert from 'node:assert/strict';
import { RENDER_INTERVAL_MS, nextRenderDue } from '../src/rendering/renderPacing.ts';

/** Simulate continuously dirty frames at a display refresh rate; return render times. */
function simulate(hz: number, seconds = 10, jitterMs = 0) {
  const renders: number[] = [];
  let due = 0;
  for (let i = 1; i <= hz * seconds; i++) {
    const now = i * 1000 / hz + (jitterMs ? ((i * 7919) % 13 - 6) / 6 * jitterMs : 0);
    if (now >= due) { renders.push(now); due = nextRenderDue(due, now); }
  }
  return renders;
}

test('redraw pacing averages the intended 30 fps on 60/100/120/144/165 Hz displays', () => {
  for (const hz of [60, 100, 120, 144, 165]) {
    for (const jitter of [0, 0.8]) {
      const r = simulate(hz, 10, jitter);
      const fps = (r.length - 1) / ((r[r.length - 1] - r[0]) / 1000);
      assert.ok(fps > 29 && fps <= 30.5, `${hz} Hz jitter ${jitter}: ${fps.toFixed(2)} fps`);
      const gaps = r.slice(1).map((t, i) => t - r[i]);
      assert.ok(Math.min(...gaps) >= RENDER_INTERVAL_MS / 2 - 1e-9, `${hz} Hz: never two renders within half an interval`);
    }
  }
});

test('the old last-render comparison quantised to 25 fps at 100 Hz (regression evidence)', () => {
  let last = -Infinity; let n = 0;
  for (let i = 1; i <= 1000; i++) { const now = i * 10; if (now - last >= 1000 / 30) { n++; last = now; } }
  assert.equal(n, 250);
  assert.ok(simulate(100).length >= 299);
});

test('after an idle period the first render is immediate and the next waits at least half an interval', () => {
  const due = nextRenderDue(100, 100);
  const later = 60_000;
  assert.ok(later >= due, 'stale due time: render at once');
  assert.equal(nextRenderDue(due, later), later + RENDER_INTERVAL_MS / 2);
});
