import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildHierarchy, positionsAt } from '../src/domain/hierarchy.ts';
import { framePoint, pairFrameAt, pairInfluence, twoBodyPairs } from '../src/domain/gravityZones.ts';
import { syzygyVeilDemo } from '../src/domain/eclipseDemo.ts';
import { DEFAULT_SCIENCE_OVERLAYS } from '../src/domain/viewPreferences.ts';
import type { ScienceOverlays } from '../src/domain/viewPreferences.ts';
import type { Vector3 } from '../src/domain/types.ts';
import { createScienceOverlays, scienceOverlayPlan, type OverlayFrameInput } from '../src/rendering/scienceOverlays.ts';

const AU = 149_597_870_700;
const UTC = Date.parse('2026-11-25T06:00:00Z');
const tree = buildHierarchy(syzygyVeilDemo());
const physical = positionsAt(tree, UTC, 'linear', 1);
// Linear mapping at 1 AU per unit: overlays must coincide with the displayed bodies.
const scale = (v: Vector3) => ({ x: v.x / AU, y: v.y / AU, z: v.z / AU });
const display = new Map([...physical].map(([id, p]) => [id, p ? scale(p) : null]));
const input = (settings: Partial<ScienceOverlays>, selectedId: number | null, radius = 0): OverlayFrameInput => ({
  settings: { ...DEFAULT_SCIENCE_OVERLAYS, ...settings }, visible: true, utcMs: UTC, selectedId,
  displayPositions: display, map: (_host, v) => scale(v), bodyRadius: () => radius, mappingKey: 'linear:au'
});

test('everything is hidden while every overlay is off or on the System Map', () => {
  const layer = createScienceOverlays(tree);
  layer.update(input({}, 1));
  assert.ok(layer.group.children.every(c => !c.visible));
  layer.update({ ...input({ hill: true, habitableZone: true }, 1), visible: false });
  assert.equal(layer.group.visible, false);
  assert.equal(layer.report().hill, 'off');
  layer.dispose();
});

test('Lagrange markers sit at the physical L-points under a linear mapping; lobes are drawn for a binary member', () => {
  const layer = createScienceOverlays(tree);
  layer.update(input({ lagrange: true, lobes: true }, 1));
  const report = layer.report();
  assert.equal(report.lagrange, 'drawn');
  assert.equal(report.lobes, 'drawn');
  const influence = pairInfluence(tree, twoBodyPairs(tree).find(p => p.kind === 'barycentric')!);
  const frame = pairFrameAt(tree, influence, physical)!;
  const expected = scale(framePoint(frame, ...influence.lagrange!.points.L4));
  const sprite = layer.group.children.find(c => c.type === 'Sprite' && c.visible && Math.abs(c.position.x - expected.x) < 1e-9 && Math.abs(c.position.y - expected.y) < 1e-9);
  assert.ok(sprite, 'an L4 marker at the expected position');
  layer.dispose();
});

test('Hill and Roche shells are scaled through the orbit mapping and report when hidden inside a displayed body', () => {
  const giant = [...tree.nodes.values()].find(n => n.kind === 'Planet' && n.children.length > 0)!;
  const plan = scienceOverlayPlan(tree, giant.id);
  assert.ok(plan.hill, 'the moon host has a Hill sphere');
  const layer = createScienceOverlays(tree);
  layer.update(input({ hill: true, roche: true }, giant.id));
  assert.equal(layer.report().hill, 'drawn');
  const shell = layer.group.children.find(c => c.type === 'Mesh' && c.visible)!;
  assert.ok(Math.abs(shell.scale.x - plan.hill!.radiusM / AU) < 1e-12);
  layer.update(input({ hill: true }, giant.id, 1e3));
  assert.equal(layer.report().hill, 'inside-body');
  layer.update(input({ hill: true }, null));
  assert.equal(layer.report().hill, 'needs-selection');
  layer.dispose();
});

test('habitable-zone bands are drawn for every host with planets and need no selection', () => {
  const layer = createScienceOverlays(tree);
  for (let i = 0; i < 6; i++) layer.update(input({ habitableZone: true }, null));
  const report = layer.report();
  assert.equal(report.habitableZone, 'drawn');
  assert.ok(report.hzHosts >= 1);
  layer.dispose();
});

test('the scene wires the overlays through the orbit mapping, journal-only, without rebuilding on toggles', () => {
  const scene = readFileSync(new URL('../src/rendering/OrreryScene.tsx', import.meta.url), 'utf8');
  assert.match(scene, /createScienceOverlays\(analysisTreeRef\.current \?\? tree\)/);
  assert.match(scene, /mapParentOffset\(hostId, offset, scaleContext\)/);
  assert.match(scene, /scienceOverlaysRef\.current = scienceOverlaySettings;\s*sceneActions\.current\?\.redraw\(\);/);
  const app = readFileSync(new URL('../src/ui/App.tsx', import.meta.url), 'utf8');
  assert.match(app, /analysisTree=\{journalTree\}/);
  assert.match(app, /!isSystemMap && <OverlaysPanel/);
});

test('overlays draw after every other transparent scene effect (no effect behind them can paint over them)', async () => {
  const { readdirSync } = await import('node:fs');
  const { SCIENCE_OVERLAY_RENDER_ORDER, createScienceOverlays: create } = await import('../src/rendering/scienceOverlays.ts');
  const lowest = Math.min(...Object.values(SCIENCE_OVERLAY_RENDER_ORDER));
  // Sky-bake layers render into their own scene; every other renderOrder is part of the orrery scene.
  const ownScene = new Set(['galacticSky.ts', 'nebulaDiagnosticLayer.ts', 'nebulaVolumeLayer.ts', 'planetaryNebulaLayer.ts', 'scienceOverlays.ts']);
  const dir = new URL('../src/rendering/', import.meta.url);
  const constants: Record<string, number> = { 'RING_RENDER_ORDER.near': 3, 'RING_RENDER_ORDER.far': 1.5, EMITTER_ORDER: 1, order: 2.9, SHELL_ORDER: 2 };
  let highest = -Infinity, seen = 0;
  for (const file of readdirSync(dir).filter(f => /\.tsx?$/.test(f) && !ownScene.has(f))) {
    const source = readFileSync(new URL(file, dir), 'utf8');
    for (const match of source.matchAll(/renderOrder\s*=\s*([^;,\n]+)/g)) {
      const expr = match[1].trim();
      // Numbers, known constants and simple expressions like `crossed ? 7 : 0` or `2 + (...)`.
      const numbers = [...expr.matchAll(/(?<![\w.])\d+(?:\.\d+)?/g)].map(m => Number(m[0]));
      const named = Object.entries(constants).filter(([name]) => expr.includes(name)).map(([, v]) => v);
      const values = [...numbers, ...named];
      if (!values.length) continue;
      seen++;
      // A sum (`2 + (... side + 1 ...)`) can exceed its largest literal: allow a margin of 2.
      highest = Math.max(highest, Math.max(...values) + (expr.includes('+') ? 2 : 0));
    }
  }
  assert.ok(seen > 15, 'scene render orders were found (' + seen + ')');
  assert.ok(highest < lowest, 'highest scene renderOrder ' + highest + ' must stay below the overlays (' + lowest + ')');
  const layer = create(tree);
  layer.group.traverse(object => { if (object !== layer.group && !object.children.length) assert.ok(object.renderOrder >= lowest, object.type + ' ' + object.renderOrder); });
  layer.dispose();
});
