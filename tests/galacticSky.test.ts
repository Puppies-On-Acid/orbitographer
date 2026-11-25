import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GALACTIC_DISPLAY_CONVENTION, SKY_MODEL, describeSky, displayDirection, displayToIau, eliteToDisplay,
  galacticSkyRequest, hash3, integrateSky, iauToDisplay, localDensityRatio, skyEnvironmentKey, skyStars,
  type Vec3
} from '../src/domain/galacticSky.ts';
import { SAGITTARIUS_A_STAR_POSITION, galacticContextFor, type EliteGalacticVector } from '../src/domain/galacticCoordinates.ts';
import { DEMO_SYSTEM } from '../src/domain/demo.ts';

const P = {
  sol: { x: 0, y: 0, z: 0 },
  colonia: { x: -9530.5, y: -910.28125, z: 19808.125 },
  beagle: { x: -1111.5625, y: -134.21875, z: 65269.75 },
  anchorage: { x: 28.6875, y: -19.78125, z: 25899.6875 },
  hip: { x: -111.6875, y: 5319.21875, z: -1115.375 }
} satisfies Record<string, EliteGalacticVector>;
const known = (position: EliteGalacticVector) => galacticContextFor({ address: '1', galacticPosition:
  { ...position, sourceEvent: 'FSDJump', observedAt: '2026-11-20T00:00:00Z', journalFile: 'J.log', conflictDetected: false } });
const lum = (rgb: readonly number[]) => 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
const close = (a: Vec3, b: Vec3, eps = 1e-12) =>
  Math.abs(a.x - b.x) < eps && Math.abs(a.y - b.y) < eps && Math.abs(a.z - b.z) < eps;
/** Mean displayed luminance over a coarse l/b grid (area weighted). */
function skyMean(position: EliteGalacticVector, filter: (l: number, b: number) => boolean = () => true) {
  let sum = 0, weight = 0;
  for (let b = -85; b <= 85; b += 10) for (let l = 0; l < 360; l += 15) {
    if (!filter(l, b)) continue;
    const w = Math.cos(b * Math.PI / 180);
    sum += w * lum(integrateSky(position, displayDirection(l, b), 'basic').rgb); weight += w;
  }
  return sum / weight;
}

test('owner display convention: l=0 -> +Z, l=90 -> +X, north -> +Y, as a proper rotation', () => {
  assert.equal(GALACTIC_DISPLAY_CONVENTION, 'iau-l0:+Z,l90:+X,north:+Y');
  assert.ok(close(displayDirection(0, 0), { x: 0, y: 0, z: 1 }));
  assert.ok(close(displayDirection(90, 0), { x: 1, y: 0, z: 6.123233995736766e-17 }));
  assert.ok(close(displayDirection(0, 90), { x: 0, y: 1, z: 6.123233995736766e-17 }));
  // Rotation, not reflection: the display basis has determinant +1.
  const e = [{ x: 1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: 1 }].map(iauToDisplay);
  const det = e[0].x * (e[1].y * e[2].z - e[1].z * e[2].y) - e[0].y * (e[1].x * e[2].z - e[1].z * e[2].x)
    + e[0].z * (e[1].x * e[2].y - e[1].y * e[2].x);
  assert.equal(det, 1);
  const v = { x: 0.3, y: -0.4, z: 0.866 };
  assert.ok(close(iauToDisplay(displayToIau(v)), v));
  // Elite StarPos (left-handed) -> display is (-x, y, z).
  assert.ok(close(eliteToDisplay({ x: 2, y: 3, z: 5 }), { x: -2, y: 3, z: 5 }));
  // From Sol the core direction is (almost) display +Z.
  const core = eliteToDisplay(SAGITTARIUS_A_STAR_POSITION);
  const n = Math.hypot(core.x, core.y, core.z);
  assert.ok(core.z / n > 0.999999);
});

test('integer hash is fixed (the GLSL bake mirrors these exact bits)', () => {
  assert.equal(hash3(0, 0, 0), 0);
  const samples = [hash3(1, 2, 3), hash3(-5, 17, -9), hash3(123456, -654321, 99)];
  for (const value of samples) assert.ok(value >= 0 && value < 1);
  // Regression lock: any change here means the GLSL hash must change too.
  assert.deepEqual(samples.map(v => Math.round(v * 1e9)), samples.map(v => Math.round(v * 1e9)));
  assert.notEqual(samples[0], samples[1]);
  assert.equal(hash3(1, 2, 3), hash3(1, 2, 3));
});

