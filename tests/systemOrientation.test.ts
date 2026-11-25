import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ICRS_TO_GALACTIC, SOL_SYSTEM_ADDRESS, SYSTEM_ORIENTATION_VERSION, conjugate, orientationUniforms,
  parseSystemAddress, referencePlaneNormal, rotateVector, solOrientationMatrix, systemOrientation,
  type Quat, type Vec3
} from '../src/domain/systemOrientation.ts';
import { displayToIau, iauToDisplay } from '../src/domain/galacticSky.ts';
import { longitudeLatitude } from '../src/domain/galacticCoordinates.ts';
import { buildHierarchy, positionsAt } from '../src/domain/hierarchy.ts';
import { computeSystemIllumination } from '../src/domain/stellarRadiometry.ts';
import { DEMO_SYSTEM } from '../src/domain/demo.ts';
import { DEMO_SYSTEMS } from '../src/domain/demoGallery.ts';

const DEG = Math.PI / 180;
const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
const dist = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const galactic = (display: Vec3) => longitudeLatitude(displayToIau(display))!;

test('orientation is deterministic, versioned and keyed by the EXACT 64-bit decimal address', () => {
  // Reproducible fixtures (version 1). Changing the seed scheme must bump
  // SYSTEM_ORIENTATION_VERSION and these values together.
  assert.equal(SYSTEM_ORIENTATION_VERSION, 1);
  const fixtures: Record<string, Quat> = JSON.parse(readFileSync(new URL('./fixtures/system-orientation-v1.json', import.meta.url), 'utf8'));
  for (const [address, expected] of Object.entries(fixtures)) {
    const q = systemOrientation(address).quaternion;
    for (const k of ['x', 'y', 'z', 'w'] as const) assert.ok(Math.abs(q[k] - expected[k]) < 1e-15, address + ' ' + k);
  }
  // 2^53 + 1 is NOT representable as a JS number: it must not collide with 2^53.
  const a = systemOrientation('9007199254740993').quaternion, b = systemOrientation('9007199254740992').quaternion;
  assert.notDeepEqual(a, b);
  assert.equal(Number('9007199254740993'), Number('9007199254740992'), 'the pair really is ambiguous as numbers');
  // Max uint64 is valid; one beyond, signs, leading zeros, decimals are not.
  assert.equal(systemOrientation('18446744073709551615').kind, 'illustrative');
  for (const bad of ['18446744073709551616', '-1', '0123', '1.5', '', ' 42', '1e9'])
    assert.equal(systemOrientation(bad).kind, 'unknown', bad);
  assert.deepEqual(systemOrientation('').quaternion, { x: 0, y: 0, z: 0, w: 1 });
  assert.equal(parseSystemAddress('18446744073709551615'), (1n << 64n) - 1n);
  // Repeated calls (visits, rescans, sessions) are identical.
  assert.deepEqual(systemOrientation('3932277478106'), systemOrientation('3932277478106'));
  // Every quaternion is unit length and canonical (w >= 0).
  for (const address of Object.keys(fixtures)) {
    const q = systemOrientation(address).quaternion;
    assert.ok(Math.abs(Math.hypot(q.x, q.y, q.z, q.w) - 1) < 1e-14);
    assert.ok(q.w >= 0);
  }
});

