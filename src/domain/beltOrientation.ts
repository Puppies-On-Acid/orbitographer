import { numberField } from './types.ts';
import type { BodyTree, RawScan, Vector3 } from './types.ts';

export type BeltPlaneBasis = 'journal' | 'planetary-mean' | 'host-orbit' | 'reference-plane';

export interface BeltPlane {
  normal: Vector3;
  basis: BeltPlaneBasis;
  planetCount: number;
}

const TO_RAD = Math.PI / 180;
const REFERENCE_NORMAL: Vector3 = { x: 0, y: 0, z: 1 };

function dot(a: Vector3, b: Vector3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

/**
 * Unit normal in the same XYZ frame as kepler.ts' perifocal rotation.
 * An orbit with inclination zero occupies XY; its normal is +Z.
 * Angular elements here are journal degrees, not AxialTilt radians.
 */
export function orbitalPlaneNormal(inclinationDeg: number, ascendingNodeDeg: number): Vector3 {
  const inclination = inclinationDeg * TO_RAD;
  // Use the same Elite-to-astronomical conversion as kepler.ts, so a
  // placeholder belt stays parallel to its source host planet paths.
  const ascendingNode = -ascendingNodeDeg * TO_RAD;
  const sinInclination = Math.sin(inclination);
  return {
    x: Math.sin(ascendingNode) * sinInclination,
    y: -Math.cos(ascendingNode) * sinInclination,
    z: Math.cos(inclination)
  };
}

function recordedNormal(record: RawScan): Vector3 | null {
  const inclination = numberField(record, 'OrbitalInclination');
  const ascendingNode = numberField(record, 'AscendingNode');
  return inclination === null || ascendingNode === null
    ? null : orbitalPlaneNormal(inclination, ascendingNode);
}

/**
 * Estimate an undirected plane rather than averaging inclination angles.
 * A retrograde planet has the opposite angular-momentum vector but can still
 * occupy the very same plane, so flip opposed normals before averaging.
 */
function averagePlaneNormals(normals: Vector3[]): Vector3 | null {
  if (!normals.length) return null;
  // Choose the most representative input as sign reference; this limits the
  // influence of the input order when a system contains inclined outliers.
  let bestIndex = 0;
  let bestAgreement = -Infinity;
  for (let i = 0; i < normals.length; i++) {
    let agreement = 0;
    for (const other of normals) agreement += Math.abs(dot(normals[i], other));
    if (agreement > bestAgreement) {
      bestIndex = i;
      bestAgreement = agreement;
    }
  }
  const anchor = normals[bestIndex];
  const sum: Vector3 = { x: 0, y: 0, z: 0 };
  for (const normal of normals) {
    const sign = dot(anchor, normal) < 0 ? -1 : 1;
    sum.x += normal.x * sign;
    sum.y += normal.y * sign;
    sum.z += normal.z * sign;
  }
  const magnitude = Math.hypot(sum.x, sum.y, sum.z);
  if (magnitude < 1e-8) return null;
  return { x: sum.x / magnitude, y: sum.y / magnitude, z: sum.z / magnitude };
}

/**
 * Resolve a placeholder belt plane, never a measured belt orbit.
 * Prefer explicit angle fields if a future journal supplies both; otherwise
 * use direct planetary satellites of the host (not moons of those planets),
 * then host orbital orientation, then the zero-inclination XY reference.
 */
export function beltPlaneForHost(tree: BodyTree, hostId: number, belt?: RawScan): BeltPlane {
  const reported = belt ? recordedNormal(belt) : null;
  if (reported) return { normal: reported, basis: 'journal', planetCount: 0 };

  const host = tree.nodes.get(hostId);
  if (!host) return { normal: { ...REFERENCE_NORMAL }, basis: 'reference-plane', planetCount: 0 };

  const normals = host.children.flatMap(id => {
    const child = tree.nodes.get(id);
    if (!child || child.kind !== 'Planet' || child.inferred) return [];
    const normal = recordedNormal(child.scan);
    return normal ? [normal] : [];
  });
  const average = averagePlaneNormals(normals);
  if (average) return { normal: average, basis: 'planetary-mean', planetCount: normals.length };

  const hostOrbit = recordedNormal(host.scan);
  if (hostOrbit) return { normal: hostOrbit, basis: 'host-orbit', planetCount: 0 };
  return { normal: { ...REFERENCE_NORMAL }, basis: 'reference-plane', planetCount: 0 };
}

/** Explicitly disclose whether the belt's plane is recorded or inferred. */
export function beltPlaneDescription(plane: BeltPlane): string {
  switch (plane.basis) {
    case 'journal':
      return 'Direct orbital angles (unusual belt record)';
    case 'planetary-mean':
      return 'Estimated from ' + plane.planetCount +
        (plane.planetCount === 1 ? ' planet orbit' : ' planet orbits') +
        ' around the same host';
    case 'host-orbit':
      return 'Estimated from host orbital plane; no usable direct planet orbits';
    case 'reference-plane':
      return 'XY reference plane; no usable orbital orientation';
  }
}
