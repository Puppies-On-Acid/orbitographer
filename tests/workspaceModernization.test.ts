import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  COLLAPSED_RAIL, DEFAULT_WORKSPACE_LAYOUT, MIN_VIEWPORT, PANEL_LIMITS, decodeWorkspaceLayout, effectiveLayout,
  encodeWorkspaceLayout, isFocusMode, keyboardResize, maxPanelWidthFor, resetWorkspaceLayout, resizePanel,
  setPanelOpen, toggleFocusMode
} from '../src/domain/workspaceLayout.ts';
import {
  EMPTY_HISTORY, HISTORY_LIMIT, canGoBack, canGoForward, describeEntry, followJournal, pushEntry, removeEntry,
  replaceCurrent, stepHistory, type HistoryEntry
} from '../src/domain/navigationHistory.ts';
import { ExpansionMemory, bodyTreeRows, listedHierarchy, revealPath, treeKeyTarget } from '../src/domain/bodyTree.ts';
import { listedBodies } from '../src/domain/bodyList.ts';
import { buildHierarchy } from '../src/domain/hierarchy.ts';
import { placeTooltip } from '../src/ui/tooltips.ts';

/**
 * Workspace layout persistence,
 * Back/Forward history, the collapsible orbital hierarchy and tooltip
 * placement. Pure-model tests plus source contracts for the React wiring.
 */
const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

// ------------------------------------------------------------ workspace layout
test('layout decoding validates every field and falls back to defaults', () => {
  assert.deepEqual(decodeWorkspaceLayout(null), DEFAULT_WORKSPACE_LAYOUT);
  assert.deepEqual(decodeWorkspaceLayout('not json'), DEFAULT_WORKSPACE_LAYOUT);
  assert.deepEqual(decodeWorkspaceLayout(JSON.stringify({ version: 99, left: { width: 400, open: false } })), DEFAULT_WORKSPACE_LAYOUT, 'unknown version');
  const odd = decodeWorkspaceLayout(JSON.stringify({ version: 1, left: { width: 99999, open: 'yes' }, right: { width: -5, open: false }, focusRestore: { left: 1 } }));
  assert.equal(odd.left.width, PANEL_LIMITS.left.max, 'clamped to the absolute maximum');
  assert.equal(odd.left.open, true, 'invalid boolean falls back');
  assert.equal(odd.right.width, PANEL_LIMITS.right.min);
  assert.equal(odd.right.open, false);
  assert.equal(odd.focusRestore, null);
  const round = decodeWorkspaceLayout(encodeWorkspaceLayout(resizePanel(setPanelOpen(DEFAULT_WORKSPACE_LAYOUT, 'left', false), 'right', 700)));
  assert.equal(round.left.open, false);
  assert.equal(round.right.width, 700);
});

test('smaller windows clamp the EFFECTIVE widths without losing the saved preference', () => {
  const wide = resizePanel(resizePanel(DEFAULT_WORKSPACE_LAYOUT, 'left', 500), 'right', 900);
  const big = effectiveLayout(wide, 2560);
  assert.deepEqual([big.left, big.right], [500, 900]);
  const small = effectiveLayout(wide, 1280);
  assert.ok(small.left + small.right + MIN_VIEWPORT <= 1280, 'central viewport preserved');
  assert.ok(small.right >= PANEL_LIMITS.right.min && small.left >= PANEL_LIMITS.left.min);
  assert.equal(wide.right.width, 900, 'preference kept for a larger monitor');
  // At the 880 px application minimum both panels stop at their minimums and
  // the viewport keeps 372 px (the previous fixed layout gave 374 px).
  const minimum = effectiveLayout(wide, 880);
  assert.deepEqual([minimum.left, minimum.right], [PANEL_LIMITS.left.min, PANEL_LIMITS.right.min]);
  assert.equal(880 - minimum.left - minimum.right, 372);
  const floor = effectiveLayout(wide, 928);
  assert.equal(928 - floor.left - floor.right, MIN_VIEWPORT, 'the 420 px floor holds from 928 px');
  // A collapsed panel leaves only its rail; the other panel may grow.
  const focus = effectiveLayout(setPanelOpen(wide, 'left', false), 1280);
  assert.equal(focus.left, 0);
  assert.ok(focus.right > small.right);
  assert.ok(maxPanelWidthFor(setPanelOpen(wide, 'left', false), 'right', 1280) <= 1280 - COLLAPSED_RAIL - MIN_VIEWPORT);
});

