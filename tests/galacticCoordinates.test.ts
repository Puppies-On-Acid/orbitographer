import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CORE_DIRECTION_MIN_DISTANCE_LY, GALACTIC_FRAME_VERSION, SAGITTARIUS_A_STAR_POSITION,
  SAGITTARIUS_A_STAR_SYSTEM_ADDRESS, SOL_POSITION, coreDirectionFrom, coreDirectionSeparationDeg,
  directionFromLongitudeLatitude, distanceLy, eliteToIauGalactic, galacticContextFor,
  iauGalacticToElite, longitudeLatitude,
  type EliteGalacticVector, type GalacticPositionRecord
} from '../src/domain/galacticCoordinates.ts';
import { DEMO_SYSTEM } from '../src/domain/demo.ts';

/*
 * Fixed reference fixtures. Elite StarPos values are the EDSM coordinates
 * (all `coordsLocked: true`) queried 2026-11-19 via api-v1/system; they match
 * journal StarPos for these systems. Used ONLY as test fixtures.
 */
const FIXTURES = {
  sol: { address: '10477373803', position: { x: 0, y: 0, z: 0 } },
  sagittariusA: { address: '20578934', position: { x: 25.21875, y: -20.90625, z: 25899.96875 } },
  // Near-core: Explorer's Anchorage (Stuemeae FG-Y d7561).
  explorersAnchorage: { address: '259804475954059', position: { x: 28.6875, y: -19.78125, z: 25899.6875 } },
  // Distant outskirts beyond the core.
  beaglePoint: { address: '81973396946', position: { x: -1111.5625, y: -134.21875, z: 65269.75 } },
  // Galactic anticentre outskirts.
  hypuaeEuq: { address: '10494149427', position: { x: 24.84375, y: -16.96875, z: -15940.15625 } },
  // Far off-plane: ~5,300 ly above the reference plane.
  hip58832: { address: '10461677819', position: { x: -111.6875, y: 5319.21875, z: -1115.375 } },
  colonia: { address: '3238296097059', position: { x: -9530.5, y: -910.28125, z: 19808.125 } },
  sirius: { address: '121569805492', position: { x: 6.25, y: -1.28125, z: -5.75 } },
  alphaCentauri: { address: '1178708478315', position: { x: 3.03125, y: -0.09375, z: 3.15625 } }
} satisfies Record<string, { address: string; position: EliteGalacticVector }>;

/**
 * Independent ICRS (J2000) -> IAU Galactic conversion from the Hipparcos
 * definition of the north Galactic pole (alpha 192.85948, delta 27.12825)
 * and the longitude of the north celestial pole (l = 122.93192 deg),
 * Perryman & ESA 1997, Hipparcos Catalogue Vol. 1 sec. 1.5.3.
 */
function icrsToGalactic(raDeg: number, decDeg: number): { l: number; b: number } {
  const r = Math.PI / 180;
  const aG = 192.85948 * r, dG = 27.12825 * r, lNcp = 122.93192;
  const a = raDeg * r, d = decDeg * r;
  const sinB = Math.sin(d) * Math.sin(dG) + Math.cos(d) * Math.cos(dG) * Math.cos(a - aG);
  const y = Math.cos(d) * Math.sin(a - aG);
  const x = Math.sin(d) * Math.cos(dG) - Math.cos(d) * Math.sin(dG) * Math.cos(a - aG);
  let l = lNcp - Math.atan2(y, x) / r;
  l = ((l % 360) + 360) % 360;
  return { l, b: Math.asin(sinB) / r };
}
const hms = (h: number, m: number, s: number) => (h + m / 60 + s / 3600) * 15;
const dms = (sign: 1 | -1, d: number, m: number, s: number) => sign * (d + m / 60 + s / 3600);
/** Smallest signed difference between two longitudes, degrees. */
const dLon = (a: number, b: number) => ((a - b + 540) % 360) - 180;

test('Elite StarPos axes match IAU Galactic axes (independent ICRS cross-check)', () => {
  // Published ICRS positions (independent of Elite):
  // Sgr A*: Reid & Brunthaler 2004 (ApJ 616, 872) VLBA position.
  // Sirius, Alpha Cen A: Hipparcos (van Leeuwen 2007) J2000 positions.
  const cases = [
    { name: 'Sagittarius A*', pos: FIXTURES.sagittariusA.position,
      ra: hms(17, 45, 40.04), dec: dms(-1, 29, 0, 28.138), tolDeg: 0.003 },
    // Nearby stars: Elite's 1/32 ly grid alone limits direction accuracy to
    // ~0.2-0.4 deg at 4-9 ly, so the tolerance is wider but still rejects
    // every wrong axis convention by tens of degrees.
    { name: 'Sirius', pos: FIXTURES.sirius.position,
      ra: hms(6, 45, 8.917), dec: dms(-1, 16, 42, 58.02), tolDeg: 0.75 },
    { name: 'Alpha Centauri', pos: FIXTURES.alphaCentauri.position,
      ra: hms(14, 39, 36.494), dec: dms(-1, 60, 50, 2.37), tolDeg: 1.0 }
  ];
  for (const item of cases) {
    const expected = icrsToGalactic(item.ra, item.dec);
    const sky = longitudeLatitude(eliteToIauGalactic(item.pos));
    assert.ok(sky, item.name);
    assert.ok(Math.abs(dLon(sky.longitudeDeg, expected.l)) < item.tolDeg,
      `${item.name} l ${sky.longitudeDeg} vs ${expected.l}`);
    assert.ok(Math.abs(sky.latitudeDeg - expected.b) < item.tolDeg,
      `${item.name} b ${sky.latitudeDeg} vs ${expected.b}`);
  }
  // Commonly cited Sgr A* Galactic position, l = 359.944, b = -0.046.
  const core = coreDirectionFrom(SOL_POSITION);
  assert.ok(Math.abs(core.apparentLongitudeDeg! - 359.944) < 0.001);
  assert.ok(Math.abs(core.apparentLatitudeDeg! - -0.046) < 0.001);
});

