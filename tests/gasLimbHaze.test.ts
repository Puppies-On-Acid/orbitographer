import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyAppearance } from '../src/domain/appearance.ts';
import { gasRecipe } from '../src/domain/gasAppearance.ts';
import { GAS_REVIEW_CASES } from '../src/domain/gasReviewCatalog.ts';
import { gasColumnReflectance } from '../src/domain/gasColumnShading.ts';
import { GAS_CLASS_PHYSICS } from '../src/domain/gasGiantPhysics.ts';
import { DISPLAY_DEFAULT_SCALE_HEIGHT, DISPLAY_MIN_SCALE_HEIGHT, assessAtmosphere, atmosphereTopAltitude } from '../src/domain/atmosphereOptics.ts';
import { traceRay } from '../src/domain/atmosphereScattering.ts';
import { GAS_LIMB_VERSION, gasLimbGeometry, gasLimbOptics } from '../src/domain/gasLimbHaze.ts';
import type { BodyRecord, RawScan } from '../src/domain/types.ts';

// Issue #102 limb-haze remediation (owner acceptance 2026-12-06, the one
// failed check: "the haze around the planetary limb looks more glossy").
const address = '10477373803';
const recipeOf = (scan: RawScan) => {
  const b: BodyRecord = { id: 30, name: 'T', kind: 'Planet', scan: { event: 'Scan', BodyID: 30, ...scan } };
  return gasRecipe(b, classifyAppearance(b), address)!;
};
const drawn = GAS_REVIEW_CASES.map(c => ({ label: c.label, recipe: recipeOf(c.scan) })).filter(c => c.recipe.optics);
const A: [number, number, number] = [0.5, 0.5, 0.5];
/** Composed green radiance on the sun-ward limb (E = 1, orthographic view down -z):
 * the disc's gas column inside the silhouette, the limb shell outside, exactly
 * as the GPU draws them (the shell is depth-rejected over the opaque disc). */
function limb(recipe: ReturnType<typeof recipeOf>, phaseDeg: number, x: number, withShell = true) {
  const t = phaseDeg * Math.PI / 180, L: [number, number, number] = [Math.sin(t), 0, Math.cos(t)];
  if (x < 1) {
    const n = [x, 0, Math.sqrt(1 - x * x)];
    return gasColumnReflectance(A, n[0] * L[0] + n[2] * L[2], n[2], -L[2], recipe.optics)[1] / Math.PI;
  }
  const shell = withShell ? gasLimbOptics(recipe) : null;
  return shell ? traceRay(shell, [x, 0, 1000], [0, 0, -1], [{ towardStar: L, irradiance: [1, 1, 1] }]).inscatter[1] : 0;
}

test('gas-limb-1 shell optics are exactly the drawn column above the cloud tops', () => {
  assert.equal(GAS_LIMB_VERSION, 'gas-limb-1');
  assert.ok(drawn.length >= 10, 'review cases with a drawn column: ' + drawn.length);
  for (const { label, recipe } of drawn) {
    const column = recipe.optics!, shell = gasLimbOptics(recipe)!;
    const albedo = GAS_CLASS_PHYSICS[recipe.model.facts.kind].haze.albedo;
    for (let c = 0; c < 3; c++) {
      // Vertical extinction and the aerosol scattering are preserved exactly.
      const vertical = shell.rayleighTau[c] + shell.absorptionTau[c] + shell.hazeTau[c];
      assert.ok(Math.abs(vertical - column.extinctionTau[c]) < 1e-12, label + ' extinction ' + c);
      assert.ok(Math.abs(shell.hazeTau[c] * shell.hazeAlbedo[c] - column.hazeScatterTau[c]) < 1e-12, label + ' haze scatter ' + c);
      assert.equal(shell.hazeAlbedo[c], albedo[c]);
      assert.ok(shell.absorptionTau[c] >= 0 && shell.multipleScattering[c] >= 0);
    }
    assert.equal(shell.hazeG, column.hazeG);
    assert.equal(shell.transport, undefined, label + ': dilute transport (no dense compositor)');
    // Same resolvable display geometry as a terrestrial atmosphere; the disc's
    // limb airmass is that geometry's spherical cap (seamless hand-over).
    assert.ok(shell.displayScaleHeight >= DISPLAY_MIN_SCALE_HEIGHT);
    assert.ok(Math.abs(column.limbAirmassCap! - Math.sqrt(Math.PI / (2 * shell.displayScaleHeight))) < 1e-9, label + " view cap");
    assert.equal(column.airmassCap, recipe.model.optics!.airmassCap, label + ": incidence path keeps the physical cap");
    assert.equal(shell.topAltitude, atmosphereTopAltitude(Math.max(...shell.rayleighTau) + Math.max(...shell.absorptionTau),
      Math.max(...shell.hazeTau), shell.displayScaleHeight, shell.hazeScaleHeight));
    assert.ok(shell.topAltitude > 0.03 && shell.topAltitude < 0.1, label + ' compact shell ' + shell.topAltitude);
  }
});

