import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { LineSegments, Quaternion, Vector3 } from 'three';
import { buildDrawnHierarchy, buildHierarchy, positionsAt } from '../src/domain/hierarchy.ts';
import { buildSystemMap, fitSystemMap, systemMapLabel, systemMapName, systemMapMark, systemMapSourceNote, type SystemMapEntry } from '../src/domain/systemMap.ts';
import { layoutSceneLabels } from '../src/domain/sceneLabels.ts';
import { createSystemMapView, mapPortraitAxis, mapPortraitLighting } from '../src/rendering/systemMapView.ts';
import { orientDisplayLightSet, type DisplayLight } from '../src/rendering/lightingDisplay.ts';
import { body, fullOrbit, historicalSystem } from './fixtures/historicalOrbits.ts';

function hasLink(view: ReturnType<typeof createSystemMapView>, from: [number, number], to: [number, number]) {
  const points = (view.diagram.getObjectByName('parent-links') as LineSegments).geometry.getAttribute('position');
  const matches = (index: number, [x, y]: [number, number]) =>
    Math.abs(points.getX(index) - x) < 1e-4 && Math.abs(points.getY(index) - y) < 1e-4;
  for (let i = 0; i < points.count; i += 2) {
    if (matches(i, from) && matches(i + 1, to)) return true;
  }
  return false;
}

function hasHorizontalLink(view: ReturnType<typeof createSystemMapView>, left: number, right: number, yMatches: (y: number) => boolean) {
  const points = (view.diagram.getObjectByName('parent-links') as LineSegments).geometry.getAttribute('position');
  for (let i = 0; i < points.count; i += 2) {
    const x1 = points.getX(i), x2 = points.getX(i + 1), y = points.getY(i);
    if (Math.abs(y - points.getY(i + 1)) > 1e-4 || !yMatches(y)) continue;
    if (Math.min(right, Math.max(x1, x2)) - Math.max(left, Math.min(x1, x2)) > 1e-4) return true;
  }
  return false;
}

function assertStellarPlanetRow(view: ReturnType<typeof createSystemMapView>, host: SystemMapEntry, planets: SystemMapEntry[]) {
  let previous = host;
  for (const planet of planets) {
    assert.equal(planet.parentId, host.id);
    assert.equal(planet.y, host.y);
    assert.ok(hasLink(view, [previous.x, host.y], [planet.x, host.y]));
    previous = planet;
  }
  assert.ok(!hasHorizontalLink(view, planets[0].x, previous.x, y => y > host.y + 1e-4),
    'the stellar host has a single planetary chain without an overhead tier');
}

test('a star in a numbered orbit stays on its host row and its satellites alternate axes', () => {
  const name = 'Blaea Phlai JX-T d3-8';
  const tree = buildHierarchy({ name, address: '281379163683', bodies: [
    body(0, name, 'Star', { StarType: 'F' }),
    body(17, name + ' 2', 'Star', { ...fullOrbit([{ Star: 0 }], 9.65e11), StarType: 'Y', Radius: 5e7 }),
    body(8, name + ' 1', 'Planet', fullOrbit([{ Star: 0 }], 5.64e11)),
    body(19, name + ' 2 a', 'Planet', fullOrbit([{ Star: 17 }, { Star: 0 }], 1e9)),
    body(20, name + ' 2 a a', 'Planet', fullOrbit([{ Planet: 19 }, { Star: 17 }, { Star: 0 }], 1e8)),
    body(24, 'Outer barycentre', 'Barycentre', fullOrbit([{ Star: 0 }], 1.44e12)),
    body(26, name + ' 3', 'Planet', fullOrbit([{ Null: 24 }, { Star: 0 }], 1e8))
  ] });
  const layout = buildSystemMap(tree);
  const e = (id: number) => layout.entries.get(id)!;
  assert.equal(tree.nodes.get(17)?.kind, 'Star');
  assert.equal(tree.nodes.get(17)?.scan.StarType, 'Y');
  assert.equal(e(17).parentId, 0);
  assert.equal(e(17).axis, 'right');
  assert.equal(e(17).y, e(0).y);
  assert.ok(e(8).x < e(17).x && e(17).x < e(24).x);
  assert.equal(e(0).stellarRail, null);
  assert.ok(e(17).radius > 2 * e(8).radius);
  assert.equal(e(19).parentId, 17);
  assert.equal(e(19).axis, 'down');
  assert.equal(e(19).x, e(17).x);
  assert.equal(e(20).axis, 'right');

  const view = createSystemMapView(layout, new Quaternion(), id => id !== 24);
  assert.ok(hasLink(view, [e(8).x, e(8).y], [e(17).x, e(17).y]));
  assert.ok(hasLink(view, [e(17).x, e(17).y], [e(19).x, e(19).y]));
  view.dispose();
});