test('the Elite frame is left-handed and the IAU conversion is an exact, right-handed rotation', () => {
  const ex = iauGalacticToElite({ x: 0, y: -1, z: 0 });
  assert.deepEqual(eliteToIauGalactic({ x: 1, y: 0, z: 0 }), { x: 0, y: -1, z: 0 });
  assert.deepEqual(ex, { x: 1, y: 0, z: 0 });
  // Elite basis vectors expressed in right-handed IAU axes.
  const e = [{ x: 1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: 1 }].map(eliteToIauGalactic);
  const det = e[0].x * (e[1].y * e[2].z - e[1].z * e[2].y)
    - e[0].y * (e[1].x * e[2].z - e[1].z * e[2].x)
    + e[0].z * (e[1].x * e[2].y - e[1].y * e[2].x);
  assert.equal(det, -1, 'Elite axes are a reflection of a right-handed frame');
  for (const { position } of Object.values(FIXTURES)) {
    assert.deepEqual(iauGalacticToElite(eliteToIauGalactic(position)), position);
    const iau = eliteToIauGalactic(position);
    assert.ok(Math.abs(Math.hypot(iau.x, iau.y, iau.z) - Math.hypot(position.x, position.y, position.z)) < 1e-9);
  }
  // +y is the north Galactic pole, +z toward l = 0, +x toward l = 270.
  assert.equal(longitudeLatitude(eliteToIauGalactic({ x: 0, y: 1, z: 0 }))!.latitudeDeg, 90);
  assert.equal(longitudeLatitude(eliteToIauGalactic({ x: 0, y: 0, z: 1 }))!.longitudeDeg, 0);
  assert.equal(longitudeLatitude(eliteToIauGalactic({ x: 1, y: 0, z: 0 }))!.longitudeDeg, 270);
  for (const [l, b] of [[0, 0], [90, 10], [181.5, -45], [359.9, 89]]) {
    const back = longitudeLatitude(directionFromLongitudeLatitude(l, b))!;
    assert.ok(Math.abs(dLon(back.longitudeDeg, l)) < 1e-9 && Math.abs(back.latitudeDeg - b) < 1e-9);
  }
});

test('core direction and distance are consistent from widely separated locations', () => {
  const expectations: Array<{
    key: keyof typeof FIXTURES; distance: number; l: number; b: number; height: number;
  }> = [
    // Sol: the canonical view.
    { key: 'sol', distance: 25899.99, l: 359.9442, b: -0.0462, height: 0 },
    // Colonia, ~11,370 ly from the core, core toward l ~302.
    { key: 'colonia', distance: 11367.20, l: 302.518, b: 4.487, height: -910.28125 },
    // Beagle Point: beyond the core; the core is BEHIND relative to Sol's view.
    { key: 'beaglePoint', distance: 39386.35, l: 181.654, b: 0.165, height: -134.21875 },
    // Anticentre outskirts: core straight ahead, ~41,840 ly away.
    { key: 'hypuaeEuq', distance: 41840.13, l: 359.9995, b: -0.0054, height: -16.96875 },
    // Off-plane, ~5,300 ly up: the core appears well BELOW the horizon.
    { key: 'hip58832', distance: 27538.42, l: 359.710, b: -11.181, height: 5319.21875 }
  ];
  // Expected values were computed independently (Python, outside this module).
  for (const item of expectations) {
    const position = FIXTURES[item.key].position;
    const core = coreDirectionFrom(position);
    assert.ok(Math.abs(core.distanceLy - item.distance) < 0.01, `${item.key} distance ${core.distanceLy}`);
    assert.ok(Math.abs(dLon(core.apparentLongitudeDeg!, item.l)) < 0.001, `${item.key} l ${core.apparentLongitudeDeg}`);
    assert.ok(Math.abs(core.apparentLatitudeDeg! - item.b) < 0.001, `${item.key} b ${core.apparentLatitudeDeg}`);
    assert.equal(core.heightAboveReferencePlaneLy, item.height);
    assert.equal(core.heightRelativeToCoreLy, item.height - SAGITTARIUS_A_STAR_POSITION.y);
    // Walking `distance` along the unit direction lands exactly on the core.
    const d = core.eliteDirection!;
    assert.ok(Math.abs(Math.hypot(d.x, d.y, d.z) - 1) < 1e-12);
    const landed = { x: position.x + d.x * core.distanceLy, y: position.y + d.y * core.distanceLy,
      z: position.z + d.z * core.distanceLy };
    assert.ok(distanceLy(landed, SAGITTARIUS_A_STAR_POSITION) < 1e-6, item.key);
    assert.equal(core.distanceLy, distanceLy(position, SAGITTARIUS_A_STAR_POSITION));
  }
  const fromSol = coreDirectionFrom(FIXTURES.sol.position);
  const fromBeagle = coreDirectionFrom(FIXTURES.beaglePoint.position);
  const fromHip = coreDirectionFrom(FIXTURES.hip58832.position);
  const fromColonia = coreDirectionFrom(FIXTURES.colonia.position);
  // The apparent core direction genuinely changes with location.
  assert.ok(coreDirectionSeparationDeg(fromSol, fromBeagle)! > 178);
  assert.ok(Math.abs(coreDirectionSeparationDeg(fromSol, fromHip)! - 11.2) < 0.2);
  assert.ok(Math.abs(coreDirectionSeparationDeg(fromSol, fromColonia)! - 57.7) < 0.3);
  assert.ok(fromBeagle.eliteDirection!.z < -0.99 && fromSol.eliteDirection!.z > 0.99);
  assert.ok(fromHip.eliteDirection!.y < -0.19);
});

