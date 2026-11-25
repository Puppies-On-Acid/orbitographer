import { textField } from './types.ts';
import type { BodyKind, RawScan } from './types.ts';

export type OrbitingBandKind = 'ring' | 'asteroidBelt' | 'unclassified';
export type OrbitingBand = Record<string, unknown>;

export interface OrbitingBands {
  rings: OrbitingBand[];
  asteroidBelts: OrbitingBand[];
  unclassified: OrbitingBand[];
}

/**
 * Frontier stores asteroid belts and genuine rings together in Scan.Rings.
 * RingClass describes their material, not the structure: the recorded Name
 * ('A Belt' versus 'A Ring') is the reliable discriminator.
 */
export function classifyOrbitingBand(band: OrbitingBand): OrbitingBandKind {
  const name = textField(band, 'Name')?.trim();
  if (!name) return 'unclassified';
  if (/\bBelt(?:\s+Cluster(?:\s+\d+)?)?$/i.test(name)) return 'asteroidBelt';
  if (/\bRing$/i.test(name)) return 'ring';
  return 'unclassified';
}

/** Preserve unlabelled source records; never invent a ring, even around a star. */
export function orbitingBands(scan: RawScan): OrbitingBands {
  const result: OrbitingBands = { rings: [], asteroidBelts: [], unclassified: [] };
  if (!Array.isArray(scan.Rings)) return result;

  for (const raw of scan.Rings) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const band = raw as OrbitingBand;
    switch (classifyOrbitingBand(band)) {
      case 'ring': result.rings.push(band); break;
      case 'asteroidBelt': result.asteroidBelts.push(band); break;
      default: result.unclassified.push(band);
    }
  }
  return result;
}

/** Belt-cluster Scan events have no StarType or PlanetClass of their own. */
export function isAsteroidBeltCluster(
  body: { kind: BodyKind; name: string }
): boolean {
  return body.kind === 'Unknown' && /\bBelt\s+Cluster(?:\s+\d+)?$/i.test(body.name);
}

/** Link a named Belt Cluster to its parent Scan.Rings belt, when available. */
export function beltNameForCluster(name: string): string | null {
  if (!/\bBelt\s+Cluster(?:\s+\d+)?$/i.test(name)) return null;
  return name.replace(/\s+Cluster(?:\s+\d+)?$/i, '').trim();
}