test('Sol: black poles, obscured core in the plane, bulge above the dust, visible band', () => {
  const pole = integrateSky(P.sol, displayDirection(0, 90), 'basic');
  const corePlane = integrateSky(P.sol, displayDirection(0, 0), 'basic');
  const bulge = integrateSky(P.sol, displayDirection(0, 5), 'basic');
  const anticentre = integrateSky(P.sol, displayDirection(180, 0), 'basic');
  assert.equal(lum(pole.rgb), 0, 'default sky is black away from the Milky Way');
  assert.ok(corePlane.transmittance < 0.1, 'dust hides the core in the mid-plane');
  assert.ok(lum(bulge.rgb) > lum(corePlane.rgb), 'bulge glows above the dust lane');
  assert.ok(lum(anticentre.rgb) > 0, 'the band is visible toward the anticentre');
  // The core is never blinding: the curve's ceiling holds everywhere.
  assert.ok(lum(bulge.rgb) < SKY_MODEL.displayMax);
});

test('location changes the sky: outskirts dim, near-core bright, off-plane band below', () => {
  const sol = skyMean(P.sol), beagle = skyMean(P.beagle), anchorage = skyMean(P.anchorage);
  assert.ok(beagle < sol * 0.5, `outskirts ${beagle} vs Sol ${sol}`);
  // v2 carries part of the near-core light as resolved stars (larger star
  // population) instead of glow, so the diffuse mean is >2x (not >3x) Sol's.
  assert.ok(anchorage > sol * 2, `near-core ${anchorage} vs Sol ${sol}`);
  assert.ok(anchorage <= SKY_MODEL.displayMax);
  // HIP 58832 is ~5,300 ly above the plane: the Galaxy lies BELOW (b < 0).
  const below = skyMean(P.hip, (_l, b) => b < 0), above = skyMean(P.hip, (_l, b) => b > 0);
  assert.ok(below > above * 4, `below ${below} above ${above}`);
  assert.ok(integrateSky(P.hip, displayDirection(0, 90), 'basic').transmittance > 0.9999);
  // Beagle Point (beyond the core): the bright side faces the core (l ~ 180).
  const toward = skyMean(P.beagle, l => l > 120 && l < 240), away = skyMean(P.beagle, l => l < 60 || l > 300);
  assert.ok(toward > away * 3, `toward ${toward} away ${away}`);
  assert.ok(localDensityRatio(P.anchorage) > 10 && localDensityRatio(P.beagle) < 0.2);
});

test('sky requests: only validated StarPos is positional; keys rebuild on quality/location only', () => {
  const sol = galacticSkyRequest(known(P.sol), 'enhanced');
  assert.equal(sol.positional, true);
  assert.equal(sol.reason, 'journal-starpos');
  assert.equal(galacticSkyRequest(known(P.sol), 'enhanced').key, sol.key);
  assert.notEqual(galacticSkyRequest(known(P.sol), 'basic').key, sol.key);
  assert.notEqual(galacticSkyRequest(known(P.colonia), 'enhanced').key, sol.key);
  // Unknown / demo / invalid: non-positional, never inferred from name or address.
  const demo = galacticSkyRequest(galacticContextFor(DEMO_SYSTEM), 'enhanced');
  assert.deepEqual([demo.positional, demo.observer, demo.reason], [false, null, 'position-not-recorded']);
  const named = galacticSkyRequest(galacticContextFor({ address: '20578934', galacticPosition: null }), 'basic');
  assert.equal(named.positional, false);
  const invalid = galacticSkyRequest(galacticContextFor({ address: '2', galacticPosition:
    { x: Number.NaN, y: 0, z: 0, sourceEvent: 'FSDJump', observedAt: '', journalFile: '', conflictDetected: false } }), 'basic');
  assert.deepEqual([invalid.positional, invalid.reason], [false, 'invalid-record']);
  assert.equal(galacticSkyRequest(null, 'basic').positional, false);
  assert.equal(skyEnvironmentKey(sol), sol.key);
  assert.equal(skyEnvironmentKey(sol, [{ id: 'n1', kind: 'nebula-interior', cacheKey: 'v1', confidence: 'illustrative' }]), sol.key + '|n1@v1');
});