test('mixed systems separate stellar rows and planetary brackets and retain incomplete and numbered bodies', () => {
  const name = 'Synthetic roles';
  const tree = buildHierarchy({ name, address: '18446744073709551615', bodies: [
    body(0, 'Unknown body', 'Barycentre', {}),
    body(1, name + ' A', 'Star', { ...fullOrbit([{ Null: 0 }], 2e10), StarType: 'Y' }),
    body(2, name + ' B', 'Star', { ...fullOrbit([{ Null: 0 }], 3e10), StarType: 'TTS' }),
    body(5, name + ' A 1', 'Planet', fullOrbit([{ Star: 1 }, { Null: 0 }], 3e10)),
    body(10, name + ' A 2', 'Star', { Parents: [{ Star: 1 }, { Null: 0 }], StarType: 'L' }),
    body(9, name + ' A 3', 'Planet', fullOrbit([{ Star: 1 }, { Null: 0 }], 5e10)),
    body(11, name + ' AB 2', 'Star', { ...fullOrbit([{ Null: 0 }], 8e10), StarType: 'T' }),
    body(12, name + ' AB 1', 'Planet', fullOrbit([{ Null: 0 }], 9e10)),
    body(13, 'Satellite barycentre', 'Barycentre', fullOrbit([{ Star: 11 }, { Null: 0 }], 2e8)),
    body(14, 'Unnumbered satellite', 'Star', { ...fullOrbit([{ Null: 13 }, { Star: 11 }, { Null: 0 }], 1e7), StarType: 'K' }),
    body(15, name + ' AB 2 a a', 'Planet', fullOrbit([{ Star: 14 }, { Null: 13 }, { Star: 11 }, { Null: 0 }], 1e6)),
    body(16, name + ' 9', 'Star', { StarType: 'T' }),
    body(20, 'Planet pair', 'Barycentre', fullOrbit([{ Star: 1 }, { Null: 0 }], 6e10)),
    body(21, name + ' A 4', 'Planet', fullOrbit([{ Null: 20 }, { Star: 1 }, { Null: 0 }], 1e7)),
    body(22, name + ' A 5', 'Planet', { Parents: [{ Null: 20 }, { Star: 1 }, { Null: 0 }] }),
    body(23, name + ' A 6', 'Planet', fullOrbit([{ Star: 1 }, { Null: 0 }], 7e10))
  ] });
  const layout = buildSystemMap(tree);
  const e = (id: number) => layout.entries.get(id)!;
  assert.equal(tree.address, '18446744073709551615');
  assert.equal(e(1).axis, 'stellar');
  assert.equal(e(2).axis, 'stellar');
  assert.equal(e(10).axis, 'right');
  assert.ok(e(5).x < e(10).x && e(10).x < e(9).x);
  assert.ok(e(10).incomplete);
  assert.equal(e(11).axis, 'right');
  assert.equal(e(11).parentId, 0);
  assert.ok(e(9).x < e(11).x && e(11).x < e(12).x, 'measured axes take precedence over designations');
  assert.equal(e(13).axis, 'down');
  assert.equal(e(14).axis, 'down');
  assert.equal(e(14).parentId, 13);
  assert.equal(e(13).stellarRail, null);
  assert.equal(e(15).axis, 'right');
  assert.equal(e(16).parentId, null);
  assert.ok(e(16).incomplete);
  assert.ok(e(22).incomplete && e(21).x < e(22).x && e(22).x < e(23).x);
  const view = createSystemMapView(layout, new Quaternion(), id => ![0, 13, 20].includes(id));
  assertStellarPlanetRow(view, e(0), [e(11), e(12)]);
  assert.ok(hasLink(view, [e(5).x, e(5).y], [e(10).x, e(10).y]));
  assert.ok(hasLink(view, [e(22).x, e(20).y], [e(22).x, e(22).y + e(22).radius * 0.6]));
  assert.ok(!hasHorizontalLink(view, e(21).x, e(22).x, y => Math.abs(y - e(21).y) < 1e-4));
  view.dispose();
});

test('five circumbinary planets use one horizontal chain while component stars keep their own families', () => {
  const tree = buildHierarchy({ name: 'Synthetic binary', address: '18446744073709551615', bodies: [
    body(0, 'Unknown body', 'Barycentre', {}),
    body(1, 'A', 'Star', fullOrbit([{ Null: 0 }], 1e10)),
    body(2, 'B', 'Star', fullOrbit([{ Null: 0 }], 2e10)),
    body(12, 'A 2', 'Planet', fullOrbit([{ Star: 1 }, { Null: 0 }], 4e10)),
    body(11, 'A 1', 'Planet', fullOrbit([{ Star: 1 }, { Null: 0 }], 3e10)),
    body(21, 'A 1 a', 'Planet', fullOrbit([{ Planet: 11 }, { Star: 1 }, { Null: 0 }], 1e8)),
    body(22, 'A 1 b', 'Planet', fullOrbit([{ Planet: 11 }, { Star: 1 }, { Null: 0 }], 2e8)),
    body(31, 'B 1', 'Planet', fullOrbit([{ Star: 2 }, { Null: 0 }], 1e11)),
    ...Array.from({ length: 5 }, (_, i) => body(40 + i, 'AB ' + (i + 1), 'Planet', fullOrbit([{ Null: 0 }], (i + 3) * 1e11)))
  ] });
  const strict = positionsAt(tree, Date.UTC(2026, 10), 'linear', 1);
  const layout = buildSystemMap(tree);
  const entry = (id: number) => layout.entries.get(id)!;
  assert.equal(tree.address, '18446744073709551615');
  assert.equal(entry(2).parentId, 0);
  assert.equal(systemMapLabel(tree.nodes.get(0)!, tree.name), 'Barycentre 0');
  assert.equal(entry(21).parentId, 11);
  assert.equal(entry(31).parentId, 2);
  assert.equal(entry(40).parentId, 0);
  assert.ok(entry(0).x < entry(1).x);
  assert.equal(entry(1).x, entry(2).x);
  assert.ok(entry(1).y > entry(0).y && entry(0).y > entry(2).y);
  assert.equal(entry(40).y, entry(0).y);
  assert.ok(entry(40).x > Math.max(entry(12).x, entry(31).x));
  assert.equal(entry(11).y, entry(1).y);
  assert.equal(entry(12).y, entry(11).y);
  assert.ok(entry(12).x > entry(11).x);
  assert.equal(entry(21).x, entry(11).x);
  assert.equal(entry(22).x, entry(21).x);
  assert.ok(entry(11).y > entry(21).y && entry(21).y > entry(22).y);
  assert.ok(entry(31).y === entry(2).y && entry(31).y < entry(22).y);
  assert.equal([...layout.entries.values()].some(e => e.incomplete), false);
  assert.deepEqual(positionsAt(tree, Date.UTC(2026, 10), 'linear', 1), strict);

  const view = createSystemMapView(layout, new Quaternion(), id => id !== 0);
  const host = entry(0);
  const rail = host.stellarRail!;
  assert.equal(rail.x, host.x);
  assert.ok(hasLink(view, [host.x, entry(1).y], [host.x, entry(2).y]));
  assert.ok(hasLink(view, [host.x, entry(1).y], [entry(1).x - entry(1).radius * 0.6, entry(1).y]));
  assertStellarPlanetRow(view, host, [40, 41, 42, 43, 44].map(entry));
  assert.ok(hasLink(view, [entry(11).x, entry(11).y], [entry(12).x, entry(12).y]));
  view.dispose();
});

