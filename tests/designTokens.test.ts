import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * The centralized design tokens. Checks WCAG 2.x contrast for
 * the text/surface pairs the interface actually uses, and that components
 * draw colours from tokens rather than the retired navy palette.
 */
const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const tokens = read('../src/ui/theme/tokens.css');
const css = read('../src/ui/style.css');

function token(name: string): string {
  const match = tokens.match(new RegExp('--' + name + ':\\s*(#[0-9a-fA-F]{6})\\s*;'));
  assert.ok(match, 'token --' + name);
  return match[1];
}
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

test('owner-approved palette anchors the tokens', () => {
  assert.equal(token('ob-bg'), '#101113');
  assert.equal(token('ob-panel'), '#191b1e');
  assert.equal(token('ob-raised'), '#25282b');
  assert.equal(token('ob-accent'), '#e6ad50');
  assert.equal(token('ob-accent-secondary'), '#b58b55');
  assert.equal(token('ob-border'), '#36383c');
  assert.equal(token('ob-text'), '#f0ebe0');
  assert.equal(token('ob-text-secondary'), '#b9b5ad');
  assert.equal(token('ob-success'), '#5bb99a');
  assert.equal(token('ob-error'), '#dc6e74', 'owner #D96A70 lifted slightly for AA on raised surfaces');
});

test('text and status colours meet WCAG AA (4.5:1) on every interface surface', () => {
  const surfaces = ['ob-bg', 'ob-panel', 'ob-panel-sunken', 'ob-overlay', 'ob-raised'];
  const texts = ['ob-text', 'ob-text-secondary', 'ob-text-muted', 'ob-accent', 'ob-success', 'ob-caution', 'ob-error',
    'ob-illustrative', 'ob-inherited', 'ob-derived', 'ob-rank-gold', 'ob-rank-silver', 'ob-rank-bronze', 'ob-rank-neutral'];
  for (const surface of surfaces) for (const text of texts) {
    const ratio = contrast(token(text), token(surface));
    assert.ok(ratio >= 4.5, `${text} on ${surface}: ${ratio.toFixed(2)}`);
  }
  assert.ok(contrast(token('ob-text-on-accent'), token('ob-accent')) >= 7, 'text on the amber accent');
  assert.ok(contrast(token('ob-focus'), token('ob-panel')) >= 3, 'focus ring (non-text 3:1)');
  assert.ok(contrast(token('ob-tooltip-text'), token('ob-tooltip-bg')) >= 7);
});

test('caution, accent and rank colours stay distinguishable and never colour-only', () => {
  const [ar, ag] = [parseInt(token('ob-accent').slice(1, 3), 16), parseInt(token('ob-accent').slice(3, 5), 16)];
  const [cr, cg] = [parseInt(token('ob-caution').slice(1, 3), 16), parseInt(token('ob-caution').slice(3, 5), 16)];
  assert.ok(Math.abs(cg - ag) >= 15 || Math.abs(cr - ar) >= 15, 'caution is shifted from the selection amber');
  // Ranks always print their number; warnings carry a glyph.
  assert.match(read('../src/domain/recordPages.ts'), /return '#' \+ rank \+ \(tied \? '=' : ''\)/);
  assert.match(css, /\.body-status-chip\.warning::before \{ content: '⚠ '; \}/);
});