test('gas-limb-1 geometry: recorded H/R with the display floor, default when unknown; no column, no shell', () => {
  assert.deepEqual(gasLimbGeometry({ scaleHeightM: null, radiusM: 7e7 }),
    { displayScaleHeight: DISPLAY_DEFAULT_SCALE_HEIGHT, physicalScaleHeight: null, airmassCap: Math.sqrt(Math.PI / (2 * DISPLAY_DEFAULT_SCALE_HEIGHT)) });
  const jupiterLike = gasLimbGeometry({ scaleHeightM: 27e3, radiusM: 7e7 });
  assert.equal(jupiterLike.displayScaleHeight, DISPLAY_MIN_SCALE_HEIGHT);
  assert.ok(Math.abs(jupiterLike.physicalScaleHeight! - 27e3 / 7e7) < 1e-15);
  const incomplete = GAS_REVIEW_CASES.find(c => c.label === 'Incomplete data')!;
  const r = recipeOf(incomplete.scan);
  assert.equal(r.optics, null);
  assert.equal(gasLimbOptics(r), null, 'unknown gravity draws neither a column nor a shell');
});

test('gas-limb-1: the lit limb continues into a fading haze instead of ending at a hard edge (owner finding)', () => {
  let cases = 0;
  for (const { label, recipe } of drawn) for (const phase of [20, 55, 100]) {
    const top = 1 + gasLimbOptics(recipe)!.topAltitude;
    const edge = limb(recipe, phase, 0.999), outside = limb(recipe, phase, 1.0005);
    // Before the fix: nothing outside the silhouette (ratio exactly 0).
    assert.equal(limb(recipe, phase, 1.0005, false), 0);
    assert.ok(outside > 0.08 * edge, `${label} ${phase} deg: haze ${outside.toFixed(4)} vs edge ${edge.toFixed(4)}`);
    // Outward: monotone fade to (practically) nothing at the shell top.
    let previous = outside;
    for (const x of [1.002, 1.005, 1.01, 1.02, 1.03, top - 0.002]) {
      const v = limb(recipe, phase, x);
      assert.ok(v <= previous * 1.02 + 1e-6, `${label} ${phase} deg: haze rises at ${x}`);
      previous = v;
    }
    assert.ok(previous < 0.05 * outside, `${label} ${phase} deg: residual at the shell top ${previous}`);
    cases++;
  }
  assert.ok(cases >= 30);
});

test('gas-limb-1: no haze glow on the unlit limb (the shell is not a view-dependent rim)', () => {
  for (const { label, recipe } of drawn) {
    // Light 100 deg from the view: the anti-sun limb is deep in the night side.
    const t = 100 * Math.PI / 180, L: [number, number, number] = [Math.sin(t), 0, Math.cos(t)];
    const night = traceRay(gasLimbOptics(recipe)!, [-1.004, 0, 1000], [0, 0, -1], [{ towardStar: L, irradiance: [1, 1, 1] }]).inscatter[1];
    const day = limb(recipe, 100, 1.004);
    assert.ok(night < 0.02 * day, `${label}: night limb ${night} vs day ${day}`);
  }
});

test('gas-limb-1 leaves terrestrial atmospheres unchanged (shared top-altitude helper)', () => {
  const scan: RawScan = { PlanetClass: 'Earthlike body', Atmosphere: 'Earth-like atmosphere', AtmosphereType: 'EarthLike',
    SurfacePressure: 101325, SurfaceGravity: 9.81, SurfaceTemperature: 288, Radius: 6.371e6,
    AtmosphereComposition: [{ Name: 'Nitrogen', Percent: 78 }, { Name: 'Oxygen', Percent: 21 }, { Name: 'Argon', Percent: 1 }] };
  const o = assessAtmosphere(scan)!.optics!;
  const topFor = (tau: number, height: number) => tau > 0 ? height * Math.max(6, Math.log(tau * Math.sqrt(2 * Math.PI / height) / 0.002)) : 0;
  const expected = Math.min(0.4, Math.max(topFor(Math.max(...o.rayleighTau) + Math.max(...o.absorptionTau), o.displayScaleHeight),
    topFor(Math.max(...o.hazeTau), o.hazeScaleHeight), 6 * o.displayScaleHeight));
  assert.equal(o.topAltitude, expected);
});