test('nested satellite axes alternate and the next planetary tile clears the whole family', () => {
  const tree = buildHierarchy({ name: 'Nested', address: '9007199254740993', bodies: [
    body(0, 'Nested', 'Star', {}),
    body(1, 'Nested A', 'Planet', fullOrbit([{ Star: 0 }], 1e10)),
    body(2, 'Nested Planet with a longer name', 'Planet', fullOrbit([{ Star: 0 }], 2e10)),
    body(3, 'Nested A a', 'Planet', fullOrbit([{ Planet: 1 }, { Star: 0 }], 1e8)),
    body(4, 'Nested A a i', 'Planet', fullOrbit([{ Planet: 3 }, { Planet: 1 }, { Star: 0 }], 1e7)),
    body(5, 'Nested A a ii', 'Planet', fullOrbit([{ Planet: 3 }, { Planet: 1 }, { Star: 0 }], 2e7)),
    body(6, 'Nested A a ii α', 'Planet', fullOrbit([{ Planet: 5 }, { Planet: 3 }, { Planet: 1 }, { Star: 0 }], 1e6)),
    body(7, 'Nested A a ii α 1', 'Planet', fullOrbit([{ Planet: 6 }, { Planet: 5 }, { Planet: 3 }, { Planet: 1 }, { Star: 0 }], 1e5)),
    body(8, 'Nested A b', 'Planet', fullOrbit([{ Planet: 1 }, { Star: 0 }], 2e8))
  ] });
  const diagram = buildSystemMap(tree);
  const e = (id: number) => diagram.entries.get(id)!;
  const downward = (child: number, parent: number) => {
    assert.equal(e(child).parentId, parent);
    assert.equal(e(child).axis, 'down');
    assert.equal(e(child).x, e(parent).x);
    assert.ok(e(child).y < e(parent).y);
  };
  const rightward = (child: number, parent: number) => {
    assert.equal(e(child).parentId, parent);
    assert.equal(e(child).axis, 'right');
    assert.equal(e(child).y, e(parent).y);
    assert.ok(e(child).x > e(parent).x);
  };
  downward(3, 1);
  rightward(4, 3);
  rightward(5, 3);
  downward(6, 5);
  rightward(7, 6);
  downward(8, 1);
  assert.ok(e(2).x > e(7).x + e(7).radius + e(2).radius);
  assert.ok(e(8).y < e(6).y - e(6).radius - e(8).radius);

  const view = createSystemMapView(diagram, new Quaternion(), () => true);
  for (const [from, to] of [[0, 1], [1, 2], [1, 3], [3, 8], [3, 4], [4, 5], [5, 6], [6, 7]]) {
    assert.ok(hasLink(view, [e(from).x, e(from).y], [e(to).x, e(to).y]), 'connector to ' + to);
  }
  view.dispose();
});

test('nested stellar groups reserve their full width before laying out circumbinary worlds', () => {
  const tree = buildHierarchy({ name: 'Trinary', address: '9007199254740993', bodies: [
    body(0, 'Outer group', 'Barycentre', {}),
    body(20, 'Inner group', 'Barycentre', fullOrbit([{ Null: 0 }], 1e10)),
    body(1, 'A', 'Star', fullOrbit([{ Null: 20 }, { Null: 0 }], 1e9)),
    body(2, 'B', 'Star', fullOrbit([{ Null: 20 }, { Null: 0 }], 2e9)),
    body(3, 'C', 'Star', fullOrbit([{ Null: 0 }], 2e10)),
    body(4, 'B 1', 'Planet', fullOrbit([{ Star: 2 }, { Null: 20 }, { Null: 0 }], 1e10)),
    body(5, 'AB 1', 'Planet', fullOrbit([{ Null: 20 }, { Null: 0 }], 2e11)),
    body(6, 'ABC 1', 'Planet', fullOrbit([{ Null: 0 }], 3e12)),
    body(7, 'AB 2', 'Planet', fullOrbit([{ Null: 20 }, { Null: 0 }], 4e11)),
    body(8, 'ABC 2', 'Planet', fullOrbit([{ Null: 0 }], 4e12))
  ] });
  const layout = buildSystemMap(tree);
  const e = (id: number) => layout.entries.get(id)!;
  assert.equal(e(20).parentId, 0);
  assert.equal(e(1).parentId, 20);
  assert.equal(e(3).parentId, 0);
  assert.equal(e(5).parentId, 20);
  assert.equal(e(6).parentId, 0);
  assert.ok(e(0).x < e(20).x && e(20).x === e(3).x && e(20).x < e(1).x);
  assert.ok(e(1).x === e(2).x && e(1).y > e(2).y && e(2).y > e(3).y);
  assert.ok(e(2).x < e(4).x && e(4).x < e(5).x && e(5).x < e(6).x);
  assert.equal(e(5).y, e(20).y);
  assert.equal(e(6).y, e(0).y);
  assert.ok(e(20).y > e(0).y && e(0).y > e(3).y);
  assert.ok(e(1).y > e(20).y && e(20).y > e(2).y);
  const view = createSystemMapView(layout, new Quaternion(), id => id !== 0 && id !== 20);
  assert.ok(hasLink(view, [e(0).x, e(20).y], [e(20).x - e(20).radius * 0.6, e(20).y]));
  assert.ok(hasLink(view, [e(20).x, e(1).y], [e(1).x - e(1).radius * 0.6, e(1).y]));
  assert.ok(!hasLink(view, [e(0).x, e(1).y], [e(1).x - e(1).radius * 0.6, e(1).y]));
  assertStellarPlanetRow(view, e(20), [e(5), e(7)]);
  assertStellarPlanetRow(view, e(0), [e(6), e(8)]);
  view.dispose();
});

