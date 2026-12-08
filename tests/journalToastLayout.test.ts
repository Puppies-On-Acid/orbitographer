import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../src/ui/style.css', import.meta.url), 'utf8');
const app = readFileSync(new URL('../src/ui/App.tsx', import.meta.url), 'utf8');
const masthead = readFileSync(new URL('../src/ui/Masthead.tsx', import.meta.url), 'utf8');

const rule = (selector: string): string => {
  const prefix = selector + ' {';
  const start = css.indexOf(prefix);
  assert.notEqual(start, -1, 'missing ' + selector + ' CSS rule');
  const end = css.indexOf('}', start);
  assert.notEqual(end, -1);
  return css.slice(start, end);
};

test('journal notifications remain out of the canvas flex layout', () => {
  // Issue #162: the toast stays in the masthead's status area (Masthead.tsx).
  assert.match(masthead, /<div className="head-actions">[\s\S]*?journal-toast/);
  assert.match(app, /<main className="visualizer">/);
  assert.doesNotMatch(app, /status-strip|has-status/);
  assert.match(rule('.head-actions'), /position:\s*relative/);
  assert.match(rule('.journal-toast'), /position:\s*absolute/);
  assert.doesNotMatch(css, /--notice-height|\.visualizer\.has-status|\.status-strip/);
});

test('journal toast wraps its full message and has a bounded scroll fallback', () => {
  const toast = rule('.journal-toast');
  const message = rule('.journal-toast-message');
  assert.match(toast, /width:\s*max-content/);
  assert.match(toast, /max-width:\s*min\(/);
  assert.match(toast, /max-height:\s*min\(/);
  assert.match(toast, /overflow-y:\s*auto/);
  assert.match(message, /white-space:\s*normal/);
  assert.match(message, /overflow-wrap:\s*anywhere/);
  assert.doesNotMatch(message, /text-overflow:\s*ellipsis/);
  assert.match(masthead, /title=\{error \?\? notice \?\? undefined\}/);
  assert.match(masthead, /className="journal-toast-retry"/);
  assert.match(masthead, /className="journal-toast-dismiss"/);
});
