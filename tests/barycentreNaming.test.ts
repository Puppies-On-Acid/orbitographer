// Issue #178 C: meaningful barycentre designations and group framing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildHierarchy } from '../src/domain/hierarchy.ts';
import { bodyDesignation } from '../src/domain/barycentreName.ts';
import { barycentreMemberBodies, groupCameraDistance, groupFrame } from '../src/domain/groupFraming.ts';
import type { BodyRecord, SystemSnapshot } from '../src/domain/types.ts';

const SYSTEM = 'Synthetic AB-C d1';
const body = (id: number, name: string, kind: BodyRecord['kind'], parents: object[] = [], extra: object = {}): BodyRecord =>
  ({ id, name, kind, scan: { Parents: parents, ...extra } }) as unknown as BodyRecord;
const snapshot = (bodies: BodyRecord[]): SystemSnapshot =>
  ({ address: '18446744073709551615', name: SYSTEM, bodies }) as unknown as SystemSnapshot;
const at = (tree: ReturnType<typeof buildHierarchy>, id: number) => bodyDesignation(tree, tree.nodes.get(id)!);

// Barycentre 1 holds A and B; AB 1 orbits the pair; barycentre 4 holds (A+B) and C.
const nested = buildHierarchy(snapshot([
  body(4, 'Unknown body', 'Barycentre'),
  body(1, 'Unknown body', 'Barycentre', [{ Null: 4 }]),
  body(2, SYSTEM + ' A', 'Star', [{ Null: 1 }, { Null: 4 }], { StarType: 'K' }),
  body(3, SYSTEM + ' B', 'Star', [{ Null: 1 }, { Null: 4 }], { StarType: 'M' }),
  body(5, SYSTEM + ' C', 'Star', [{ Null: 4 }], { StarType: 'M' }),
  body(6, SYSTEM + ' AB 1', 'Planet', [{ Null: 1 }, { Null: 4 }], { PlanetClass: 'Icy body' }),
  body(7, SYSTEM + ' A Belt Cluster 1', 'Unknown', [{ Null: 1 }, { Null: 4 }])
]));

test('#178 C: a binary barycentre is named after its components; circumbinary bodies only orbit it', () => {
  const pair = at(nested, 1);
  assert.equal(pair.short, 'A + B Barycentre');
  assert.deepEqual(pair.components, [2, 3]);
  assert.equal(pair.missingMembers, false);
  assert.match(pair.full, /^Barycentre of Synthetic AB-C d1 A and Synthetic AB-C d1 B; orbited by AB 1$/,
    'the belt cluster is never a component or listed member');
});

test('#178 C: nested barycentres appear in parentheses; the journal name is unchanged', () => {
  assert.equal(at(nested, 4).short, '(A + B) + C Barycentre');
  assert.equal(nested.nodes.get(4)!.name, 'Unknown body', 'display text only');
  assert.equal(at(nested, 2).short, 'A', 'ordinary bodies keep their system-relative name');
  assert.equal(at(nested, 6).full, SYSTEM + ' AB 1');
});

test('#178 C: a circumbinary planet pair orbits the stellar pair; it is not a component', async () => {
  const tree = buildHierarchy(snapshot([
    body(1, 'Unknown body', 'Barycentre'),
    body(2, SYSTEM + ' A', 'Star', [{ Null: 1 }], { StarType: 'K' }),
    body(3, SYSTEM + ' B', 'Star', [{ Null: 1 }], { StarType: 'M' }),
    body(4, 'Unknown body', 'Barycentre', [{ Null: 1 }]),
    body(5, SYSTEM + ' AB 1', 'Planet', [{ Null: 4 }, { Null: 1 }], { PlanetClass: 'Icy body' }),
    body(6, SYSTEM + ' AB 2', 'Planet', [{ Null: 4 }, { Null: 1 }], { PlanetClass: 'Icy body' })
  ]));
  assert.equal(at(tree, 1).short, 'A + B Barycentre');
  assert.match(at(tree, 1).full, /orbited by AB 1 \+ AB 2 Barycentre$/);
  assert.equal(at(tree, 4).short, 'AB 1 + AB 2 Barycentre');
  // The inspector's Parent fact uses the same designation.
  const { buildBodyReport } = await import('../src/domain/bodyKnowledge.ts');
  const facts = buildBodyReport(tree.nodes.get(5)!, tree).sections.flatMap(section => section.facts);
  assert.equal(facts.find(row => row.label === 'Parent')?.value, 'AB 1 + AB 2 Barycentre');
});

test('#178 C: planet pairs, missing members and empty barycentres are disclosed, never invented', () => {
  const tree = buildHierarchy(snapshot([
    body(0, SYSTEM + ' A', 'Star', [], { StarType: 'G' }),
    body(10, 'Unknown body', 'Barycentre', [{ Star: 0 }]),
    body(11, SYSTEM + ' A 1', 'Planet', [{ Null: 10 }, { Star: 0 }], { PlanetClass: 'Rocky body' }),
    body(12, SYSTEM + ' A 2', 'Planet', [{ Null: 10 }, { Star: 0 }], { PlanetClass: 'Rocky body' }),
    body(20, 'Unknown body', 'Barycentre', [{ Star: 0 }]),
    body(21, SYSTEM + ' A 3', 'Planet', [{ Null: 20 }, { Star: 0 }], { PlanetClass: 'Icy body' }),
    body(30, 'Unknown body', 'Barycentre', [{ Star: 0 }])
  ]));
  assert.equal(at(tree, 10).short, 'A 1 + A 2 Barycentre', 'a planet pair');
  const one = at(tree, 20);
  assert.equal(one.short, 'A 3 + ? Barycentre');
  assert.equal(one.missingMembers, true);
  assert.match(one.full, /other members are not in the scanned journal data/);
  assert.equal(at(tree, 30).short, 'Barycentre 30', 'neutral designation without known members');
});