test('an ordinary planetary row meets the first group member and resumes beyond the pair', () => {
  const tree = buildHierarchy({ name: 'Planet pairs', address: '9007199254740993', bodies: [
    body(0, 'Sun', 'Star', {}),
    body(1, 'Inner planet', 'Planet', fullOrbit([{ Star: 0 }], 1e10)),
    body(2, 'Planet pair', 'Barycentre', fullOrbit([{ Star: 0 }], 2e10)),
    body(3, 'First member', 'Planet', fullOrbit([{ Null: 2 }, { Star: 0 }], 1e7)),
    body(4, 'Second member', 'Planet', fullOrbit([{ Null: 2 }, { Star: 0 }], 2e7)),
    body(5, 'Outer planet', 'Planet', fullOrbit([{ Star: 0 }], 3e10))
  ] });
  const layout = buildSystemMap(tree);
  const [host, inner, centre, first, second, outer] = [0, 1, 2, 3, 4, 5].map(id => layout.entries.get(id)!);
  assert.ok([inner, first, second, outer].every(entry => entry.y === host.y));
  assert.ok(inner.x < first.x && first.x < second.x && second.x < outer.x);
  assert.ok(centre.y > first.y + first.extent);
  assert.deepEqual([first.parentId, second.parentId, outer.parentId], [2, 2, 0]);
  assert.equal(centre.junction!.y, host.y);
  assert.ok(first.x < centre.x && centre.x < second.x);

  const view = createSystemMapView(layout, new Quaternion(), id => id !== 2);
  assert.ok(hasLink(view, [host.x, host.y], [inner.x, inner.y]));
  assert.ok(!hasLink(view, [centre.x, host.y], [centre.x, centre.y - centre.radius * 0.6]));
  const start = centre.junction!.x;
  assert.ok(hasLink(view, [inner.x, inner.y], [first.x, first.y]));
  assert.ok(!hasLink(view, [start, host.y], [start, centre.y]));
  assert.ok(!hasHorizontalLink(view, start, first.x, y => Math.abs(y - centre.y) < 1e-4));
  assert.ok(hasLink(view, [first.x, centre.y], [second.x, centre.y]));
  for (const member of [first, second]) {
    assert.ok(hasLink(view, [member.x, centre.y], [member.x, member.y + member.radius * 0.6]));
  }
  assert.ok(hasLink(view, [second.x + second.radius + 0.45, second.y], [outer.x, outer.y]));
  assert.ok(!hasHorizontalLink(view, first.x, second.x, y => Math.abs(y - host.y) < 1e-4));
  const links = (view.diagram.getObjectByName('parent-links') as LineSegments).geometry.getAttribute('position');
  assert.ok(Array.from({ length: links.count }, (_, index) => links.getY(index)).every(y => y >= host.y - 1e-4));
  view.dispose();
});

test('nested moon barycentres use separate lanes to the left of one moon column', () => {
  const tree = buildHierarchy({ name: 'Moon pairs', address: '9007199254740993', bodies: [
    body(0, 'Sun', 'Star', {}),
    body(1, 'Planet', 'Planet', fullOrbit([{ Star: 0 }], 1e10)),
    body(2, 'Inner moon', 'Planet', fullOrbit([{ Planet: 1 }, { Star: 0 }], 1e8)),
    body(3, 'Outer group', 'Barycentre', fullOrbit([{ Planet: 1 }, { Star: 0 }], 2e8)),
    body(4, 'Inner group', 'Barycentre', fullOrbit([{ Null: 3 }, { Planet: 1 }, { Star: 0 }], 1e7)),
    body(5, 'Grouped moon', 'Planet', fullOrbit([{ Null: 4 }, { Null: 3 }, { Planet: 1 }, { Star: 0 }], 1e6)),
    body(6, 'Outer member', 'Planet', fullOrbit([{ Null: 3 }, { Planet: 1 }, { Star: 0 }], 2e7)),
    body(7, 'Outer moon', 'Planet', fullOrbit([{ Planet: 1 }, { Star: 0 }], 3e8))
  ] });
  const layout = buildSystemMap(tree);
  const [planet, inner, outerGroup, innerGroup, innerMember, outerMember, outer] =
    [1, 2, 3, 4, 5, 6, 7].map(id => layout.entries.get(id)!);
  assert.ok([inner, innerMember, outerMember, outer].every(entry => entry.x === planet.x));
  assert.ok(inner.y > innerMember.y && innerMember.y > outerMember.y && outerMember.y > outer.y);
  assert.ok(outerGroup.x < innerGroup.x - innerGroup.extent && innerGroup.x < planet.x);
  assert.deepEqual([innerGroup.parentId, innerMember.parentId, outerMember.parentId, outer.parentId], [3, 4, 3, 1]);
  assert.equal(outerGroup.junction!.x, planet.x);
  assert.ok(Math.abs(outerGroup.x - innerGroup.x) < 3);

  const view = createSystemMapView(layout, new Quaternion(), id => id !== 3 && id !== 4);
  assert.ok(hasLink(view, [planet.x, planet.y], [inner.x, inner.y]));
  assert.ok(!hasLink(view, [planet.x, outerGroup.y], [outerGroup.x + outerGroup.radius * 0.6, outerGroup.y]));
  assert.ok(hasLink(view, [outerGroup.x, innerGroup.y], [innerGroup.x - innerGroup.radius * 0.6, innerGroup.y]));
  assert.ok(hasLink(view, [innerGroup.x, innerMember.y], [innerMember.x - innerMember.radius * 0.6, innerMember.y]));
  assert.ok(hasLink(view, [outerGroup.x, outerMember.y], [outerMember.x - outerMember.radius * 0.6, outerMember.y]));
  assert.ok(hasLink(view, [planet.x, outerMember.y - outerMember.radius - 0.45], [outer.x, outer.y]));
  const links = (view.diagram.getObjectByName('parent-links') as LineSegments).geometry.getAttribute('position');
  assert.ok(Array.from({ length: links.count }, (_, index) => links.getX(index)).every(x => x <= planet.x + 1e-4));
  for (let i = 0; i < links.count; i += 2) {
    if (Math.abs(links.getX(i) - planet.x) < 1e-4 && Math.abs(links.getX(i + 1) - planet.x) < 1e-4) {
      assert.ok(links.getY(i + 1) > innerMember.y || links.getY(i) < outerMember.y,
        'the bracket replaces the column inside the group');
    }
  }
  view.focus(outerGroup.id);
  assert.equal(view.pose().x, outerGroup.x);
  assert.equal(view.pose().y, outerGroup.y);
  view.fit();
  assert.ok([outerGroup, innerGroup, outer].every(entry =>
    Math.abs(new Vector3(entry.x, entry.y, 0).project(view.camera).x) < 1));
  view.dispose();
});