test('gas-limb-1 keeps the accepted disc and terminator: only the grazing VIEW path changes', () => {
  // The limb cap applies to the view path only; the incidence path (terminator,
  // twilight, atmospheric depth) keeps the physical cap accepted on 2026-12-06.
  let worst = 0, samples = 0;
  for (const { recipe } of drawn) {
    const accepted = { ...recipe.optics!, limbAirmassCap: undefined };
    for (const albedo of [[0.05, 0.05, 0.05], [0.5, 0.45, 0.4], [0.9, 0.9, 0.85]] as [number, number, number][])
      for (let mu = 0.44; mu <= 1.0001; mu += 0.08) for (let mu0 = -0.05; mu0 <= 1.0001; mu0 += 0.05) for (const c of [-1, -0.5, 0, 0.5, 0.9]) {
        const now = gasColumnReflectance(albedo, mu0, mu, c, recipe.optics), before = gasColumnReflectance(albedo, mu0, mu, c, accepted);
        for (let k = 0; k < 3; k++) { worst = Math.max(worst, Math.abs(now[k] - before[k]) / Math.max(before[k], 0.01)); samples++; }
      }
  }
  assert.ok(samples > 10000);
  assert.ok(worst < 0.013, "largest relative change for view cosines >= 0.44 (r <= 0.9): " + worst);
});

test('gas-limb-1 hand-over across the silhouette is bounded in every channel (no bright rim, no blow-out)', () => {
  // Shell just outside / disc just inside, dark-belt and bright-cloud albedos, all
  // channels. The tangent ray crosses the full chord with no deck behind it, so the
  // haze may be brighter than the disc edge over dark belts (as on a terrestrial
  // limb; bluer, Rayleigh), but its luminance stays within 2.5x of the edge
  // (measured worst 1.9x) and every channel within 5x (measured 3.8x, blue).
  let worst = 0;
  const Y = (v: readonly number[]) => 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
  for (const { label, recipe } of drawn) {
    const shell = gasLimbOptics(recipe)!;
    for (const a of [0.05, 0.5]) for (const phase of [20, 55, 100, 150]) {
      const t = phase * Math.PI / 180, L: [number, number, number] = [Math.sin(t), 0, Math.cos(t)];
      const n = [0.999, 0, Math.sqrt(1 - 0.999 * 0.999)];
      const edge = gasColumnReflectance([a, a, a], n[0] * L[0] + n[2] * L[2], n[2], -L[2], recipe.optics).map(v => v / Math.PI);
      const sky = traceRay(shell, [1.0005, 0, 1000], [0, 0, -1], [{ towardStar: L, irradiance: [1, 1, 1] }]).inscatter;
      for (let c = 0; c < 3; c++) {
        assert.ok(sky[c] > 0, `${label} ${phase} deg: channel ${c} has haze`);
        assert.ok(sky[c] < 5 * edge[c], `${label} ${phase} deg albedo ${a}: channel ${c} ${sky[c]} vs edge ${edge[c]}`);
      }
      worst = Math.max(worst, Y(sky) / Y(edge));
      assert.ok(Y(sky) < 2.5 * Y(edge), `${label} ${phase} deg albedo ${a}: luminance ${Y(sky)} vs edge ${Y(edge)}`);
    }
  }
  assert.ok(worst > 1, 'over dark belts the tangent haze exceeds the disc edge somewhere: ' + worst);
});

test('gas-limb-1 geometry bounds, absorbing columns and multi-star additivity', () => {
  // An extended (hot, low-gravity) column is capped like a terrestrial one.
  const extended = gasLimbGeometry({ scaleHeightM: 0.1 * 7e7, radiusM: 7e7 });
  assert.equal(extended.displayScaleHeight, 0.05);
  assert.ok(Math.abs(extended.airmassCap - Math.sqrt(Math.PI / 0.1)) < 1e-12);
  assert.equal(gasLimbGeometry({ scaleHeightM: 27e3, radiusM: 0 }).physicalScaleHeight, null, 'invalid radius');
  // Molecular (methane/water) absorption above the reflecting level reaches the
  // shell where the drawn column has it (cold-trapped elsewhere: the water giant).
  const absorbing = drawn.filter(({ recipe }) => gasLimbOptics(recipe)!.absorptionTau.some(t => t > 1e-4));
  assert.ok(absorbing.some(c => c.label === 'Water giant'), 'absorbing columns: ' + absorbing.map(c => c.label).join(', '));
  // Every star lights the haze independently (physical multi-star bridge): additive.
  const { recipe } = drawn[0];
  const shell = gasLimbOptics(recipe)!;
  const a: [number, number, number] = [1, 0, 0], b: [number, number, number] = [0.6, 0.6, 0.53];
  const ray = (lights: { towardStar: [number, number, number]; irradiance: [number, number, number] }[]) =>
    traceRay(shell, [1.004, 0.1, 1000], [0, 0, -1], lights).inscatter;
  const one = ray([{ towardStar: a, irradiance: [1, 1, 1] }]), two = ray([{ towardStar: b, irradiance: [0.5, 0.4, 0.3] }]);
  const both = ray([{ towardStar: a, irradiance: [1, 1, 1] }, { towardStar: b, irradiance: [0.5, 0.4, 0.3] }]);
  for (let c = 0; c < 3; c++) assert.ok(Math.abs(both[c] - one[c] - two[c]) < 1e-9 * Math.max(1, both[c]));
});