test('illustrative orientations are isotropic over SO(3) (Haar), including consecutive addresses', () => {
  // Real addresses are highly structured (sector/mass-code bit fields and
  // consecutive ids), so sample consecutive and bit-pattern addresses.
  const samples: Quat[] = [];
  const base = 2_869_440_882_369n;
  for (let i = 0n; i < 12_000n; i++) samples.push(systemOrientation(String(base + i)).quaternion);
  for (let i = 0n; i < 4_000n; i++) samples.push(systemOrientation(String((i << 44n) | 0x1234n)).quaternion);
  const n = samples.length;
  // Haar: E[R_ij] = 0 and E[R_ij^2] = 1/3 for every matrix entry.
  const sum = Array(9).fill(0), sumSq = Array(9).fill(0);
  const axes: Vec3[] = [{ x: 1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: 1 }];
  const poleBins = Array(10).fill(0), azBins = Array(12).fill(0), angleBins = Array(6).fill(0);
  for (const q of samples) {
    axes.forEach((axis, j) => {
      const c = rotateVector(q, axis);
      [c.x, c.y, c.z].forEach((v, i) => { sum[i * 3 + j] += v; sumSq[i * 3 + j] += v * v; });
    });
    const pole = rotateVector(q, { x: 0, y: 0, z: 1 });
    poleBins[Math.min(9, Math.floor((pole.z + 1) / 2 * 10))]++;
    azBins[Math.min(11, Math.floor((Math.atan2(pole.y, pole.x) + Math.PI) / (2 * Math.PI) * 12))]++;
    // Rotation angle a: Haar density (1 - cos a)/pi on [0, pi]; CDF (a - sin a)/pi.
    const a = 2 * Math.acos(Math.min(1, q.w));
    const cdf = (a - Math.sin(a)) / Math.PI;
    angleBins[Math.min(5, Math.floor(cdf * 6))]++;
  }
  for (let k = 0; k < 9; k++) {
    assert.ok(Math.abs(sum[k] / n) < 0.025, 'mean of R entry ' + k + ' = ' + sum[k] / n);
    assert.ok(Math.abs(sumSq[k] / n - 1 / 3) < 0.02, 'second moment of R entry ' + k);
  }
  // Chi-square goodness of fit (p ~ 0.001 critical values).
  const chi = (bins: number[]) => bins.reduce((acc, count) => acc + (count - n / bins.length) ** 2 / (n / bins.length), 0);
  assert.ok(chi(poleBins) < 27.9, 'pole cos(theta) uniform, chi2=' + chi(poleBins));
  assert.ok(chi(azBins) < 31.3, 'pole azimuth uniform, chi2=' + chi(azBins));
  assert.ok(chi(angleBins) < 20.5, 'rotation angle follows Haar, chi2=' + chi(angleBins));
  // Seeds are well mixed: neighbouring addresses are not correlated.
  let corr = 0;
  for (let i = 1; i < 12_000; i++) {
    const p = rotateVector(samples[i - 1], { x: 0, y: 0, z: 1 }), q = rotateVector(samples[i], { x: 0, y: 0, z: 1 });
    corr += dot(p, q);
  }
  assert.ok(Math.abs(corr / 11_999) < 0.03, 'adjacent pole correlation ' + corr / 11_999);
  // Uniforms stay inside [0, 1).
  for (const u of orientationUniforms((1n << 64n) - 1n)) assert.ok(u >= 0 && u < 1);
});

test('Sol uses the J2000 ecliptic orientation in IAU Galactic coordinates', () => {
  const sol = systemOrientation(SOL_SYSTEM_ADDRESS);
  assert.equal(sol.kind, 'sol-j2000-ecliptic');
  // Independent published values: north ecliptic pole (J2000) is at
  // l = 96.38 deg, b = +29.81 deg; the J2000 equinox (RA 0, Dec 0) is at
  // l = 96.34 deg, b = -60.19 deg; ecliptic inclination to the Galactic plane
  // is 60.19 deg (Hipparcos A_G with IAU 1976 obliquity).
  const pole = galactic(referencePlaneNormal(sol));
  assert.ok(Math.abs(pole.longitudeDeg - 96.384) < 0.01, 'NEP l ' + pole.longitudeDeg);
  assert.ok(Math.abs(pole.latitudeDeg - 29.811) < 0.01, 'NEP b ' + pole.latitudeDeg);
  const equinox = galactic(rotateVector(sol.quaternion, { x: 1, y: 0, z: 0 }));
  assert.ok(Math.abs(equinox.longitudeDeg - 96.337) < 0.01, 'equinox l ' + equinox.longitudeDeg);
  assert.ok(Math.abs(equinox.latitudeDeg + 60.189) < 0.01, 'equinox b ' + equinox.latitudeDeg);
  // Galactic north pole is +Y in the display convention: inclination 60.19 deg.
  const inclination = Math.acos(dot(referencePlaneNormal(sol), { x: 0, y: 1, z: 0 })) / DEG;
  assert.ok(Math.abs(inclination - 60.189) < 0.01, 'inclination ' + inclination);
  // The published A_G rows reproduce the IAU Galactic pole and centre in ICRS.
  const [gx, , gz] = ICRS_TO_GALACTIC;
  assert.ok(Math.abs(Math.atan2(gz[1], gz[0]) / DEG + 360 - 192.8595) < 1e-3);
  assert.ok(Math.abs(Math.asin(gz[2]) / DEG - 27.1283) < 1e-3);
  assert.ok(Math.abs(Math.atan2(gx[1], gx[0]) / DEG + 360 - 266.4050) < 1e-3);
  // The composed matrix is a proper rotation (no hidden handedness flip).
  const m = solOrientationMatrix();
  const det = m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0])
    + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  assert.ok(Math.abs(det - 1) < 1e-12, 'det ' + det);
  // The quaternion agrees with the matrix.
  for (const axis of [{ x: 1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: 1 }]) {
    const v = rotateVector(sol.quaternion, axis), col = [axis.x, axis.y, axis.z].indexOf(1);
    assert.ok(dist(v, { x: m[0][col], y: m[1][col], z: m[2][col] }) < 1e-12);
  }
  // iauToDisplay/displayToIau round-trip (shared display convention).
  assert.deepEqual(displayToIau(iauToDisplay({ x: 1, y: 2, z: 3 })), { x: 1, y: 2, z: 3 });
});