test('components use tokens; the retired navy palette and decorative effects are gone', () => {
  assert.match(css, /^@import '\.\/theme\/tokens\.css';/m);
  for (const navy of ['#080d16', '#0d1421', '#121c2b', '#253347', '#111b29', '#e9b36c', '#79b9ec']) {
    assert.ok(!css.toLowerCase().includes(navy), 'retired colour ' + navy);
  }
  assert.doesNotMatch(css, /backdrop-filter|radial-gradient|linear-gradient\(/, 'no glass or gradient chrome');
  assert.doesNotMatch(css, /text-shadow/, 'no glow');
  assert.doesNotMatch(css, /letter-spacing: \.1\d?em|letter-spacing: 0\.1\d?em/, 'no wide uppercase tracking');
  assert.match(css, /prefers-reduced-motion: reduce/);
  const masthead = read('../src/ui/Masthead.tsx');
  assert.match(masthead, /<span className="wordmark-a">Orbito<\/span><span className="wordmark-b">grapher<\/span>/);
  assert.match(masthead, /The Living Atlas of Distant Worlds/);
  assert.doesNotMatch(read('../src/ui/App.tsx'), /brand-glyph|ORBITOGRAPHER<\/div>/, 'decorative orbit glyph and uppercase masthead removed');
});

test('Text tokens are 2 px above the 0.8.x sizes and follow one scale per Interface text size', async () => {
  const { INTERFACE_TEXT_SCALE } = await import('../src/domain/viewPreferences.ts');
  const { recordRowHeight } = await import('../src/domain/recordPages.ts');
  const sizes: Record<string, number> = { '2xs': 12, xs: 13, sm: 14, md: 15, lg: 17, xl: 20, '2xl': 23 };
  for (const [name, px] of Object.entries(sizes)) {
    assert.match(tokens, new RegExp(`--ob-text-${name}: calc\\(${px}px \\* var\\(--ob-text-scale\\)\\);`), name);
  }
  assert.match(tokens, /--ob-text-scale: 1;/);
  assert.match(tokens, new RegExp(`:root\\[data-text-size="large"\\] \\{ --ob-text-scale: ${INTERFACE_TEXT_SCALE.large}; --ob-record-row-height: ${recordRowHeight('large')}px; \\}`));
  assert.match(tokens, new RegExp(`:root\\[data-text-size="extra-large"\\] \\{ --ob-text-scale: ${INTERFACE_TEXT_SCALE['extra-large']}; --ob-record-row-height: ${recordRowHeight('extra-large')}px; \\}`));
  assert.match(tokens, new RegExp(`--ob-record-row-height: ${recordRowHeight('normal')}px;`), 'the virtualised Records list uses the same row height');
  // Small is exactly the 0.7.0–0.8.x set, with Normal's layout widths (no scale).
  const small = tokens.slice(tokens.indexOf(':root[data-text-size="small"] {'));
  const smallBlock = small.slice(0, small.indexOf('}'));
  const old: Record<string, string> = { 'text-2xs': '10px', 'text-xs': '11px', 'text-sm': '12px', 'text-md': '13px', 'text-lg': '15px', 'text-xl': '18px', 'text-2xl': '21px',
    'text-wordmark': '19px', 'control-sm': '24px', control: '30px', 'control-lg': '34px', 'masthead-height': '58px', 'transport-height': '56px',
    'record-row-height': `${recordRowHeight('small')}px`, 'tree-row-height': '38px' };
  for (const [name, value] of Object.entries(old)) assert.match(smallBlock, new RegExp(`--ob-${name}: ${value};`), 'small ' + name);
  assert.equal(recordRowHeight('small'), 46);
  assert.doesNotMatch(smallBlock, /--ob-text-scale/);
  assert.equal(INTERFACE_TEXT_SCALE.small, 1);
  // Text-holding heights grow with the text.
  for (const name of ['control-sm', 'control', 'control-lg', 'masthead-height', 'transport-height', 'tree-row-height']) {
    assert.match(tokens, new RegExp(`--ob-${name}: calc\\(\\d+px \\* var\\(--ob-text-scale\\)\\);`), name);
  }
  // rem (container-query widths) follows the scale.
  assert.match(css, /html \{ font-size: calc\(16px \* var\(--ob-text-scale\)\); \}/);
  assert.doesNotMatch(css, /@container [\w-]+ \((?:min|max)-width: \d+px\)/, 'container-query widths are in rem');
});

test('Interface text sizes come from tokens (or em), never fixed px', () => {
  const fixed = [...css.matchAll(/font-size: (\d+(?:\.\d+)?)px/g)].map(match => match[0]);
  // Only the orientation gizmo's axis letters, drawn inside a fixed-size SVG graphic, keep a px size.
  assert.deepEqual(fixed, ['font-size: 10px']);
  assert.match(css, /\.orientation-gizmo text \{ fill: currentColor; font-size: 10px;/);
  assert.doesNotMatch(read('../src/ui/Masthead.tsx') + read('../src/ui/SettingsPanel.tsx') + read('../src/ui/App.tsx'), /fontSize: \d/);
});
