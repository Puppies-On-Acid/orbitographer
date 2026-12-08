import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildHierarchy } from '../src/domain/hierarchy.ts';
import { BODY_LIST_FILTERS, bodyCategory, listedBodies, systemBodyCounts } from '../src/domain/bodyList.ts';
import {
  INITIAL_CAMERA_REQUEST, followAfterInspect, inspectCancelsFlight, isFocusShortcut,
  isPreviewFocusClick, nextCameraRequest, sceneSelectionIntent, SceneCommandQueue
} from '../src/domain/bodySelection.ts';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

// Star 0; planet 1 with moon 3; binary-planet barycentre 10 (planets 4, 5) around
// the star; moon 6 orbiting the 4/5 pair's barycentre is still a planet's moon
// only if its nearest non-barycentre ancestor is a planet; belt cluster 7.
const tree = buildHierarchy({
  address: '18446744073709551610', name: 'Count',
  bodies: [
    { id: 0, name: 'Count A', kind: 'Star', scan: { StarType: 'K', Radius: 5e8 } },
    { id: 2, name: 'Count B', kind: 'Star', scan: { StarType: 'M', Parents: [{ Star: 0 }] } },
    { id: 1, name: 'Count 1', kind: 'Planet', scan: { PlanetClass: 'Icy body', Parents: [{ Star: 0 }] } },
    { id: 3, name: 'Count 1 a', kind: 'Planet', scan: { PlanetClass: 'Rocky body', Parents: [{ Planet: 1 }, { Star: 0 }] } },
    { id: 10, name: 'Count 4-5 barycentre', kind: 'Barycentre', scan: { Parents: [{ Star: 0 }] } },
    { id: 4, name: 'Count 4', kind: 'Planet', scan: { PlanetClass: 'Water world', Parents: [{ Null: 10 }, { Star: 0 }] } },
    { id: 5, name: 'Count 5', kind: 'Planet', scan: { PlanetClass: 'Earthlike body', Parents: [{ Null: 10 }, { Star: 0 }] } },
    { id: 8, name: 'Count 1 a-b barycentre', kind: 'Barycentre', scan: { Parents: [{ Planet: 1 }, { Star: 0 }] } },
    { id: 6, name: 'Count 1 b', kind: 'Planet', scan: { PlanetClass: 'Icy body', Parents: [{ Null: 8 }, { Planet: 1 }, { Star: 0 }] } },
    { id: 7, name: 'Count A A Belt Cluster 1', kind: 'Unknown', scan: { Parents: [{ Ring: 9 }, { Star: 0 }] } }
  ]
});

test('summary counts separate stars, planets and moons; belts and barycentres are neither', () => {
  assert.deepEqual(systemBodyCounts(tree), { stars: 2, planets: 3, moons: 2 });
  assert.equal(bodyCategory(tree.nodes.get(5)!, tree.nodes), 'planet', 'binary planet around a barycentre');
  assert.equal(bodyCategory(tree.nodes.get(6)!, tree.nodes), 'moon', 'moon via a planet-moon barycentre');
  assert.equal(bodyCategory(tree.nodes.get(7)!, tree.nodes), 'other');
  assert.equal(bodyCategory(tree.nodes.get(10)!, tree.nodes), 'other');
});

test('body list filters are exactly All | Stars | Planets | Moons', () => {
  assert.deepEqual(BODY_LIST_FILTERS.map(filter => filter.label), ['All', 'Stars', 'Planets', 'Moons']);
  const ids = (filter: Parameters<typeof listedBodies>[1]) => listedBodies(tree, filter).map(node => node.id).sort((a, b) => a - b);
  assert.deepEqual(ids('stars'), [0, 2]);
  assert.deepEqual(ids('planets'), [1, 4, 5]);
  assert.deepEqual(ids('moons'), [3, 6]);
  const all = ids('all');
  assert.ok(all.includes(7), 'belt clusters stay reachable under All');
  for (const id of [0, 1, 2, 3, 4, 5, 6]) assert.ok(all.includes(id));
  assert.ok(listedBodies(tree, 'all').every(node => !node.inferred), 'inferred placeholders are not listed');
});