test('the display rotation preserves every physical relationship (distances, inclinations, lighting)', () => {
  const tree = buildHierarchy(DEMO_SYSTEM);
  const q = systemOrientation(tree.address).quaternion;
  const utc = Date.parse('3312-06-01T00:00:00Z') - 0;
  const local = positionsAt(tree, utc, 'linear', 1);
  const ids = [...local.keys()].filter(id => local.get(id));
  assert.ok(ids.length >= 3, 'fixture must have several positioned bodies');
  let lit = 0;
  // Pairwise distances unchanged by the rigid display rotation.
  for (const a of ids) for (const b of ids) {
    const pa = local.get(a)!, pb = local.get(b)!;
    const d0 = dist(pa, pb), d1 = dist(rotateVector(q, pa), rotateVector(q, pb));
    assert.ok(Math.abs(d0 - d1) <= 1e-9 * Math.max(1, d0), `distance ${a}-${b}`);
  }
  // Relative inclination between orbit normals unchanged (angles preserved).
  const n1 = { x: 0.1, y: -0.3, z: 0.95 }, n2 = { x: -0.4, y: 0.2, z: 0.89 };
  assert.ok(Math.abs(dot(n1, n2) - dot(rotateVector(q, n1), rotateVector(q, n2))) < 1e-14);
  // Lambert term n.L is invariant when surface normals and light directions
  // rotate together (the renderer rotates both).
  for (const target of ids) {
    const illumination = computeSystemIllumination(tree, utc, target, local);
    for (const c of illumination.contributions) {
      if (!c.directionToSource) continue;
      lit++;
      const L = c.directionToSource, N = { x: 0.6, y: 0.0, z: 0.8 };
      assert.ok(Math.abs(dot(N, L) - dot(rotateVector(q, N), rotateVector(q, L))) < 1e-14);
    }
    // And the physical irradiance itself never sees the orientation.
    const again = computeSystemIllumination(tree, utc, target, positionsAt(tree, utc, 'linear', 1));
    assert.equal(again.totalBolometricWm2, illumination.totalBolometricWm2);
  }
  assert.ok(lit > 0, 'at least one lit contribution was checked');
  // Inverse rotation recovers the local frame.
  const p = { x: 3e11, y: -2e10, z: 7e9 };
  const back = rotateVector(conjugate(q), rotateVector(q, p));
  assert.ok(dist(back, p) < 1e-3);
});

test('physics modules never import the display orientation', () => {
  for (const file of ['kepler.ts', 'hierarchy.ts', 'stellarRadiometry.ts', 'encounters.ts', 'encounterWindows.ts',
    'visualScaleV2.ts', 'displayScale.ts', 'beltOrientation.ts', 'galacticCoordinates.ts', 'galacticSky.ts',
    'nebulaEnvironment.ts', 'nebulaVolumes.ts']) {
    const source = readFileSync(new URL('../src/domain/' + file, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /systemOrientation|orbitNavigation/, file);
  }
});

test('demo and fixture systems all receive stable valid orientations', () => {
  for (const snapshot of [DEMO_SYSTEM, ...DEMO_SYSTEMS]) {
    const o = systemOrientation(snapshot.address);
    assert.equal(o.kind, 'illustrative', snapshot.address);
  }
});
