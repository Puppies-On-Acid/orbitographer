import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { RING_BLEND_REFERENCE, RING_LUMA, ringDisplayAlpha, srgbEncode } from '../src/rendering/ringMaterial.ts';
import { overviewCameraDistance } from '../src/domain/layoutMotion.ts';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const decode = (y: number) => y <= 0.04045 ? y / 12.92 : Math.pow((y + 0.055) / 1.055, 1 / 0.41666);

// ---- ORR-087: ring blending in display-encoded space ----------------------

test('ORR-087: old alpha = 1 - T over-darkened what is seen through a ring', () => {
  // WebGL blend: out = src + (1 - alpha) * dst on ENCODED values.
  for (const T of [0.2, 0.5, 0.8]) {
    const background = srgbEncode(0.4);
    const oldLinear = decode((1 - (1 - T)) * background) / 0.4;
    assert.ok(oldLinear < T * 0.8, `T=${T}: effective linear transmittance ${oldLinear} << ${T}`);
  }
});

test('ORR-087: corrected blend is exact over black and the reference, close to linear T elsewhere', () => {
  for (const T of [0, 0.05, 0.3, 0.7, 1]) {
    for (const Y of [0, 0.002, 0.03, 0.2, 0.9]) {
      const alpha = ringDisplayAlpha(Y, T);
      const src = srgbEncode(Y);
      // Over black (space): the displayed ring is exactly its own radiance.
      assert.ok(Math.abs(src + (1 - alpha) * 0 - srgbEncode(Y)) < 1e-12);
      // Over the reference background: exactly enc(Y + T * B_ref) (unless clamped).
      if (alpha > 0 && alpha < 1) assert.ok(Math.abs(src + (1 - alpha) * srgbEncode(RING_BLEND_REFERENCE) - srgbEncode(Y + T * RING_BLEND_REFERENCE)) < 1e-9);
    }
    // A non-emitting ring transmits linear light by T over any background.
    for (const B of [0.01, 0.1, 0.4, 0.9]) {
      const out = (1 - ringDisplayAlpha(0, T)) * srgbEncode(B);
      const target = srgbEncode(T * B), old = T * srgbEncode(B);
      // Within ~7/255 display codes (sRGB is not a pure power law, so one
      // blend factor cannot be exact for every background); better than the
      // previous blend wherever the transmitted light is visible at all.
      assert.ok(Math.abs(out - target) <= 0.027, `T=${T} B=${B}: ${out} vs ${target}`);
      if (T * B >= 0.005) assert.ok(Math.abs(out - target) <= Math.abs(old - target) + 1e-12, `T=${T} B=${B} improves`);
    }
  }
  // A linear output transfer restores the classic alpha = 1 - T exactly.
  assert.equal(ringDisplayAlpha(0.3, 0.25, x => x), 0.75);
  assert.equal(RING_LUMA.reduce((s, x) => s + x, 0).toFixed(6), '1.000000');
});

test('ORR-087: over the whole grid the corrected blend errs far less than before (display codes)', () => {
  let oldSum = 0, newSum = 0, oldWorst = 0, newWorst = 0, n = 0;
  for (const T of [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9]) for (const Y of [0, 0.005, 0.01, 0.02, 0.04, 0.06, 0.1, 0.15])
    for (const B of [0.02, 0.05, 0.1, 0.15, 0.2, 0.3, 0.4, 0.5, 0.65, 0.8]) {
      const exact = srgbEncode(Y + T * B);
      const old = Math.abs(srgbEncode(Y) + T * srgbEncode(B) - exact) * 255;
      const corrected = Math.abs(srgbEncode(Y) + (1 - ringDisplayAlpha(Y, T)) * srgbEncode(B) - exact) * 255;
      oldSum += old; newSum += corrected; oldWorst = Math.max(oldWorst, old); newWorst = Math.max(newWorst, corrected); n++;
    }
  assert.ok(newSum / n < 7 && oldSum / n > 18, `mean codes ${newSum / n} (was ${oldSum / n})`);
  assert.ok(newWorst < 22 && oldWorst > 70, `worst codes ${newWorst} (was ${oldWorst})`);
  void decode;
});

// ---- ORR-086: Fit System control ------------------------------------------

test('ORR-086: Fit System is a camera-only, accessible scene control distinct from FIT ORBIT', () => {
  const app = read('../src/ui/App.tsx'), scene = read('../src/rendering/OrreryScene.tsx');
  assert.match(app, /className="scene-mode fit-system-button"/);
  assert.match(app, /aria-label=\{isSystemMap \? 'Fit system: frame the schematic diagram' : 'Fit system: frame every known body and orbit of this system'\}/);
  assert.match(app, /onClick=\{\(\) => setFitSystemToken\(token => token \+ 1\)\}/);
  assert.match(app, /fitSystemToken=\{fitSystemToken\}/);
  // Distinct from the time-warp control.
  // Issue #162: the time control lives in the transport bar.
  assert.match(read('../src/ui/TransportBar.tsx'), /Fit orbit <strong>30 s<\/strong>/);
  const fitHandler = app.slice(app.indexOf('fit-system-button'), app.indexOf('</button>', app.indexOf('fit-system-button')));
  assert.doesNotMatch(fitHandler, /setWarp|setResetTimeToken|setSeek|selectBody|setSelected/);
  // The scene action reuses the overview flight and touches no clock/selection.
  const fit = scene.slice(scene.indexOf('fitSystem: () => {'), scene.indexOf('resetNow: () => {'));
  assert.match(fit, /if \(showingMap\) \{ mapView!\.fit\(\); mapLabelsDirty = true; \}\s*else startScanOverviewFlight\(\)/);
  assert.doesNotMatch(fit, /clock|select\(|onSelect|warp/);
  const flight = scene.slice(scene.indexOf('const startScanOverviewFlight'), scene.indexOf('// Scale-mode changes only rewrite'));
  assert.match(flight, /trackedId = null/);
  assert.match(flight, /systemFit\(chooseOrientation\)/);
  assert.doesNotMatch(flight, /clock =|selectedRef\.current =/);
  // Overview arrival restores a finite near/far range.
  assert.match(scene, /if \(flight\.bodyId === null && !flight\.group\) \{[\s\S]{0,400}camera\.near = Math\.max\(1e-10, Math\.min\(0\.1, flight\.standoff \* 1e-3\)\);/);
});

test('ORR-086: overview distance frames the reach for wide, narrow and tiny windows', () => {
  for (const [w, h] of [[1920, 1080], [960, 640], [480, 900], [320, 240]]) {
    const reach = 120, fov = 45, distance = overviewCameraDistance(reach, fov, w / h);
    const half = Math.tan(fov * Math.PI / 360);
    // The reach sphere fits both the vertical and the horizontal half-field.
    assert.ok(reach / distance <= half * Math.min(1, w / h) + 1e-12, `${w}x${h}`);
    assert.ok(Number.isFinite(distance) && distance > 0);
  }
});
