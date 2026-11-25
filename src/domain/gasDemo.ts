import { GAS_REVIEW_CASES } from './gasReviewCatalog.ts';
import type { BodyRecord, RawScan, SystemSnapshot } from './types.ts';

/**
 * Pre-M6 gas-giant refinement: a clearly SYNTHETIC in-app review system with
 * every gas-giant family (the shared `GAS_REVIEW_CASES`, including the
 * missing-data control) plus within-family contrasts that differ ONLY in one
 * recorded field, so the journal-driven variety can be judged side by side:
 *   - Class I: fast vs slow (tidally locked) rotation  -> band scale;
 *   - Class III: low vs high surface gravity           -> gas-column limb layer;
 *   - Class II: cold vs warm end of the class          -> colour tone.
 * Never journal data or a catalog entry; exact decimal-text address.
 * Recorded temperatures are per-family examples and are NOT consistent with
 * the orbital distances (a review layout, not a physical system).
 */
export const GAS_DEMO_ADDRESS = '9007199254755999';
export const GAS_DEMO_NAME = 'Banded Choir · DEMO';
const LABEL = 'Banded Choir';
const EPOCH = '2026-11-21T00:00:00Z';
const AU = 149_597_870_700, GM_SUN = 1.32712440018e20;

/** Contrast pairs: [label, base case label, override]. */
const CONTRASTS: readonly (readonly [string, string, RawScan])[] = [
  ['Class I · fast rotation (10 h)', 'Class I', { RotationPeriod: 36000 }],
  ['Class I · tidally locked (40 d)', 'Class I', { RotationPeriod: 3.456e6, TidalLock: true }],
  ['Class III · high gravity', 'Class III - indigo', { SurfaceGravity: 180 }],
  ['Class II · warm end (245 K)', 'Class II', { SurfaceTemperature: 245 }]
];

export function bandedChoirDemo(): SystemSnapshot {
  const bodies: BodyRecord[] = [];
  bodies.push({ id: 0, name: LABEL + ' A', kind: 'Star', scan: { timestamp: EPOCH, BodyID: 0, StarSystem: LABEL, SystemAddress: GAS_DEMO_ADDRESS,
    StarType: 'G', Subclass: 2, Luminosity: 'V', StellarMass: 1, Radius: 695_700_000, SurfaceTemperature: 5772, RotationPeriod: 2.2e6, AxialTilt: 0.1, Age_MY: 4600 } });
  // Each contrast orbits just outside its base case (similar starlight), so a
  // side-by-side difference comes from the changed recorded field.
  const slot = (label: string) => GAS_REVIEW_CASES.findIndex(c => c.label === label);
  const entries: { label: string; scan: RawScan; axis: number }[] = [
    ...GAS_REVIEW_CASES.map((c, i) => ({ ...c, axis: 0.35 * AU * 1.32 ** i })),
    ...CONTRASTS.map(([label, base, override], k) => ({ label, scan: { ...GAS_REVIEW_CASES[slot(base)].scan, ...override },
      axis: 0.35 * AU * 1.32 ** slot(base) * (1.06 + 0.04 * k) }))
  ];
  entries.forEach(({ label, scan, axis }, index) => {
    const id = index + 1;
    const fields: RawScan = {
      Radius: 6.9e7, ...scan, timestamp: EPOCH, BodyID: id, StarSystem: LABEL, SystemAddress: GAS_DEMO_ADDRESS,
      Atmosphere: '', Landable: false, TidalLock: scan.TidalLock ?? false, AxialTilt: label === 'Class I' ? 0.45 : (index % 5) * 0.06,
      Parents: [{ Star: 0 }], SemiMajorAxis: axis, OrbitalPeriod: 2 * Math.PI * Math.sqrt(axis ** 3 / GM_SUN),
      Eccentricity: 0.02, OrbitalInclination: (index * 3) % 7, Periapsis: (index * 41) % 360, AscendingNode: (index * 67) % 360, MeanAnomaly: (index * 97) % 360
    };
    // One ringed giant: ring shadows must reach both the cloud deck and the column layer.
    if (label === 'Class I') fields.Rings = [{ Name: LABEL + ' 1 A Ring', RingClass: 'eRingClass_Icy', InnerRad: 7.0e7, OuterRad: 1.15e8, MassMT: 2.4e13 }];
    bodies.push({ id, name: LABEL + ' ' + id + ' (' + label + ')', kind: 'Planet', scan: fields });
  });
  return { address: GAS_DEMO_ADDRESS, name: GAS_DEMO_NAME, bodies };
}
