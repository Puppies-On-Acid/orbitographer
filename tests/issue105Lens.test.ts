// The Option C body cube is flagged
// `isXRRenderTarget` so three r181 draws it with the SCREEN's programs (tone mapping + the target's
// colour space) instead of compiling linear/no-tone-mapping variants (see LENS_CUBE_SCREEN_PROGRAMS in
// src/rendering/blackHoleLens.ts). This test pins the three.js source lines that behaviour relies on;
// if a three upgrade changes them, it fails and the lens capture must be revisited.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const THREE_DIR = new URL('../node_modules/three/', import.meta.url);

test('three r181 render-target rules the XR-flagged lens cube relies on are unchanged', async () => {
  const pkg = JSON.parse(readFileSync(new URL('package.json', THREE_DIR), 'utf8')) as { version: string };
  assert.match(pkg.version, /^0\.181\./, 'pinned to three r181 (revisit LENS_CUBE_SCREEN_PROGRAMS on upgrade)');
  const source = readFileSync(new URL('build/three.module.js', THREE_DIR), 'utf8');
  // Program parameters: tone mapping applies to the screen OR an XR-flagged target.
  assert.match(source, /if \( currentRenderTarget === null \|\| currentRenderTarget\.isXRRenderTarget === true \) \{/);
  // Program parameters: output colour space = the XR target's texture colour space (else linear).
  assert.match(source, /outputColorSpace: \( currentRenderTarget === null \) \? renderer\.outputColorSpace : \( currentRenderTarget\.isXRRenderTarget === true \? currentRenderTarget\.texture\.colorSpace : LinearSRGBColorSpace \)/);
  // Uniform refresh uses the same rule (no per-frame mismatch with the program).
  assert.match(source, /const colorSpace = \( _currentRenderTarget === null \) \? _this\.outputColorSpace : \( _currentRenderTarget\.isXRRenderTarget === true \? _currentRenderTarget\.texture\.colorSpace : LinearSRGBColorSpace \);/);
  const lens = readFileSync(new URL('../src/rendering/blackHoleLens.ts', import.meta.url), 'utf8');
  assert.match(lens, /isXRRenderTarget = true/);
  assert.match(lens, /LENS_CUBE_SCREEN_PROGRAMS/);
});