test('three nested planetary tiers keep their direct endpoints with deep moon families', () => {
  const name = 'Deep group';
  const bodies = [
    body(0, 'Host', 'Star', {}),
    body(1, 'Outer group', 'Barycentre', fullOrbit([{ Star: 0 }], 1e10)),
    body(2, 'Middle group', 'Barycentre', fullOrbit([{ Null: 1 }, { Star: 0 }], 1e9)),
    body(3, 'Inner group', 'Barycentre', {}), // inferred parent link, no orbit elements
    body(4, name + ' 1', 'Planet', fullOrbit([{ Null: 3 }, { Null: 2 }, { Null: 1 }, { Star: 0 }], 1e7)),
    body(5, name + ' 2', 'Planet', fullOrbit([{ Null: 2 }, { Null: 1 }, { Star: 0 }], 2e9)),
    body(6, name + ' 3', 'Planet', fullOrbit([{ Null: 1 }, { Star: 0 }], 3e9)),
    body(7, 'Other group', 'Barycentre', fullOrbit([{ Star: 0 }], 2e10)),
    body(8, name + ' 4', 'Planet', fullOrbit([{ Null: 7 }, { Star: 0 }], 1e8))
  ];
  const moons = Array.from({ length: 20 }, (_, i) => body(20+i, 'Moon ' + i, 'Planet',
    fullOrbit([{ Planet: 4 }, { Null: 3 }, { Null: 2 }, { Null: 1 }, { Star: 0 }], (i+1)*1e6)));
  const build = (members: typeof bodies) => buildSystemMap(buildHierarchy({
    name, address: '18446744073709551615', bodies: members
  }));
  const base = build(bodies);
  const layout = build([...bodies, ...moons]);
  const e = (id: number) => layout.entries.get(id)!;
  assert.ok(e(4).x < e(5).x && e(5).x < e(6).x && e(6).x < e(8).x);
  const measured = build(bodies.map(member => member.id === 3
    ? body(3, 'Inner group', 'Barycentre', fullOrbit([{ Null: 2 }, { Null: 1 }, { Star: 0 }], 5e9))
    : member));
  assert.ok(measured.entries.get(5)!.x < measured.entries.get(4)!.x, 'a measured group keeps its recorded order');
  assert.ok(layout.height > base.height * 2);
  for (const id of [1, 2, 3, 7]) {
    const before = base.entries.get(id)!;
    assert.ok(Math.abs((e(id).y - e(id).junction!.y) - (before.y - before.junction!.y)) < 1e-8);
  }
  assert.ok(e(1).y > e(2).y && e(2).y > e(3).y && e(3).y > e(4).y);
  assert.ok(e(3).incomplete && e(4).incomplete);
  assert.deepEqual(build([...moons, ...bodies].reverse()), layout);

  const view = createSystemMapView(layout, new Quaternion(), id => ![1, 2, 3, 7].includes(id));
  const stem = (host: number, child: number) =>
    hasLink(view, [e(child).x, e(host).y], [e(child).x, e(child).y + e(child).radius * 0.6]);
  for (const [host, child] of [[1, 2], [1, 6], [2, 3], [2, 5], [3, 4], [7, 8]]) assert.ok(stem(host, child));
  assert.ok(!stem(1, 4) && !stem(2, 4) && !stem(1, 8) && !stem(3, 20));
  assert.ok(hasLink(view, [e(0).x, e(0).y], [e(4).x, e(4).y]));
  for (const id of [1, 2, 3]) {
    const group = e(id), junction = group.junction!;
    assert.ok(!hasLink(view, [junction.x, junction.y], [junction.x, group.y]));
  }
  assert.ok(!hasHorizontalLink(view, e(4).x, e(6).x, y => Math.abs(y - e(4).y) < 1e-4));
  const markers = (view.diagram.getObjectByName('map-markers') as LineSegments).geometry.getAttribute('position');
  assert.equal(markers.count, 4 * 8, 'only the four bracket anchors, including the incomplete marker, are drawn');
  view.dispose();
});

test('inferred and detached barycentres offset only the trees supported by recorded ancestry', () => {
  const tree = buildHierarchy({ name: 'Sparse', address: '9007199254740993', bodies: [
    body(0, 'Host', 'Star', {}),
    body(2, 'Known member', 'Planet', { Parents: [{ Null: 1 }, { Star: 0 }] }),
    body(4, 'Detached member', 'Planet', { Parents: [{ Null: 3 }] })
  ] });
  const layout = buildSystemMap(tree);
  const [host, inferred, member, detached, detachedMember] = [0, 1, 2, 3, 4].map(id => layout.entries.get(id)!);
  assert.ok(inferred.incomplete && detached.incomplete);
  assert.equal(member.y, host.y);
  assert.ok(inferred.y > member.y && detached.y > detachedMember.y);
  assert.equal(detached.parentId, null);
  assert.equal(detachedMember.parentId, detached.id);
  const view = createSystemMapView(layout, new Quaternion(), id => id !== 1 && id !== 3);
  assert.ok(hasLink(view, [detachedMember.x, detached.y], [detachedMember.x, detachedMember.y + detachedMember.radius * 0.6]));
  assert.ok(!hasLink(view, [host.x, host.y], [detached.x, host.y]));
  view.dispose();
});

