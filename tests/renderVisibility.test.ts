import test from 'node:test';
import assert from 'node:assert/strict';
import { createVisibilityGate } from '../src/rendering/renderVisibility.ts';

test('native minimize suspends rendering even when WebView reports visible, and restore resumes', async () => {
  let hidden = false, minimized = false, notifications = 0;
  const gate = createVisibilityGate(() => hidden, async () => minimized, () => notifications++);
  assert.equal(gate.visible(), true);
  minimized = true; await gate.refresh(); assert.equal(gate.visible(), false);
  assert.equal(hidden, false); assert.equal(notifications, 1);
  await gate.refresh(); assert.equal(notifications, 1);
  minimized = false; await gate.refresh(); assert.equal(gate.visible(), true);
  hidden = true; assert.equal(gate.visible(), false);
  gate.dispose();
});
test('late desktop visibility replies cannot wake disposed views; denied bridge degrades to DOM visibility', async () => {
  let resolve!: (value: boolean) => void, notifications = 0;
  const gate = createVisibilityGate(() => false, () => new Promise(r => { resolve = r; }), () => notifications++);
  const pending = gate.refresh(); gate.dispose(); resolve(true); await pending;
  assert.equal(notifications, 0);
  const denied = createVisibilityGate(() => false, async () => { throw new Error('unavailable'); }, () => notifications++);
  await denied.refresh(); assert.equal(denied.visible(), true); assert.equal(notifications, 0); denied.dispose();
});