test('inspect never moves the camera; it only releases a follow of a different body', () => {
  assert.equal(followAfterInspect(4, 4), 4, 'inspecting the followed body keeps the follow');
  assert.equal(followAfterInspect(4, 5), null, 'inspecting another body releases the follow in place');
  assert.equal(followAfterInspect(null, 5), null, 'inspect never starts a follow');
  assert.equal(inspectCancelsFlight(4, 5), true);
  assert.equal(inspectCancelsFlight(5, 5), false);
  assert.equal(inspectCancelsFlight(null, 5), false, 'system overview flights are left alone');
  const focus = nextCameraRequest(INITIAL_CAMERA_REQUEST, 'focus');
  const inspect = nextCameraRequest(focus, 'inspect');
  assert.deepEqual([focus.intent, inspect.intent], ['focus', 'inspect']);
  assert.ok(inspect.revision > focus.revision, 'a repeated request on the same body is still delivered');
});

test('preview click focuses; a drag over the preview does not; keyboard activation always does', () => {
  assert.equal(isPreviewFocusClick({ x: 10, y: 10 }, { x: 13, y: 14 }, false), true);
  assert.equal(isPreviewFocusClick({ x: 10, y: 10 }, { x: 40, y: 12 }, false), false);
  assert.equal(isPreviewFocusClick(null, { x: 0, y: 0 }, true), true);
  assert.equal(isFocusShortcut({ key: 'f', ctrlKey: false, altKey: false, metaKey: false }), true);
  assert.equal(isFocusShortcut({ key: 'F', ctrlKey: false, altKey: false, metaKey: false }), true);
  assert.equal(isFocusShortcut({ key: 'f', ctrlKey: true, altKey: false, metaKey: false }), false, 'Ctrl+F stays find');
  assert.equal(isFocusShortcut({ key: 'Enter', ctrlKey: false, altKey: false, metaKey: false }), false);
});