test('symbolic size bands favour body classes over radius extremes and reserve bands without shrinking the disc', () => {
  const tree = buildHierarchy({ name: 'Scale', address: '9007199254740993', bodies: [
    body(0, 'Compact star', 'Star', { Radius: 2e4 }),
    body(1, 'Gas giant', 'Planet', { ...fullOrbit([{ Star: 0 }], 1e10), PlanetClass: 'Class II gas giant', Radius: 3e7,
      Rings: [{ Name: 'Gas giant A Ring' }] }),
    body(2, 'Terrestrial', 'Planet', { ...fullOrbit([{ Star: 0 }], 2e10), PlanetClass: 'Rocky body', Radius: 2e7 }),
    body(3, 'Moon', 'Planet', { ...fullOrbit([{ Planet: 2 }, { Star: 0 }], 1e8), Radius: 1e6 }),
    body(4, 'Submoon', 'Planet', { ...fullOrbit([{ Planet: 3 }, { Planet: 2 }, { Star: 0 }], 1e7) })
  ] });
  const layout = buildSystemMap(tree);
  const [star, giant, world, moon, submoon] = [0, 1, 2, 3, 4].map(id => layout.entries.get(id)!);
  assert.ok(star.radius > 2 * giant.radius);
  assert.ok(giant.radius > world.radius && world.radius > moon.radius && moon.radius > submoon.radius);
  assert.ok(submoon.radius >= 0.22);
  assert.ok(giant.extent > giant.radius && giant.x + giant.extent < world.x - world.extent);
  assert.equal(world.radius, world.extent);
});

test('map portrait shows an equatorial face and shallow rings under rotated recorded lighting', () => {
  const pole = new Vector3(0, 1, 0).applyQuaternion(mapPortraitAxis);
  assert.ok(Math.abs(pole.z) < 0.4 && Math.abs(pole.z) > 0.2);
  const lights: DisplayLight[] = [
    { direction: { x: 1, y: 0, z: 0 }, color: [0.3, 0.4, 0.5], sourceIds: [7] },
    { direction: { x: 0, y: 0, z: -1 }, color: [3, 4, 5], sourceIds: [8] }
  ];
  const saved = structuredClone(lights);
  const scratch = new Vector3();
  const rotation = mapPortraitLighting(lights, new Quaternion(), scratch);
  const portrait = orientDisplayLightSet({ lights }, v => scratch.set(v.x, v.y, v.z).applyQuaternion(rotation).clone())!;
  assert.ok(portrait.lights[1].direction.z > 0.85);
  assert.ok(Math.abs(new Vector3().copy(portrait.lights[0].direction).dot(portrait.lights[1].direction)) < 1e-8);
  assert.deepEqual(portrait.lights.map(light => [light.color, light.sourceIds]), lights.map(light => [light.color, light.sourceIds]));
  assert.deepEqual(lights, saved);
  assert.deepEqual(mapPortraitLighting([], rotation, scratch).toArray(), [0, 0, 0, 1]);
});

test('historical and malformed hierarchies stay finite without adding orbit measurements', () => {
  const history = historicalSystem();
  const snapshot = structuredClone(history);
  const tree = buildHierarchy(history);
  const map = buildSystemMap(tree);
  assert.equal(map.entries.size, 10);
  assert.equal(map.entries.get(17)?.parentId, 16);
  assert.equal(map.entries.get(22)?.parentId, 2);
  assert.ok([...map.entries.values()].every(entry => entry.incomplete));
  assert.deepEqual(history, snapshot);
  assert.ok(positionsAt(tree, 0, 'linear', 1).get(17) === null);
  const cycle = buildHierarchy({ address: '9007199254740993', name: 'Cycle', bodies: [
    body(1, 'A', 'Planet', { Parents: [{ Planet: 2 }] }),
    body(2, 'B', 'Planet', { Parents: [{ Planet: 1 }] }),
    body(3, 'Unknown object', 'Unknown', {})
  ] });
  const diagram = buildSystemMap(cycle);
  const roots = [...diagram.entries.values()].filter(e => e.parentId === null);
  assert.deepEqual(roots.map(e => e.id), [3, 1]);
  assert.ok([...diagram.entries.values()].every(e => e.incomplete && Number.isFinite(e.y)));
});

test('asteroid belt clusters are absent from map chains and their host keeps the recorded belt', () => {
  const name = 'Belt system';
  const belt = { Name: name + ' A Belt', RingClass: 'eRingClass_Metalic', InnerRad: 8e8, OuterRad: 9e8 };
  const tree = buildHierarchy({ name, address: '9007199254740993', bodies: [
    body(0, name, 'Star', { Rings: [belt] }),
    body(2, name + ' A Belt Cluster 1', 'Unknown', { Parents: [{ Ring: 1 }, { Star: 0 }] }),
    body(4, name + ' 1', 'Planet', fullOrbit([{ Star: 0 }], 1e10))
  ] });
  const layout = buildSystemMap(tree);
  assert.deepEqual([...layout.entries.keys()], [0, 4]);
  assert.equal(tree.nodes.get(2)?.parentId, 0);
  assert.deepEqual(tree.nodes.get(0)?.scan.Rings, [belt]);
  assert.ok(layout.entries.get(0)!.extent > layout.entries.get(0)!.radius);
  const view = createSystemMapView(layout, new Quaternion(), id => id !== 2);
  const batch = view.diagram.getObjectByName('map-markers') as LineSegments;
  assert.equal(batch.geometry.getAttribute('position').count, 0);
  view.dispose();
});