test('collapse, focus mode, reset and keyboard resize are independent and reversible', () => {
  const custom = resizePanel(resizePanel(DEFAULT_WORKSPACE_LAYOUT, 'left', 330), 'right', 520);
  const leftHidden = setPanelOpen(custom, 'left', false);
  assert.equal(leftHidden.right.open, true, 'the other panel is untouched');
  assert.equal(setPanelOpen(leftHidden, 'left', true).left.width, 330, 'restores the previous width');
  const focus = toggleFocusMode(leftHidden);
  assert.ok(isFocusMode(focus));
  assert.deepEqual([focus.left.open, focus.right.open], [false, false]);
  const restored = toggleFocusMode(focus);
  assert.deepEqual([restored.left.open, restored.right.open], [false, true], 'exact previous visibility');
  assert.deepEqual([restored.left.width, restored.right.width], [330, 520], 'focus mode never changes widths');
  assert.deepEqual(resetWorkspaceLayout(), DEFAULT_WORKSPACE_LAYOUT);
  assert.equal(keyboardResize(custom, 'left', 'ArrowRight', false, 1920)?.left.width, 346);
  assert.equal(keyboardResize(custom, 'right', 'ArrowLeft', true, 1920)?.right.width, 584, 'right panel grows leftwards');
  assert.equal(keyboardResize(custom, 'left', 'Home', false, 1920)?.left.width, PANEL_LIMITS.left.min);
  assert.equal(keyboardResize(custom, 'left', 'Enter', false, 1920), null);
});