test('#178 C: many components stay concise; the full text keeps every name', () => {
  const bodies = [body(9, 'Unknown body', 'Barycentre')];
  for (let i = 0; i < 6; i++) bodies.push(body(i + 1, SYSTEM + ' ' + 'ABCDEF'[i], 'Star', [{ Null: 9 }], { StarType: 'M' }));
  const tree = buildHierarchy(snapshot(bodies));
  assert.equal(at(tree, 9).short, 'A + B + C + 3 more Barycentre');
  assert.match(at(tree, 9).full, /Synthetic AB-C d1 F/);
});

test('#178 C: group members include nested bodies, never barycentres or belt clusters', () => {
  assert.deepEqual(barycentreMemberBodies(nested, 4), [2, 3, 6, 5]);
  assert.deepEqual(barycentreMemberBodies(nested, 1), [2, 3, 6]);
  assert.deepEqual(barycentreMemberBodies(nested, 99), []);
});

test('#178 C: group framing fits displayed extents; nothing is framed without positions', () => {
  assert.equal(groupFrame([]), null);
  assert.equal(groupFrame([{ x: NaN, y: 0, z: 0, extent: 1 }]), null);
  const frame = groupFrame([{ x: -10, y: 0, z: 0, extent: 1 }, { x: 10, y: 0, z: 0, extent: 3 }])!;
  assert.deepEqual(frame.centre, { x: 0, y: 0, z: 0 });
  assert.equal(frame.reach, 13, 'unequal members: the larger extent sets the reach');
  const single = groupFrame([{ x: 5, y: 5, z: 5, extent: 0.5 }])!;
  assert.deepEqual(single, { centre: { x: 5, y: 5, z: 5 }, reach: 0.5 });
  // Compact (true size) and very wide groups both fit; no whole-system minimum.
  const near = groupCameraDistance(1e-4, 48, 16 / 9), far = groupCameraDistance(1e4, 48, 16 / 9);
  assert.ok(near > 1e-4 && near < 1e-3, 'a compact pair is framed close');
  assert.ok(Math.abs(far / near - 1e8) < 1e-3, 'distance scales with reach');
  assert.ok(groupCameraDistance(10, 48, 0.5) > groupCameraDistance(10, 48, 2), 'a narrow viewport backs off');
});

test('#178 C: panes, labels and history use the designation; focus frames the group', () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
  assert.match(read('../src/ui/BodyHierarchy.tsx'), /const shortLabel = designation\.short;/);
  const app = read('../src/ui/App.tsx');
  assert.match(app, /<h2>\{selectedDesignation!\.short\}<\/h2>/);
  assert.match(app, /bodyName = known\?\.kind === 'Barycentre' \? bodyDesignation\(latest\.current\.tree, known\)\.short/);
  const scene = read('../src/rendering/OrreryScene.tsx');
  assert.match(scene, /tree\.nodes\.get\(id\)\?\.kind === 'Barycentre'\) \{[\s\S]{0,300}?trackedId = null;\s*onGroupFrameRef\.current\?\.\(id, focusGroup\(id\)\);/);
  // R178 H4: inspecting elsewhere stops a group flight; R178 M6: members are recomputed on rebuild.
  assert.match(scene, /if \(cameraFlight\?\.group && trackedGroup === null\) cameraFlight = null;/);
  assert.match(scene, /members: barycentreMemberBodies\(tree, previousScene\.trackedGroup\.id\)/);
  assert.match(scene, /name: mapEntry \? systemMapLabel\(node, tree\.name, tree\)\s*: node\.kind === 'Barycentre' \? bodyDesignation\(tree, node\)\.short/);
});

test('#178 C: orbit-resolution notices name a barycentre ancestor by its members', async () => {
  const { orbitResolution } = await import('../src/domain/orbitResolution.ts');
  const { systemAnchorId } = await import('../src/domain/hierarchy.ts');
  const full = { SemiMajorAxis: 4e8, Eccentricity: 0.01, OrbitalInclination: 0, Periapsis: 0, OrbitalPeriod: 1e6,
    AscendingNode: 0, MeanAnomaly: 0, timestamp: '2026-12-06T00:00:00Z' };
  const tree = buildHierarchy(snapshot([
    body(0, SYSTEM + ' A', 'Star', [], { StarType: 'G' }),
    body(10, 'Unknown body', 'Barycentre', [{ Star: 0 }]), // no orbital elements recorded
    body(11, SYSTEM + ' A 1', 'Planet', [{ Null: 10 }, { Star: 0 }], { PlanetClass: 'Rocky body', ...full }),
    body(12, SYSTEM + ' A 2', 'Planet', [{ Null: 10 }, { Star: 0 }], { PlanetClass: 'Rocky body', ...full })
  ]));
  const resolution = orbitResolution(tree, 11, systemAnchorId(tree));
  if (resolution?.kind !== 'inherited') throw new Error('expected an inherited resolution, got ' + resolution?.kind);
  assert.equal(resolution.ancestorName, 'A 1 + A 2 Barycentre');
  assert.equal(resolution.ancestorId, 10, 'exact identity unchanged');
});
