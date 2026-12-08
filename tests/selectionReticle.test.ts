// Issue #177 (owner decision 2026-12-06): the orrery draws no persistent
// selected-body reticle. Selection itself (inspector, hierarchy row, labels,
// focus/follow, belt selection) is unchanged; the native check in
// scripts/issue-177/reticle-review.mjs verifies the drawn scene.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const scene = readFileSync(new URL('../src/rendering/OrreryScene.tsx', import.meta.url), 'utf8');

const systemMap = readFileSync(new URL('../src/rendering/systemMapView.ts', import.meta.url), 'utf8');

test('#177: no selection reticle geometry, material or per-body marker remains', () => {
  for (const source of [scene, systemMap]) assert.doesNotMatch(source, /selectedRing|selectionArc|selectionMaterial|0xe5b677/);
  assert.doesNotMatch(scene, /RingGeometry\(1\.14/, 'the gold arc geometry is gone');
  assert.doesNotMatch(scene, /0xe5b677/, 'the warm-gold reticle colour is gone');
});

test('#177: selection still drives focus, follow, belt selection and labels', () => {
  assert.match(scene, /if \(cameraFocus\) \{ trackedId = beltCluster\?\.hostId \?\? id; trackedGroup = null; \}/);
  // Owner decision: belt selection draws no highlight (no enlargement, no gold edges).
  assert.doesNotMatch(scene, /setSelected\(/);
  assert.match(scene, /const beltCluster = id === null \? undefined : beltClusters\.get\(id\);/, 'belt clusters stay selectable and focusable');
  assert.match(scene, /button\.classList\.toggle\('selected', item\.selected\);/);
  assert.match(scene, /pickables\.push\(mesh\);/, 'pick targets are unchanged');
});