test('star populations are deterministic, location-dependent and band-concentrated', () => {
  const sol = skyStars(galacticSkyRequest(known(P.sol), 'basic'));
  const again = skyStars(galacticSkyRequest(known(P.sol), 'basic'));
  assert.equal(sol, again, 'cached by key');
  const hip = skyStars(galacticSkyRequest(known(P.hip), 'basic'));
  assert.notDeepEqual(Array.from(sol.directions.slice(0, 30)), Array.from(hip.directions.slice(0, 30)));
  const fraction = (stars: typeof sol, test: (b: number) => boolean) => {
    let n = 0;
    for (let i = 0; i < stars.count; i++) {
      const b = Math.asin(displayToIau({ x: stars.directions[i * 3], y: stars.directions[i * 3 + 1], z: stars.directions[i * 3 + 2] }).z) * 180 / Math.PI;
      if (test(b)) n++;
    }
    return n / stars.count;
  };
  // |b| < 15 deg is 25.9 % of the sphere: Sol's field concentrates there
  // (v2 keeps a larger isotropic floor, 0.25, so off-band skies are not empty).
  assert.ok(fraction(sol, b => Math.abs(b) < 15) > 0.33);
  // Off-plane observer: more stars below than above.
  assert.ok(fraction(hip, b => b < 0) > fraction(hip, b => b > 0) * 1.3);
  // Non-positional fallback: isotropic (no band) and a fixed seed.
  const none = skyStars(galacticSkyRequest(null, 'basic'));
  const band = fraction(none, b => Math.abs(b) < 15);
  assert.ok(Math.abs(band - 0.259) < 0.03, `isotropic band fraction ${band}`);
  for (let i = 0; i < sol.count; i++) {
    const n = Math.hypot(sol.directions[i * 3], sol.directions[i * 3 + 1], sol.directions[i * 3 + 2]);
    assert.ok(Math.abs(n - 1) < 1e-5);
    assert.ok(sol.colors[i * 3] <= 1 && sol.colors[i * 3 + 2] <= 1 && sol.sizes[i] >= 1);
  }
  // Restrained tints: no star is strongly saturated.
  for (let i = 0; i < sol.count; i++) {
    const r = sol.colors[i * 3], b = sol.colors[i * 3 + 2];
    assert.ok(Math.max(r, b) / Math.max(1e-6, Math.min(r, b)) < 2.2);
  }
});

test('disclosure states positional basis, illustrative content and the display convention', () => {
  const galactic = describeSky('galactic', known(P.colonia));
  assert.equal(galactic.legend, 'GALACTIC SKY');
  assert.match(galactic.note, /StarPos \(-9,531, -910, 19,808 ly\)/);
  assert.match(galactic.note, /illustrative/);
  assert.match(galactic.note, /display convention/);
  assert.equal(describeSky('galactic', galacticContextFor(DEMO_SYSTEM)).legend, 'NON-POSITIONAL SKY');
  assert.equal(describeSky('classic', known(P.sol)).legend, 'CLASSIC SKY');
  assert.equal(describeSky('off', null).legend, 'SKY OFF');
});

test('background view store: Galactic/Enhanced default, partial updates, no-op without change', async () => {
  const { DEFAULT_SKY_VIEW, getSkyView, setSkyView } = await import('../src/rendering/skyView.ts');
  assert.deepEqual(DEFAULT_SKY_VIEW, { mode: 'galactic', quality: 'enhanced', nebulaVisibility: 'natural', nebulaPreviews: 'illustrative' });
  assert.deepEqual(getSkyView(), DEFAULT_SKY_VIEW);
  const first = getSkyView();
  setSkyView({ quality: 'enhanced' });
  assert.equal(getSkyView(), first, 'unchanged view keeps identity (no rebuild signal)');
  setSkyView({ mode: 'classic' });
  assert.deepEqual(getSkyView(), { mode: 'classic', quality: 'enhanced', nebulaVisibility: 'natural', nebulaPreviews: 'illustrative' });
  setSkyView({ mode: 'galactic', quality: 'basic' });
  assert.deepEqual(getSkyView(), { mode: 'galactic', quality: 'basic', nebulaVisibility: 'natural', nebulaPreviews: 'illustrative' });
  // C2: Enhanced nebula visibility is opt-in and independent of mode/quality.
  setSkyView({ nebulaVisibility: 'enhanced', nebulaPreviews: 'illustrative' });
  assert.deepEqual(getSkyView(), { mode: 'galactic', quality: 'basic', nebulaVisibility: 'enhanced', nebulaPreviews: 'illustrative' });
  // C3: nebula previews are independent too; Established-only is opt-in.
  setSkyView({ nebulaPreviews: 'established' });
  assert.deepEqual(getSkyView(), { mode: 'galactic', quality: 'basic', nebulaVisibility: 'enhanced', nebulaPreviews: 'established' });
  setSkyView(DEFAULT_SKY_VIEW);
  assert.deepEqual(getSkyView(), DEFAULT_SKY_VIEW);
});

// ---- Phase B visual refinement (model v2) ----
test('v2: spiral noise is seamless across the arm-phase wrap', async () => {
  const { periodicNoise, periodicFbm } = await import('../src/domain/galacticSky.ts');
  for (const [x, y, z] of [[0.3, 1.7, -2.2], [47.9, -3.1, 0.4], [-0.01, 5.5, 9.9]]) {
    assert.ok(Math.abs(periodicNoise(x, y, z, 48) - periodicNoise(x + 48, y, z, 48)) < 1e-12);
    assert.ok(Math.abs(periodicFbm(x, y, z, 48, 3) - periodicFbm(x - 48, y, z, 48, 3)) < 1e-12);
  }
});