test('near the core the distance stays exact and the direction is withheld only at the core itself', () => {
  const anchorage = coreDirectionFrom(FIXTURES.explorersAnchorage.position);
  assert.ok(Math.abs(anchorage.distanceLy - 3.6575) < 0.001, `${anchorage.distanceLy}`);
  assert.ok(anchorage.distanceLy > CORE_DIRECTION_MIN_DISTANCE_LY);
  // Anchorage sits on the +x side of Sgr A*, so the core lies toward -x.
  assert.ok(anchorage.eliteDirection!.x < -0.9);
  const atCore = coreDirectionFrom(SAGITTARIUS_A_STAR_POSITION);
  assert.equal(atCore.distanceLy, 0);
  assert.equal(atCore.eliteDirection, null);
  assert.equal(atCore.apparentLongitudeDeg, null);
  assert.equal(coreDirectionSeparationDeg(atCore, anchorage), null);
});

const record = (position: EliteGalacticVector, overrides: Partial<GalacticPositionRecord> = {}): GalacticPositionRecord => ({
  ...position, sourceEvent: 'FSDJump', observedAt: '2026-11-19T01:10:00Z',
  journalFile: 'Journal.2026-11-19T010000.01.log', conflictDetected: false, ...overrides
});

test('journal records become a known context with provenance; absence stays explicitly unknown', () => {
  const known = galacticContextFor({ address: FIXTURES.colonia.address, galacticPosition: record(FIXTURES.colonia.position) });
  assert.equal(known.status, 'known');
  if (known.status !== 'known') return;
  assert.equal(known.frameVersion, GALACTIC_FRAME_VERSION);
  assert.equal(known.address, '3238296097059');
  assert.deepEqual(known.position, FIXTURES.colonia.position);
  assert.equal(known.provenance.sourceEvent, 'FSDJump');
  assert.equal(known.provenance.journalFile, 'Journal.2026-11-19T010000.01.log');
  assert.ok(Math.abs(known.core.distanceLy - 11367.2) < 0.2);

  // Exact 64-bit decimal addresses pass through untouched.
  const high = galacticContextFor({ address: '18446744073709551610', galacticPosition: null });
  assert.deepEqual(high, { status: 'unknown', frameVersion: 1, address: '18446744073709551610', reason: 'not-recorded' });

  // Synthetic demos have no recorded StarPos and must never be located.
  assert.equal(galacticContextFor(DEMO_SYSTEM).status, 'unknown');

  // Never derived from names or addresses: Sgr A*'s own address and name
  // without a journal record are still unknown.
  const named = galacticContextFor({ address: SAGITTARIUS_A_STAR_SYSTEM_ADDRESS, galacticPosition: undefined });
  assert.equal(named.status, 'unknown');

  for (const bad of [
    record({ x: Number.NaN, y: 0, z: 0 }),
    record({ x: 0, y: Number.POSITIVE_INFINITY, z: 0 }),
    record({ x: 0, y: 0, z: 1e9 }),
    { ...record(FIXTURES.sol.position), x: '0' as unknown as number },
    { ...record(FIXTURES.sol.position), conflictDetected: undefined as unknown as boolean }
  ]) {
    const result = galacticContextFor({ address: '1', galacticPosition: bad });
    assert.deepEqual(result, { status: 'unknown', frameVersion: 1, address: '1', reason: 'invalid-record' });
  }
  // A conflict flag is carried through (data kept, disagreement disclosed).
  const conflicted = galacticContextFor({ address: '2', galacticPosition: record(FIXTURES.sol.position, { conflictDetected: true }) });
  assert.ok(conflicted.status === 'known' && conflicted.provenance.conflictDetected);
});