test('dense moons occupy separate rows and orthographic fit, pan and zoom preserve the sky heading', () => {
  const moons = Array.from({ length: 180 }, (_, index) => body(index + 2, 'Moon ' + index, 'Planet',
    fullOrbit([{ Planet: 1 }, { Star: 0 }], 1e8 + index * 1e7)));
  const tree = buildHierarchy({ name: 'Dense', address: '9007199254740993', bodies: [
    body(0, 'Star', 'Star', {}), body(1, 'Planet', 'Planet', fullOrbit([{ Star: 0 }], 1e10)), ...moons
  ] });
  const layout = buildSystemMap(tree);
  const dots = [...layout.entries.values()].filter(e => e.parentId === 1);
  assert.equal(dots.length, 180);
  assert.equal(new Set(dots.map(e => e.y)).size, 180);
  assert.ok(dots.every(e => e.axis === 'down' && e.x === layout.entries.get(1)?.x));
  assert.deepEqual(buildSystemMap(buildHierarchy({ name: tree.name, address: tree.address,
    bodies: [...tree.nodes.values()].reverse() })), layout);
  const frame = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), Math.PI / 3);
  const map = createSystemMapView(layout, frame, () => true);
  map.resize(412, 700);
  assert.deepEqual(map.pose(), fitSystemMap(layout, 412 / 700));
  assert.ok(dots.every(entry => Math.abs(new Vector3(entry.x, entry.y, 0).applyQuaternion(frame).project(map.camera).y) < 0.8));
  const skyHeading = map.skyCamera.quaternion.clone();
  const previous = map.pose();
  map.focus(dots[84].id);
  assert.equal(map.pose().height, 32);
  assert.notDeepEqual(map.pose(), previous);
  map.zoom(0.5);
  map.pan(4, -20, 700);
  assert.equal(map.pose().height, 16);
  assert.deepEqual(map.skyCamera.quaternion.toArray(), skyHeading.toArray());
  assert.deepEqual(map.skyCamera.position.toArray(), [0, 0, 0]);
  let disposed = 0;
  for (const child of map.diagram.children) {
    assert.ok(child instanceof LineSegments);
    child.geometry.addEventListener('dispose', () => disposed++);
    child.material.addEventListener('dispose', () => disposed++);
  }
  const links = map.diagram.getObjectByName('parent-links')!;
  map.setLinks(false);
  assert.equal(links.visible, false);
  map.fit();
  assert.deepEqual(map.pose(), previous);
  map.dispose();
  assert.equal(disposed, 4, 'both map batches free their buffers and materials');
});

test('map labels can sit below the artwork without losing collision culling or narrow-edge handling', () => {
  const one = { id: 1, name: 'Planet one', x: 120, y: 30, depth: 1, selected: false, star: false, centered: true };
  const positions = layoutSceneLabels([one, { ...one, id: 2 }, { ...one, id: 3, x: 24, y: 63 }], 200, 100);
  assert.deepEqual(positions.map(p => [p.id, p.side]), [[1, 'center'], [3, 'right']]);
  const noCoveredBodies = layoutSceneLabels([one, { ...one, id: 3, x: 24, y: 63 }], 200, 100, undefined,
    [{ left: 114, right: 126, top: 21, bottom: 35 }]);
  assert.deepEqual(noCoveredBodies.map(p => p.id), [3]);
});

test('mode switches use the live scene and scientific lighting remains on the strict metre solve', () => {
  const source = readFileSync(new URL('../src/rendering/OrreryScene.tsx', import.meta.url), 'utf8');
  assert.match(source, /sceneActions\.current\?\.setWorkspaceView\(workspaceView\)/);
  assert.match(source, /sceneSky\.setScene\(mapView\.sky\)/);
  assert.match(source, /const geometry = lightingGeometryAt\(tree, clock, \{ estimates \}\);\s*const physical = geometry\.physical/);
  assert.match(source, /mapView\?\.dispose\(\)/);
  assert.match(source, /element\.removeEventListener\('keydown', mapKeys\)/);
  const effectDependencies = source.match(/\}\), \[tree, schematicLayout, webglGeneration[^\]]+\]/)?.[0];
  assert.ok(effectDependencies);
  assert.doesNotMatch(effectDependencies, /workspaceView/);
});

function growingSystem(planets: number) {
  return buildSystemMap(buildHierarchy({ name: 'Grow', address: '9007199254740993', bodies: [
    body(0, 'Star', 'Star', {}),
    ...Array.from({ length: planets }, (_, index) =>
      body(index + 1, 'Planet ' + (index + 1), 'Planet', fullOrbit([{ Star: 0 }], 1e10 * (index + 1))))
  ] }));
}

test('A managed System Map fit follows a grown layout, a moved one is kept', () => {
  const before = growingSystem(2), after = growingSystem(7);
  const frame = new Quaternion();
  const first = createSystemMapView(before, frame, () => true);
  first.resize(900, 500);
  assert.equal(first.fitted(), true);
  const managed = createSystemMapView(after, frame, () => true, first.pose(), first.fitted());
  managed.resize(900, 500);
  assert.deepEqual(managed.pose(), fitSystemMap(after, 900 / 500), 'refits the live-grown layout');
  assert.equal(managed.fitted(), true);

  first.pan(30, 0, 500);
  assert.equal(first.fitted(), false);
  const moved = createSystemMapView(after, frame, () => true, first.pose(), first.fitted());
  moved.resize(900, 500);
  assert.deepEqual(moved.pose(), first.pose(), 'a manually moved map keeps its pose across a rebuild');
  moved.fit();
  assert.deepEqual(moved.pose(), fitSystemMap(after, 900 / 500), 'explicit Fit System still refits');
  for (const view of [first, managed, moved]) view.dispose();
});