test('sidebar single click inspects; double-click, F and Focus fly to and follow', () => {
  const app = read('../src/ui/App.tsx');
  // Issue #162: rows live in the collapsible hierarchy; App wires inspect/focus.
  const tree = read('../src/ui/BodyHierarchy.tsx');
  assert.match(app, /onInspect=\{inspectBody\} onFocus=\{selectBody\}/);
  assert.match(tree, /onClick=\{\(\) => inspectBody\(onInspect, node\.id\)\}/);
  assert.match(tree, /onDoubleClick=\{\(\) => onFocus\(node\.id\)\}/);
  assert.match(tree, /isFocusShortcut\(event\)\) \{ event\.preventDefault\(\); onFocus\(node\.id\)/);
  assert.match(tree, /className="body-focus-button"[\s\S]{0,260}onClick=\{event => \{ event\.stopPropagation\(\); onFocus\(node\.id\); \}\}/);
  // Branch toggles never select a body or move the camera.
  const toggle = tree.slice(tree.indexOf('className="tree-toggle"'), tree.indexOf('tree-toggle-spacer'));
  assert.match(toggle, /event\.stopPropagation\(\); onToggle\(row\)/);
  assert.doesNotMatch(toggle, /onInspect|onFocus/);
  // The inspector preview, scene picks and encounter jumps keep the focus path.
  assert.match(app, /onFocusBody=\{\(\) => selectBody\(selected\.id\)\}/);
  assert.match(app, /onSelect=\{selectBody\}/);
  assert.match(app, /focusToken=\{cameraRequest\.revision\} cameraIntent=\{cameraRequest\.intent\}/);
  const scene = read('../src/rendering/OrreryScene.tsx');
  const inspect = scene.slice(scene.indexOf('const inspect = (id: number | null) => {'));
  const body = inspect.slice(0, inspect.indexOf('    };'));
  assert.match(body, /select\(id, false\)/);
  assert.doesNotMatch(body, /camera\.position|controls\.target|cameraFlight = \{/, 'inspect never moves the camera');
  assert.match(scene, /sceneCommands\.current\.observe\(/);
  assert.match(read('../src/rendering/BodyPreview3D.tsx'), /isPreviewFocusClick\(press, /);
});

test('explicit focus reaches the destination scene once; ordinary system changes retain overview', () => {
  const old = { address: '18446744073709551610', id: 1, revision: 4 };
  const destination = { address: '18446744073709551611', id: 1, revision: 5 };
  assert.equal(sceneSelectionIntent(old, destination, 'focus'), 'focus', 'equal BodyIDs in different systems');
  assert.equal(sceneSelectionIntent(destination, destination, 'focus'), null, 'rebuild does not replay flight');
  assert.equal(sceneSelectionIntent(destination, { ...destination, revision: 6 }, 'focus'), 'focus', 'repeat explicit focus');
  assert.equal(sceneSelectionIntent(destination, { ...destination, revision: 6 }, 'inspect'), 'inspect', 'explicit inspect');
  assert.equal(sceneSelectionIntent(old, { ...destination, revision: 4 }, 'focus'), null, 'ordinary cross-system overview');
  assert.equal(sceneSelectionIntent(old, { ...old, id: 2 }, 'focus'), 'inspect', 'implicit same-system selection');
  const scene = read('../src/rendering/OrreryScene.tsx');
  const build = scene.indexOf('buildSceneInSlices(function*');
  const delivery = scene.indexOf(
    'sceneCommands.current.deliver(tree.address, sceneActions.current);'
  );
  const finalSize = scene.indexOf('setSizeMode(requestedSizeMode.current);');
  assert.ok(build >= 0 && finalSize > build && delivery > finalSize);
  assert.ok(scene.indexOf('rafId = requestAnimationFrame(frame);', delivery) > delivery);

});


test('deferred commands reach only the destination and are delivered once', () => {
  const initial = {
    address: '18446744073709551610',
    id: 1,
    revision: 0,
    intent: 'focus' as const,
    fitRevision: 0,
    resetRevision: 0,
    seek: null
  };

  const queue = new SceneCommandQueue(initial);
  const calls: unknown[] = [];

  const actions = {
    select: (id: number | null) => calls.push(['focus', id]),
    inspect: (id: number | null) => calls.push(['inspect', id]),
    observe: (id: number | null) => calls.push(['observe', id]),
    fitSystem: () => calls.push(['fit']),
    resetNow: () => calls.push(['reset']),
    seekTime: (utcMs: number) => calls.push(['seek', utcMs])
  };

  const destination = {
    ...initial,
    address: '18446744073709551611',
    revision: 1,
    resetRevision: 1,
    seek: { utcMs: 1796349600123, revision: 1 }
  };

  queue.observe(destination);
  queue.deliver(destination.address, null);
  queue.deliver(initial.address, actions);
  assert.deepEqual(calls, []);

  queue.deliver(destination.address, actions);
  assert.deepEqual(calls, [
    ['seek', 1796349600123],
    ['focus', 1]
  ]);

  queue.observe(destination);
  queue.deliver(destination.address, actions);
  assert.equal(calls.length, 2);

  queue.observe({ ...destination, revision: 2, intent: 'inspect' });
  queue.deliver(destination.address, actions);
  assert.deepEqual(calls.at(-1), ['inspect', 1]);
});

test('superseded scene commands never leak into another system', () => {
  const initial = {
    address: 'A',
    id: 1,
    revision: 0,
    intent: 'focus' as const,
    fitRevision: 0,
    resetRevision: 0,
    seek: null
  };

  const queue = new SceneCommandQueue(initial);
  const calls: unknown[] = [];

  const actions = {
    select: (id: number | null) => calls.push(['focus', id]),
    inspect: (id: number | null) => calls.push(['inspect', id]),
    observe: (id: number | null) => calls.push(['observe', id]),
    fitSystem: () => calls.push(['fit']),
    resetNow: () => calls.push(['reset']),
    seekTime: (utcMs: number) => calls.push(['seek', utcMs])
  };

  const pending = {
    ...initial,
    address: 'B',
    revision: 1,
    fitRevision: 1,
    seek: { utcMs: 1234, revision: 1 }
  };

  queue.observe(pending);

  const current = {
    ...pending,
    address: 'C',
    resetRevision: 1
  };

  queue.observe(current);
  queue.deliver('B', actions);
  queue.deliver('C', actions);

  assert.deepEqual(calls, [['reset']]);

  queue.observe({ ...current, fitRevision: 2 });
  queue.deliver('C', null);
  queue.deliver('C', actions);
  assert.deepEqual(calls.at(-1), ['fit']);
});

test('#178: an automatic scan selection is delivered as observe (camera, follow and flight untouched)', () => {
  const initial = { address: '9007199254740993', id: 3, revision: 0, intent: 'focus' as const,
    fitRevision: 0, resetRevision: 0, seek: null };
  const queue = new SceneCommandQueue(initial);
  const calls: [string, number | null][] = [];
  const actions = {
    select: (id: number | null) => calls.push(['focus', id]),
    inspect: (id: number | null) => calls.push(['inspect', id]),
    observe: (id: number | null) => calls.push(['observe', id]),
    fitSystem: () => calls.push(['fit', null]), resetNow: () => calls.push(['reset', null]),
    seekTime: () => calls.push(['seek', null])
  };
  queue.observe({ ...initial, id: 7, revision: 1, intent: 'scan' });
  queue.deliver(initial.address, actions);
  assert.deepEqual(calls, [['observe', 7]]);
  assert.equal(nextCameraRequest({ intent: 'focus', revision: 4 }, 'scan').intent, 'scan');
});
