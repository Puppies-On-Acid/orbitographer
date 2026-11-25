import type { RawScan } from './types.ts';
import { numberField, textField } from './types.ts';

/** Journal fields are recorded facts, except `bolometricLuminositySolar`, which is
 * DERIVED: (R / 695,700,000 m)^2 * (T / 5772 K)^4, null when R or T is missing or
 * not positive. Mass, radius and temperature are kept only when positive; a
 * negative `rotationPeriodSec` means retrograde. A composite MK-like designation
 * is only assembled for ordinary O–M spectral codes with a valid subclass. */
export interface StellarScanFacts {
  starType: string | null;
  subclass: number | null;
  luminosityClass: string | null;
  spectralDesignation: string | null;
  massSolar: number | null;
  radiusMetres: number | null;
  temperatureK: number | null;
  absoluteMagnitude: number | null;
  ageMyr: number | null;
  rotationPeriodSec: number | null;
  axialTiltRad: number | null;
  bolometricLuminositySolar: number | null;
}
export interface StellarJournalIntake {
  timestamp: string | null;
  scanType: string | null;
  starSystem: string | null;
  bodyName: string | null;
  systemAddress: string | null;
  bodyId: number | null;
  facts: StellarScanFacts;
}

const SOLAR_RADIUS_METRES = 695_700_000;
const SOLAR_TEMPERATURE_K = 5772;
const U64_MAX = 18_446_744_073_709_551_615n;

function positive(scan: RawScan, key: string): number | null {
  const value = numberField(scan, key);
  return value !== null && value > 0 ? value : null;
}

/** Reuse for inspector, future stellar materials and private reference intake.
 * Luminosity is a journal luminosity CLASS (e.g. Va), not L/Lsun. */
export function stellarScanFacts(scan: RawScan): StellarScanFacts {
  const starType = textField(scan, 'StarType');
  const rawSubclass = numberField(scan, 'Subclass');
  const subclass = rawSubclass !== null && Number.isInteger(rawSubclass) &&
    rawSubclass >= 0 && rawSubclass <= 9 ? rawSubclass : null;
  const luminosityClass = textField(scan, 'Luminosity');
  const simpleType = starType?.trim().toUpperCase() ?? '';
  // Do not manufacture MK codes for white dwarfs, neutron stars, black
  // holes, Wolf–Rayet stars, or ED's special/giant StarType strings.
  const spectralDesignation = /^[OBAFGKM]$/.test(simpleType) && subclass !== null
    ? simpleType + subclass + (luminosityClass ?? '') : null;
  const radiusMetres = positive(scan, 'Radius');
  const temperatureK = positive(scan, 'SurfaceTemperature');
  const luminosity = radiusMetres !== null && temperatureK !== null
    ? (radiusMetres / SOLAR_RADIUS_METRES) ** 2 *
      (temperatureK / SOLAR_TEMPERATURE_K) ** 4 : null;
  return {
    starType, subclass, luminosityClass, spectralDesignation,
    massSolar: positive(scan, 'StellarMass'),
    radiusMetres, temperatureK,
    absoluteMagnitude: numberField(scan, 'AbsoluteMagnitude'),
    ageMyr: numberField(scan, 'Age_MY'),
    rotationPeriodSec: numberField(scan, 'RotationPeriod'),
    axialTiltRad: numberField(scan, 'AxialTilt'),
    bolometricLuminositySolar: luminosity !== null && Number.isFinite(luminosity)
      ? luminosity : null
  };
}

function exactAddress(value: unknown): string | null {
  const digits = typeof value === 'string' ? value :
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
      ? String(value) : null;
  if (digits === null || !/^(0|[1-9][0-9]*)$/.test(digits)) return null;
  return BigInt(digits) <= U64_MAX ? digits : null;
}

/** Read a single Scan object without inferring missing identity or subtype. */
export function stellarJournalIntake(event: unknown): StellarJournalIntake | null {
  if (!event || typeof event !== 'object' || Array.isArray(event)) return null;
  const row = event as RawScan;
  if (row.event !== 'Scan' || !textField(row, 'StarType')) return null;
  const id = numberField(row, 'BodyID');
  return {
    timestamp: textField(row, 'timestamp'),
    scanType: textField(row, 'ScanType'),
    starSystem: textField(row, 'StarSystem'),
    bodyName: textField(row, 'BodyName'),
    systemAddress: exactAddress(row.SystemAddress),
    bodyId: id !== null && Number.isSafeInteger(id) && id >= 0 ? id : null,
    facts: stellarScanFacts(row)
  };
}

/** Protect unquoted 64-bit journal SystemAddress from JSON.parse rounding.
 * Accepts one JSON Scan event; non-stellar events return null. */
export function parseStellarJournalLine(source: string): StellarJournalIntake | null {
  const safe = source.replace(
    /("SystemAddress"\s*:\s*)(0|[1-9][0-9]*)(?=\s*[,}])/g,
    (_match, prefix: string, digits: string) => prefix + '"' + digits + '"'
  );
  return stellarJournalIntake(JSON.parse(safe) as unknown);
}