test('System Map discovery framing and manual-input wiring', () => {
  const app = readFileSync(new URL('../src/ui/App.tsx', import.meta.url), 'utf8');
  const fit = app.match(/const fitDiscovery = [\s\S]*?\n        \};/)?.[0] ?? '';
  assert.match(fit, /liveDiscoveryFit\(/);
  assert.doesNotMatch(fit, /isSystemMap/, 'the System Map is no longer excluded from discovery fits');
  assert.match(fit, /manualCameraRevisionRef\.current !== cameraRevision/, 'manual camera guard retained');
  const scene = readFileSync(new URL('../src/rendering/OrreryScene.tsx', import.meta.url), 'utf8');
  assert.match(scene, /const panMap = \(dx: number, dy: number\) => \{\s*cameraInteractionRef\.current\?\.\(\);/);
  assert.match(scene, /const zoomMap = \(factor: number\) => \{ cameraInteractionRef\.current\?\.\(\);/);
  assert.match(scene, /fitSystem: \(\) => \{\s*if \(showingMap\) \{ mapView!\.fit\(\)/);
});

test('System Map fit is tight, centred, deterministic and never looser than before', () => {
  const layouts = [growingSystem(1), growingSystem(2), growingSystem(9), buildSystemMap(buildHierarchy(historicalSystem()))];
  for (const layout of layouts) {
    const b = layout.bounds!;
    assert.ok(b && b.maxX > b.minX && b.maxY > b.minY);
    assert.ok(b.maxX - b.minX <= layout.width && b.maxY - b.minY <= layout.height, 'within the packed rectangle');
    for (const entry of layout.entries.values()) {
      assert.ok(entry.x >= b.minX && entry.x <= b.maxX && entry.y >= b.minY && entry.y <= b.maxY);
    }
    for (const aspect of [0.56, 1, 1.19, 1.59, 1.78, 2.39, 0, NaN, -3, Infinity]) {
      const fit = fitSystemMap(layout, aspect);
      const legacyAspect = Number.isFinite(aspect) && aspect > 0 ? Math.max(0.1, aspect) : 1;
      const legacy = Math.max(18, layout.height / 0.8, layout.width / legacyAspect * 1.12);
      assert.ok(Number.isFinite(fit.height) && fit.height >= 18 && fit.height <= legacy + 1e-9);
      assert.equal(fit.x, (b.minX + b.maxX) / 2);
      assert.deepEqual(fit, fitSystemMap(layout, aspect));
      // The tight bounds with the packer's margin stay inside the frustum.
      if (Number.isFinite(aspect) && aspect > 0) {
        assert.ok(fit.height >= (b.maxY - b.minY) / 0.8 - 1e-9, 'vertical padding keeps links and labels clear');
        assert.ok(fit.height * Math.max(0.1, aspect) >= (b.maxX - b.minX) * 1.12 - 1e-9);
      }
    }
  }
  assert.deepEqual(fitSystemMap({ entries: new Map(), width: 4, height: 4 }, 1), { x: 0, y: 0, height: 18 });
});

test('the map marks bodies known only from community data and leaves journal bodies unchanged', () => {
  const name = 'Mark';
  const long = 'Unusually Long Community World Name';
  const system = {
    name, address: '9000000091001',
    bodies: [
      body(0, name, 'Star', { StarType: 'K' }),
      body(1, name + ' 1', 'Planet', fullOrbit([{ Star: 0 }], 7e10)),
      body(2, name + ' 2', 'Planet', fullOrbit([{ Star: 0 }], 1.3e11))
    ],
    communityBodies: [
      body(3, name + ' 3', 'Planet', fullOrbit([{ Star: 0 }], 2e11)),
      body(5, name + ' 1 a', 'Planet', fullOrbit([{ Planet: 1 }, { Star: 0 }], 6e8)),
      body(6, long, 'Planet', fullOrbit([{ Star: 0 }], 3.9e11)),
      body(7, name + ' 4', 'Planet', fullOrbit([{ Star: 0 }], 5e11))
    ]
  };
  const tree = buildDrawnHierarchy(system);
  const label = (id: number) => systemMapLabel(tree.nodes.get(id)!, tree.name, tree);
  assert.deepEqual([0, 1, 2, 3, 5, 6, 7].map(label),
    [name, '1', '2', '\u25c7 3', '\u25c7 1 a', '\u25c7 ' + long, '\u25c7 4']);
  for (const id of tree.nodes.keys()) {
    assert.equal(systemMapName(tree.nodes.get(id)!, tree.name, tree), label(id).replace('\u25c7 ', ''));
  }

  // Short names stay at the minimum label width, so only the marked text changes;
  // the same bodies recorded in the journal pack identically.
  const recorded = buildSystemMap(buildHierarchy({ name, address: system.address,
    bodies: [...system.bodies, ...system.communityBodies.filter(record => record.id !== 6)] }));
  const short = buildSystemMap(buildDrawnHierarchy({ ...system,
    communityBodies: system.communityBodies.filter(record => record.id !== 6) }));
  for (const [id, entry] of short.entries) {
    assert.deepEqual([entry.x, entry.y], [recorded.entries.get(id)!.x, recorded.entries.get(id)!.y]);
  }

  // Marked labels still do not collide, including the long one, at the fitted size.
  const layout = buildSystemMap(tree);
  const pose = fitSystemMap(layout, 16 / 9);
  const height = 900, scale = height / pose.height;
  const candidates = [...layout.entries.values()].map(entry => ({
    id: entry.id, name: label(entry.id), centered: true, depth: 1, selected: false, star: entry.id === 0,
    x: (entry.x - pose.x) * scale + height * 8 / 9,
    y: height / 2 - (entry.y - pose.y) * scale + entry.radius * scale + 12.5
  }));
  assert.equal(layoutSceneLabels(candidates, height * 16 / 9, height).length, candidates.length);

  assert.deepEqual(systemMapSourceNote(tree.nodes.get(1)!), { title: '', spoken: '' });
  assert.deepEqual(systemMapSourceNote(tree.nodes.get(3)!),
    { title: ' \u00b7 known only from Spansh', spoken: '. Known only from Spansh' });
  // The spoken note ends without a full stop: an incomplete-data sentence may follow it.
  const scene = readFileSync(new URL('../src/rendering/OrreryScene.tsx', import.meta.url), 'utf8');
  assert.match(scene, /systemMapSourceNote\(node\)\.spoken \+\s*\(mapIncomplete \? '\. Incomplete journal data\.' : ''\)/);
  assert.match(scene, /if \(titled\) button\.title \+= systemMapSourceNote\(titled\)\.title/);
  // The orrery builds its own label text: it is marked before the layout estimate, the map's only once.
  assert.deepEqual([1, 3].map(id => systemMapMark(tree.nodes.get(id)!)), ['', '\u25c7 ']);
  assert.match(scene, /if \(!mapEntry\) label\.name = systemMapMark\(node\) \+ label\.name;\s*if \(mapEntry\?\.junction\)/);
  assert.match(scene, /: node\.kind === 'Barycentre' \? bodyDesignation\(tree, node\)\.short : node\.name;/);
  assert.doesNotMatch(scene, /communityOnly/);
});