test('layout storage is debounced, flushed on close and separate from the catalog', () => {
  const storage = read('../src/ui/workspaceLayoutStorage.ts');
  assert.match(storage, /WRITE_DELAY_MS = 400/);
  assert.match(storage, /addEventListener\('pagehide', flush\)/);
  assert.match(storage, /localStorage\?\.setItem\(WORKSPACE_LAYOUT_KEY, text\)/);
  const resizer = read('../src/ui/PanelResizer.tsx');
  assert.match(resizer, /role="separator"/);
  assert.match(resizer, /setPointerCapture/);
  assert.match(resizer, /requestAnimationFrame/, 'pointer moves coalesce to one update per frame');
  const app = read('../src/ui/App.tsx');
  assert.match(app, /style\.setProperty\(side === 'left' \? '--explorer-width' : '--inspector-width'/, 'live drag without React renders');
  assert.match(app, /suspended=\{!effective\.rightOpen \|\| settingsOpen\}/, 'collapsed inspector (or one hidden behind Settings) pauses its preview');
  assert.match(app, /inert=\{!effective\.leftOpen\}/);
  assert.match(app, /inert=\{!effective\.rightOpen \|\| settingsOpen\}/);
  const css = read('../src/ui/style.css');
  assert.match(css, /\.panel\.is-collapsed \.panel-content \{[^}]*content-visibility: hidden/);
  assert.match(css, /\.inspector\.settings-open > \.panel-content\.inspector-content \{[^}]*content-visibility: hidden/, 'the hidden inspector keeps its state');
  assert.match(css, /\.inspector \.panel-content \{ container: inspector \/ inline-size; \}/);
  assert.match(css, /@container inspector \(min-width: 50em\) \{ \.inspector-columns \{ column-count: 2; \} \}/);
  assert.match(css, /@container inspector \(min-width: 78\.5em\) \{ \.inspector-columns \{ column-count: 3; \} \}/);
  assert.match(css, /@container inspector \(min-width: 104\.5em\) \{ \.inspector-columns \{ column-count: 4; \} \}/);
  // The orrery is never rebuilt by panel changes: it only resizes its canvas.
  assert.match(read('../src/rendering/OrreryScene.tsx'), /const observer = new ResizeObserver\(resize\)/);
});

// ---------------------------------------------------------- navigation history
const place = (address: string, bodyId: number | null, extra: Partial<HistoryEntry> = {}): HistoryEntry =>
  ({ address, systemName: 'System ' + address, bodyId, bodyName: bodyId === null ? null : 'Body ' + bodyId, camera: 'inspect', source: 'user', ...extra });

test('Back/Forward across systems and bodies with forward-history branching', () => {
  let h = pushEntry(EMPTY_HISTORY, place('18446744073709551615', 1));
  h = pushEntry(h, place('18446744073709551615', 4, { camera: 'focus' }));
  h = pushEntry(h, place('9007199254740993', 2));
  assert.equal(h.entries.length, 3);
  assert.ok(canGoBack(h) && !canGoForward(h));
  const back = stepHistory(h, -1)!;
  assert.equal(back.entry.bodyId, 4);
  assert.equal(back.entry.address, '18446744073709551615', 'exact decimal address string');
  assert.equal(back.entry.camera, 'focus');
  assert.ok(canGoForward(back.history));
  // A new deliberate navigation discards the forward branch.
  const branched = pushEntry(back.history, place('42', 7));
  assert.equal(branched.entries.length, 3);
  assert.equal(branched.entries[2].address, '42');
  assert.ok(!canGoForward(branched));
  assert.equal(stepHistory(EMPTY_HISTORY, -1), null);
});

test('repeated selection and journal following never flood the history', () => {
  let h = pushEntry(EMPTY_HISTORY, place('1', 3));
  h = pushEntry(h, place('1', 3, { camera: 'focus' }));
  assert.equal(h.entries.length, 1, 'same place updates in place');
  assert.equal(h.entries[0].camera, 'focus');
  for (let jump = 0; jump < 50; jump++) h = followJournal(h, { address: String(100 + jump), systemName: 'J', bodyId: null, bodyName: null, camera: 'inspect' });
  assert.equal(h.entries.length, 2, 'one moving journal entry');
  assert.equal(h.entries[1].address, '149');
  assert.equal(h.entries[1].source, 'journal');
  // Go to Current System: a deliberate journal entry; later follows move it.
  h = pushEntry(h, place('200', null, { source: 'journal' }));
  h = followJournal(h, { address: '201', systemName: 'J', bodyId: null, bodyName: null, camera: 'inspect' });
  assert.equal(h.entries.at(-1)?.address, '201');
  assert.equal(h.entries.length, 3);
  // Bounded.
  let big = EMPTY_HISTORY;
  for (let i = 0; i < HISTORY_LIMIT + 25; i++) big = pushEntry(big, place(String(i), i));
  assert.equal(big.entries.length, HISTORY_LIMIT);
  assert.equal(big.entries[0].address, '25');
  assert.equal(big.index, HISTORY_LIMIT - 1);
});

test('unavailable entries are removed and vanished bodies are replaced in place', () => {
  let h = pushEntry(pushEntry(pushEntry(EMPTY_HISTORY, place('1', 1)), place('2', 2)), place('3', 3));
  h = stepHistory(h, -1)!.history; // Back from '3' to '2', which then fails to open
  const removed = removeEntry(h, 1, 2);
  assert.deepEqual(removed.entries.map(e => e.address), ['1', '3']);
  assert.equal(removed.entries[removed.index].address, '3', 'returns to the entry still on screen');
  const forwardFail = removeEntry({ entries: h.entries, index: 1 }, 1, 0);
  assert.equal(forwardFail.entries[forwardFail.index].address, '1');
  const replaced = replaceCurrent(h, { ...h.entries[1], bodyId: 9, bodyName: 'Body 9' });
  assert.equal(replaced.entries.length, 3);
  assert.equal(replaced.entries[1].bodyId, 9);
  assert.equal(describeEntry(place('5', null, { camera: 'overview' })), 'System 5 (system overview)');
  assert.equal(describeEntry(place('5', 2)), 'Body 2 in System 5');
});

test('App wires history explicitly: no history on refresh, clock kept on Back/Forward', () => {
  const app = read('../src/ui/App.tsx');
  assert.match(app, /const loaded = await switchSystem\(entry\.address, false, true\)/, 'history passes preserveClock');
  assert.match(app, /if \(!preserveClock\) resetForNewSystem\(\);/);
  // The orrery restarts its timeline on a system change; history re-applies the clock after it.
  assert.match(app, /else clockRestoreRef\.current = simTimeRef\.current;/);
  assert.match(app, /setSeekRequest\(previous => \(\{ utcMs, revision: \(previous\?\.revision \?\? 0\) \+ 1 \}\)\);\s*setSimTime\(utcMs\);\s*\}, \[tree\.address\]\);/);
  assert.match(app, /setHistory\(h => followJournal\(h, \{/, 'automatic following replaces the journal tip');
  assert.match(app, /setHistory\(h => h\.entries\[targetIndex\] === entry \? removeEntry\(h, targetIndex, fromIndex\) : h\)/);
  assert.match(app, /if \(!event\.altKey \|\| event\.ctrlKey \|\| event\.metaKey \|\| event\.shiftKey \|\| isEditableTarget\(event\.target\)\) return;/);
  const masthead = read('../src/ui/Masthead.tsx');
  assert.match(masthead, /disabled=\{!history\.canBack\}/);
  assert.match(masthead, /disabled=\{!history\.canForward\}/);
  assert.match(masthead, /data-shortcut="Alt\+←"/);
});

// --------------------------------------------------------------- body hierarchy
const scan = (parents: Record<string, number>[], extra: Record<string, unknown> = {}) => ({ event: 'Scan', Parents: parents, ...extra });
const tree = buildHierarchy({
  name: 'Tree', address: '18446744073709551615', bodies: [
    { id: 0, name: 'Tree A', kind: 'Star', scan: { event: 'Scan', StarType: 'G' } },
    { id: 2, name: 'Tree 1', kind: 'Planet', scan: scan([{ Star: 0 }], { PlanetClass: 'Sudarsky class I gas giant' }) },
    { id: 3, name: 'Tree 1 a', kind: 'Planet', scan: scan([{ Planet: 2 }, { Star: 0 }], { PlanetClass: 'Icy body' }) },
    { id: 4, name: 'Tree 1 a i', kind: 'Planet', scan: scan([{ Planet: 3 }, { Planet: 2 }, { Star: 0 }], { PlanetClass: 'Rocky body' }) },
    // Moon of an UNSCANNED planet 9 (inferred), through a barycentre 8.
    { id: 5, name: 'Tree 3 a', kind: 'Planet', scan: scan([{ Planet: 9 }, { Null: 8 }, { Star: 0 }], { PlanetClass: 'Icy body' }) },
    // Unresolved: no parents at all.
    { id: 6, name: 'Tree 7', kind: 'Planet', scan: { event: 'Scan', PlanetClass: 'Rocky body' } }
  ]
});

test('the hierarchy follows recorded Parents only and lists exactly the former flat-list bodies', () => {
  const hierarchy = listedHierarchy(tree);
  const rows = bodyTreeRows(tree, 'all', new Set(), hierarchy);
  assert.deepEqual(rows.map(r => r.node.id).sort(), listedBodies(tree, 'all').map(n => n.id).sort());
  assert.deepEqual(rows.map(r => [r.node.id, r.depth]), [[0, 0], [2, 1], [3, 2], [4, 3], [5, 1], [6, 0]]);
  const moon = rows.find(r => r.node.id === 5)!;
  assert.equal(moon.via?.id, 9, 'nesting through an unscanned body is disclosed, not hidden');
  assert.equal(rows.find(r => r.node.id === 3)!.via, null);
  assert.equal(rows.find(r => r.node.id === 6)!.parentRowId, null, 'unresolved bodies stay roots; nothing invented');
});

test('collapsing, filtering and revealing keep matches discoverable', () => {
  const hierarchy = listedHierarchy(tree);
  const collapsed = new Set([2]);
  assert.deepEqual(bodyTreeRows(tree, 'all', collapsed, hierarchy).map(r => r.node.id), [0, 2, 5, 6]);
  // Moons filter: every moon plus its ancestors as context, branches forced open.
  const moons = bodyTreeRows(tree, 'moons', collapsed, hierarchy);
  assert.deepEqual(moons.map(r => [r.node.id, r.context]), [[0, true], [2, true], [3, false], [4, false], [5, false]]);
  assert.ok(moons.every(r => r.expanded));
  // Selecting a hidden body expands exactly its collapsed ancestors.
  assert.deepEqual([...revealPath(hierarchy, new Set([2, 3]), 4)!], []);
  assert.equal(revealPath(hierarchy, new Set([6]), 4), null);
  const rows = bodyTreeRows(tree, 'all', new Set(), hierarchy);
  assert.equal(treeKeyTarget(rows, 0, 'ArrowDown'), 1);
  assert.equal(treeKeyTarget(rows, 0, 'End'), rows.length - 1);
  assert.equal(treeKeyTarget(rows, 2, 'Home'), 0);
  assert.equal(treeKeyTarget(rows, 2, 'x'), null);
});

test('expansion memory is bounded per exact system address', () => {
  const memory = new ExpansionMemory(3);
  for (let i = 0; i < 10; i++) memory.set('9007199254740993' + i, new Set([i]));
  assert.equal(memory.size, 3);
  assert.equal(memory.get('90071992547409930').size, 0, 'oldest evicted');
  assert.deepEqual([...memory.get('90071992547409939')], [9]);
  memory.set('90071992547409939', new Set());
  assert.equal(memory.size, 2, 'fully expanded systems are not stored');
});

// --------------------------------------------------------------------- tooltips
test('tooltips stay inside the window and flip above when needed', () => {
  const viewport = { width: 1000, height: 600 };
  const below = placeTooltip({ left: 10, top: 10, width: 30, height: 20 }, { width: 200, height: 40 }, viewport);
  assert.deepEqual([below.left, below.above], [6, false]);
  assert.equal(below.top, 38);
  const flip = placeTooltip({ left: 900, top: 560, width: 80, height: 30 }, { width: 200, height: 40 }, viewport);
  assert.equal(flip.above, true);
  assert.ok(flip.left + 200 <= 1000 - 6);
  assert.equal(flip.top, 560 - 8 - 40);
  const main = read('../src/main.tsx');
  assert.match(main, /installTooltips\(\);/);
  const tips = read('../src/ui/tooltips.ts');
  assert.match(tips, /matches\(':focus-visible'\)/, 'keyboard focus shows tooltips');
  assert.match(tips, /event\.key === 'Escape'/);
});