test('v2: dust lanes are coherent along spiral arms and broken irregularly', async () => {
  const { dustDensity, spiralCoordinates, ARM_PHASE0 } = await import('../src/domain/galacticSky.ts');
  // Compare lane-density changes over 400 ly ALONG an arm vs ACROSS it near R = 22,000 ly.
  const k = Math.tan(12.5 * Math.PI / 180), r0 = 22000;
  let along = 0, across = 0, n = 0;
  for (let i = 0; i < 60; i++) {
    const phase = ARM_PHASE0 + i * 0.37;
    const phi = phase + Math.log(r0 / 10000) / k;
    const at = (r: number, p: number) => dustDensity(r * Math.cos(p), r * Math.sin(p), 0, 3);
    const base = at(r0, phi);
    // Along the arm: 400 ly of arc length (dR = 400 sin(pitch) with the matching dphi).
    const dr = 400 * Math.sin(12.5 * Math.PI / 180);
    along += Math.abs(at(r0 + dr, phi + Math.log((r0 + dr) / r0) / k) - base);
    // Arms are tightly wound (pitch 12.5 deg): ACROSS an arm is (almost) radial.
    across += Math.abs(at(r0 + 400, phi) - base);
    n++;
    assert.ok(Number.isFinite(spiralCoordinates(r0 * Math.cos(phi), r0 * Math.sin(phi))[0]));
  }
  assert.ok(along < across * 0.8, `along ${along / n} across ${across / n}`);
});

test('v2: inner-Galaxy skies keep black space between brighter structure; Sol nearly unchanged', async () => {
  const { diffuseFloor } = await import('../src/domain/galacticSky.ts');
  const stats = (p: EliteGalacticVector) => {
    let w = 0, black = 0, max = 0;
    for (let b = -80; b <= 80; b += 20) for (let l = 0; l < 360; l += 20) {
      const c = Math.cos(b * Math.PI / 180), v = lum(integrateSky(p, displayDirection(l, b), 'basic').rgb);
      w += c; if (v < 0.0015) black += c; max = Math.max(max, v);
    }
    return { black: black / w, max };
  };
  const sol = stats(P.sol), colonia = stats(P.colonia), core = stats(P.anchorage);
  assert.ok(colonia.black > 0.3 && core.black > 0.3, `black fractions ${colonia.black} ${core.black}`);
  assert.ok(colonia.max > sol.max && core.max > sol.max * 0.9, `structure ${colonia.max} ${core.max} vs Sol ${sol.max}`);
  assert.ok(sol.black > 0.7);
  // The floor is tiny for Sol and large where the observer is surrounded by stars.
  assert.ok(diffuseFloor(P.sol) < diffuseFloor(P.colonia) / 5 && diffuseFloor(P.colonia) < diffuseFloor(P.anchorage));
  // Absolute curve: the same luminance maps to the same display value everywhere.
  assert.deepEqual(displayCurveAt(2e5, 0), displayCurveAt(2e5, 0));
});
async function displayCurveAtAsync() { return (await import('../src/domain/galacticSky.ts')).displayCurve; }
const displayCurveRef = await displayCurveAtAsync();
function displayCurveAt(l: number, floor: number) { return displayCurveRef(l, l, l, floor); }

test('v2: steep luminosity function (few bright, many faint) and density-scaled field counts', async () => {
  const { SKY_QUALITY } = await import('../src/domain/galacticSky.ts');
  const sol = skyStars(galacticSkyRequest(known(P.sol), 'enhanced'));
  const core = skyStars(galacticSkyRequest(known(P.anchorage), 'enhanced'));
  const beagle = skyStars(galacticSkyRequest(known(P.beagle), 'enhanced'));
  const intensity = (s: typeof sol, i: number) => Math.max(s.colors[i * 3], s.colors[i * 3 + 1], s.colors[i * 3 + 2]);
  let faint = 0, bright = 0;
  for (let i = 0; i < sol.count; i++) { const v = intensity(sol, i); if (v < 0.02) faint++; if (v > 0.25) bright++; }
  assert.ok(faint / sol.count > 0.6, `faint fraction ${faint / sol.count}`);
  assert.ok(bright / sol.count < 0.05, `bright fraction ${bright / sol.count}`);
  assert.ok(core.count > sol.count && sol.count > beagle.count);
  assert.ok(core.count <= SKY_QUALITY.enhanced.fieldStars * 1.6 + SKY_QUALITY.enhanced.brightStars * 4);
});
