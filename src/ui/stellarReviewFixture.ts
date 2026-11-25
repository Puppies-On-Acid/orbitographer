import { buildHierarchy } from '../domain/hierarchy.ts';
import { STELLAR_FIRST_PASS_FAMILIES } from '../domain/materialCatalog.ts';
import type { BodyRecord } from '../domain/types.ts';

/** DEV-only synthetic stress fixture, never inserted into the journal cache
 * or represented as companions of the eight observed stars. */
export function stellarReviewFixture(overlap = false) {
  const bodies: BodyRecord[] = [{ id: 0, name: 'Synthetic barycentre', kind: 'Barycentre', scan: {} }];
  STELLAR_FIRST_PASS_FAMILIES.forEach((family, index) => bodies.push({
    id: index + 1, name: 'Synthetic ' + family, kind: 'Star', scan: {
      StarType: family, Radius: family === 'N' ? 12000 : 695700000, SurfaceTemperature: [12519,9808,7085,5823,4930,2409,1273,8273001][index],
      RotationPeriod: 250000, Parents: [{ Null: 0 }], SemiMajorAxis: overlap ? 2e10 : 2e10 + index * 3e9,
      Eccentricity: 0, OrbitalInclination: 0, Periapsis: 0, AscendingNode: 0, OrbitalPeriod: 1e8,
      MeanAnomaly: overlap ? index * 0.2 : index * 45, timestamp: '2026-11-16T23:46:12Z'
    }
  }));
  return buildHierarchy({ address: overlap ? '900000000000000002' : '900000000000000001', name: 'Synthetic stellar QA', bodies });
}
