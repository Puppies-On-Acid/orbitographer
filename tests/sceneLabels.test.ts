import test from 'node:test';
import assert from 'node:assert/strict';
import {
  layoutSceneLabels, MAX_VISIBLE_SCENE_LABELS, type SceneLabelCandidate
} from '../src/domain/sceneLabels.ts';

const label = (id: number, x: number, y: number, options: Partial<SceneLabelCandidate> = {}): SceneLabelCandidate =>
  ({ id, name: 'Body ' + id, x, y, depth: 1, star: false, selected: false, ...options });

test('scene labels keep the selected tiny world when another label shares its coordinates', () => {
  const labels = layoutSceneLabels([
    label(1, 130, 130, { name: 'Parent star', star: true }),
    label(2, 130, 130, { name: 'Tiny moon', selected: true })
  ], 400, 300);
  assert.deepEqual(labels.map(item => item.id), [2]);
  assert.equal(labels[0].x, 130);
  assert.equal(labels[0].y, 130);
});

test('scene labels remain at body positions, flip near right edge, and hide off-screen bodies', () => {
  const labels = layoutSceneLabels([
    label(1, 380, 110, { name: 'Far-away world' }),
    label(2, 700, 120),
    label(3, Number.NaN, 50),
    label(4, 130, 20)
  ], 400, 250);
  assert.deepEqual(labels.map(item => item.id), [1, 4]);
  assert.equal(labels[0].side, 'left');
  assert.equal(labels[0].x, 380);
  assert.equal(labels[0].y, 110);
});

test('crowded label layout is deterministic and limited without fabricating positions', () => {
  const crowded = Array.from({ length: 300 }, (_, i) =>
    label(i + 1, 20 + (i % 30) * 34, 20 + Math.floor(i / 30) * 26, { depth: 1 + i / 1000 }));
  const first = layoutSceneLabels(crowded, 1200, 700);
  const second = layoutSceneLabels(crowded, 1200, 700);
  assert.ok(first.length <= MAX_VISIBLE_SCENE_LABELS);
  assert.deepEqual(first, second);
  assert.equal(layoutSceneLabels(crowded, 0, 700).length, 0);
  assert.equal(layoutSceneLabels(crowded, 1200, 700, 0).length, 0);
});

test('scene labels reject missing names and non-finite projection coordinates', () => {
  assert.deepEqual(layoutSceneLabels([
    label(1, 100, 100, { name: ' ' }),
    label(2, 100, Infinity),
    label(3, Infinity, 100)
  ], 400, 300), []);
});

test('The label box estimate grows with the label font; the 10 px default is unchanged', () => {
  const crowd = [label(1, 100, 100, { name: 'Long body name A 1' }), label(2, 100 + 150, 100, { name: 'Long body name A 2' })];
  assert.equal(layoutSceneLabels(crowd, 800, 600).length, 2, 'apart at the original 10 px size');
  assert.deepEqual(layoutSceneLabels(crowd, 800, 600, undefined, [], 10), layoutSceneLabels(crowd, 800, 600));
  assert.equal(layoutSceneLabels(crowd, 800, 600, undefined, [], 15.6).length, 1, 'Extra large labels (15.6 px) would overlap: one is dropped');
  // Taller labels also collide vertically sooner.
  const stacked = [label(1, 100, 100), label(2, 100, 126)];
  assert.equal(layoutSceneLabels(stacked, 800, 600).length, 2);
  assert.equal(layoutSceneLabels(stacked, 800, 600, undefined, [], 13.8).length, 1);
  // Invalid sizes fall back to the reference size.
  assert.deepEqual(layoutSceneLabels(crowd, 800, 600, undefined, [], Number.NaN), layoutSceneLabels(crowd, 800, 600));
});
