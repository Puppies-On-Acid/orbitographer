import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { allowsNativeContextMenu, installContextMenuPolicy, shouldSuppressContextMenu, type ContextTarget } from '../src/ui/contextMenu.ts';

const css = readFileSync(new URL('../src/ui/style.css', import.meta.url), 'utf8');
const app = readFileSync(new URL('../src/ui/App.tsx', import.meta.url), 'utf8');
const main = readFileSync(new URL('../src/main.tsx', import.meta.url), 'utf8');

// M5 Package B (ORR-071) superseded the Package A wrapping legend row: the
// whole viewport status strip is removed, so it can no longer overlap the
// camera guidance, the time dock or the top controls at any size. Its
// disclosures moved into View Settings (asserted here and in m5PackageBUi).
const settings = readFileSync(new URL('../src/ui/SettingsPanel.tsx', import.meta.url), 'utf8');

test('no persistent viewport status strip; camera guidance lives in View Settings', () => {
  for (const gone of ['map-overlays', 'map-legend', 'map-info', 'legend-nebula-dev', 'NEBULAE (DEV)', 'warning-line']) {
    assert.ok(!app.includes(gone), 'App must not render ' + gone);
    assert.ok(!css.includes('.' + gone + ' {'), 'no CSS rule for ' + gone);
  }
  assert.match(settings, /data-camera-help/);
  assert.match(settings, /Drag to orbit \{'\\u00b7'\} Right-drag to pan and release tracking \{'\\u00b7'\} Scroll to zoom/);
});

test('orientation honesty disclosure is shown in View Settings', () => {
  assert.match(app, /orientation=\{orientation\}/);
  assert.match(settings, /data-orientation-legend=\{props\.orientation\.kind\}/);
  assert.match(settings, /\{props\.orientation\.disclosure\}/);
  assert.match(settings, /'J2000 ecliptic plane'/);
  assert.match(settings, /'Illustrative plane tilt'/);
  assert.match(settings, /Display only; orbital calculations are unaffected\./);
  // Orbit lines and labels stay in View, camera rotation moved to Camera; orientation sits in View information, the camera help in Camera.
  assert.match(settings, /<Switch setting="orbits"[\s\S]*?<Switch setting="labels"[\s\S]*?<section className="view-info" aria-label="View information">[\s\S]*?data-view-setting="orientation"/);
  assert.match(settings, /<Segmented setting="camera-rotation"[\s\S]*?<section className="view-info" aria-label="Camera help">[\s\S]*?data-camera-help/);
  assert.ok(settings.indexOf('const viewCategory') < settings.indexOf('const cameraCategory'), 'View before Camera');
  assert.match(css, /\.orientation-gizmo \{[^}]*pointer-events: none/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\s*\.orientation-gizmo \{ transition: none;/);
});

const el = (tagName: string, extra: Partial<ContextTarget> = {}): ContextTarget => ({ tagName, closest: () => null, ...extra });

test('generic context menu is suppressed on non-editable surfaces only', () => {
  // Suppressed: canvas, panels, buttons, labels, selects, sliders.
  for (const target of [el('CANVAS'), el('DIV'), el('BUTTON'), el('SPAN'), el('SELECT'), el('INPUT', { type: 'range' }),
    el('INPUT', { type: 'checkbox' }), el('INPUT', { type: 'radio' }), null]) {
    assert.equal(shouldSuppressContextMenu(target, false), true, JSON.stringify(target));
  }
  // Kept (native cut/copy/paste): text inputs, search, date/time, textarea, contenteditable.
  for (const target of [el('INPUT'), el('INPUT', { type: 'search' }), el('INPUT', { type: 'text' }), el('INPUT', { type: 'datetime-local' }),
    el('INPUT', { type: 'number' }), el('TEXTAREA'), el('DIV', { isContentEditable: true }), el('INPUT', { type: 'text', readOnly: true })]) {
    assert.equal(allowsNativeContextMenu(target), true, JSON.stringify(target));
    assert.equal(shouldSuppressContextMenu(target, false), false);
  }
  // Disabled fields offer nothing to edit.
  assert.equal(allowsNativeContextMenu(el('INPUT', { disabled: true })), false);
  // Explicit opt-in on any ancestor.
  assert.equal(allowsNativeContextMenu(el('DIV', { closest: (s: string) => s === '[data-native-context-menu]' ? {} : null })), true);
  // An app-specific handler that already prevented the default is left alone.
  assert.equal(shouldSuppressContextMenu(el('DIV'), true), false);
});

test('the policy only listens to contextmenu (pointer, wheel and keyboard untouched) and is installed at startup', () => {
  const added: string[] = [], removed: string[] = [];
  const fake = { addEventListener: (type: string) => added.push(type), removeEventListener: (type: string) => removed.push(type) } as unknown as Window;
  const dispose = installContextMenuPolicy(fake);
  assert.deepEqual(added, ['contextmenu']);
  dispose();
  assert.deepEqual(removed, ['contextmenu']);
  // Behaviour on a dispatched event.
  let listener: ((e: MouseEvent) => void) | null = null;
  installContextMenuPolicy({ addEventListener: (_t: string, l: (e: MouseEvent) => void) => { listener = l; }, removeEventListener() {} } as unknown as Window);
  const fire = (target: ContextTarget, defaultPrevented = false) => {
    let prevented = false;
    listener!({ target, defaultPrevented, preventDefault: () => { prevented = true; } } as unknown as MouseEvent);
    return prevented;
  };
  assert.equal(fire(el('CANVAS')), true);
  assert.equal(fire(el('INPUT', { type: 'search' })), false);
  assert.match(main, /installContextMenuPolicy\(\);/);
});
