import { discCoveredFraction } from './eclipses.ts';

export interface Measurement {
  label: string;
  value: number;
  unit: string;
  provenance: 'recorded' | 'derived' | 'modeled';
}

export interface Participant {
  bodyId: number;
  role: string;
}

export interface EclipseOverlap {
  sourceId: number;
  occluderId: number;
  sourceRadiusRad: number;
  occluderRadiusRad: number;
  separationRad: number;
}

export interface EclipseSample {
  utcMs: number;
  observerId: number;
  starIds: number[];
  overlaps: EclipseOverlap[];
  stepSeconds: number;
}

export interface DiscoveryEvidence {
  measurements?: Measurement[];
  participants?: Participant[];
  pair?: [number, number];
  note?: string;
  eclipse?: EclipseSample;
}

export function estimateEclipseCoverage(overlap: EclipseOverlap): number {
  const { sourceRadiusRad: a, occluderRadiusRad: b, separationRad: d } = overlap;
  return discCoveredFraction(b / a, d / a, (d - b) / a);
}

export function formatDiscoveryMeasurement(value: number, unit: string): string {
  const magnitude = Math.abs(value);
  const number = magnitude !== 0 && (magnitude < 0.0001 || magnitude >= 1e9)
    ? value.toExponential(3)
    : value.toLocaleString('en-US', { maximumFractionDigits: 4 });
  return number + (unit && !['°', '%', '×'].includes(unit) ? ' ' : '') + unit;
}
