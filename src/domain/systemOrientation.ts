/**
 * M5 Package A: per-system orientation of the local orbital frame relative to
 * the Galaxy. DISPLAY ONLY.
 *
 * Orbitographer computes every orbit in a local right-handed frame whose XY
 * plane is the zero-inclination Kepler reference plane (normal +Z, see
 * kepler.ts). Elite journals do not record how that plane is oriented in the
 * Galaxy, so before M5 the orrery simply used the scene axes, which put every
 * system's reference plane perpendicular to the Galactic disk of the
 * location-aware sky (display convention IAU l0 +Z, l90 +X, north +Y; see
 * galacticSky.ts).
 *
 * This module returns ONE rigid rotation (unit quaternion) that maps local
 * orbital-frame vectors into that Galactic display frame:
 *
 * - **Sol** (SystemAddress 10477373803): the researched astronomical frame.
 *   Elite's Sol Scan elements are the standard heliocentric J2000 ecliptic
 *   elements (e.g. Mercury i 7.0 deg, node 48.331 deg, periapsis 29.124 deg;
 *   Earth node -11.261 deg, periapsis 114.208 deg = JPL longitude of
 *   perihelion 102.94 deg minus node), so the local reference plane is the
 *   J2000 mean ecliptic and local +X is the J2000 equinox. Chain:
 *   ecliptic -> ICRS/J2000 equatorial (IAU 1976 obliquity 84381.448", the
 *   value used by JPL Horizons for its J2000 ecliptic frame) -> IAU Galactic
 *   (Hipparcos ICRS->Galactic matrix, ESA 1997 Vol. 1 sec. 1.5.3) -> display.
 *   LIMITATION (documented, unresolved): kepler.ts applies the Canonn/Spansh
 *   sign convention (node and periapsis negated). For Sol's positive
 *   astronomical elements that mirrors the node/periapsis LONGITUDES of
 *   inclined orbits about the equinox axis; the reference plane, the equinox
 *   axis and the prograde sense of motion are unaffected. Journal phases do not
 *   reproduce JPL positions under either sign convention, so planet positions
 *   are not claimed. Kepler physics is deliberately unchanged here.
 * - **Every other system**: a stable ILLUSTRATIVE rotation drawn uniformly
 *   (Haar measure) over SO(3) with Shoemake's method, from a splitmix64
 *   stream seeded by the exact 64-bit SystemAddress parsed as a BigInt (never
 *   a JS number) plus a versioned domain constant. It never depends on
 *   Galactic position, journal fields, quality, time or session.
 * - A missing/malformed address returns the identity, labelled `unknown`.
 *
 * Physics never reads this module: Kepler positions, barycentres, physical
 * irradiance and collision forecasts stay in the local frame. The renderer
 * applies the rotation to the whole local hierarchy and to the display light
 * directions together, so every relative angle, distance and shading dot
 * product is preserved exactly.
 */

export const SYSTEM_ORIENTATION_VERSION = 1;
export const SOL_SYSTEM_ADDRESS = '10477373803';

export interface Quat { readonly x: number; readonly y: number; readonly z: number; readonly w: number }
export interface Vec3 { readonly x: number; readonly y: number; readonly z: number }

export type OrientationKind = 'sol-j2000-ecliptic' | 'illustrative' | 'unknown';

export interface SystemOrientation {
  readonly kind: OrientationKind;
  /** Local orbital frame -> Galactic display frame (unit, w >= 0). */
  readonly quaternion: Quat;
  readonly version: number;
  /** Short user-facing disclosure. */
  readonly disclosure: string;
}

/** J2000 obliquity of the ecliptic, IAU 1976 (JPL Horizons J2000 ecliptic). */
export const J2000_OBLIQUITY_ARCSEC = 84381.448;

/**
 * ICRS (J2000 equatorial) -> IAU Galactic, rows = Galactic X (l=0,b=0),
 * Y (l=90) and Z (north pole) in ICRS components. Hipparcos Catalogue,
 * ESA SP-1200 (1997) Vol. 1 sec. 1.5.3, matrix A_G (transposed).
 */
export const ICRS_TO_GALACTIC: readonly (readonly [number, number, number])[] = Object.freeze([
  Object.freeze([-0.0548755604162154, -0.8734370902348850, -0.4838350155487132] as const),
  Object.freeze([+0.4941094278755837, -0.4448296299600112, +0.7469822444972189] as const),
  Object.freeze([-0.8676661490190047, -0.1980763734312015, +0.4559837761750669] as const)
]);

type Mat3 = [[number, number, number], [number, number, number], [number, number, number]];

function multiply(a: Mat3, b: Mat3): Mat3 {
  const out = [[0, 0, 0], [0, 0, 0], [0, 0, 0]] as Mat3;
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++)
    out[i][j] = a[i][0] * b[0][j] + a[i][1] * b[1][j] + a[i][2] * b[2][j];
  return out;
}

/** Rotation matrix (columns = images of the local axes) -> unit quaternion, w >= 0. */
export function quaternionFromMatrix(m: Mat3): Quat {
  // The published 16-digit matrix is orthonormal to ~1e-12; canonical()
  // renormalises the resulting quaternion.
  const trace = m[0][0] + m[1][1] + m[2][2];
  let x: number, y: number, z: number, w: number;
  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1);
    w = 0.25 / s; x = (m[2][1] - m[1][2]) * s; y = (m[0][2] - m[2][0]) * s; z = (m[1][0] - m[0][1]) * s;
  } else if (m[0][0] > m[1][1] && m[0][0] > m[2][2]) {
    const s = 2 * Math.sqrt(1 + m[0][0] - m[1][1] - m[2][2]);
    w = (m[2][1] - m[1][2]) / s; x = 0.25 * s; y = (m[0][1] + m[1][0]) / s; z = (m[0][2] + m[2][0]) / s;
  } else if (m[1][1] > m[2][2]) {
    const s = 2 * Math.sqrt(1 + m[1][1] - m[0][0] - m[2][2]);
    w = (m[0][2] - m[2][0]) / s; x = (m[0][1] + m[1][0]) / s; y = 0.25 * s; z = (m[1][2] + m[2][1]) / s;
  } else {
    const s = 2 * Math.sqrt(1 + m[2][2] - m[0][0] - m[1][1]);
    w = (m[1][0] - m[0][1]) / s; x = (m[0][2] + m[2][0]) / s; y = (m[1][2] + m[2][1]) / s; z = 0.25 * s;
  }
  return canonical({ x, y, z, w });
}

function canonical(q: Quat): Quat {
  const n = Math.hypot(q.x, q.y, q.z, q.w);
  const sign = q.w < 0 ? -1 : 1;
  // `+ 0` normalises a negative zero for stable fixtures.
  return { x: sign * q.x / n + 0, y: sign * q.y / n + 0, z: sign * q.z / n + 0, w: sign * q.w / n + 0 };
}

/** Rotate a vector by a unit quaternion (v' = q v q*). */
export function rotateVector(q: Quat, v: Vec3): Vec3 {
  const tx = 2 * (q.y * v.z - q.z * v.y), ty = 2 * (q.z * v.x - q.x * v.z), tz = 2 * (q.x * v.y - q.y * v.x);
  return {
    x: v.x + q.w * tx + (q.y * tz - q.z * ty),
    y: v.y + q.w * ty + (q.z * tx - q.x * tz),
    z: v.z + q.w * tz + (q.x * ty - q.y * tx)
  };
}

export function conjugate(q: Quat): Quat { return { x: -q.x, y: -q.y, z: -q.z, w: q.w }; }

/** J2000 ecliptic -> ICRS: columns = ecliptic X/Y/Z axes in equatorial components. */
export function eclipticToIcrsMatrix(): Mat3 {
  const e = J2000_OBLIQUITY_ARCSEC / 3600 * Math.PI / 180;
  return [[1, 0, 0], [0, Math.cos(e), -Math.sin(e)], [0, Math.sin(e), Math.cos(e)]];
}

/** IAU Galactic (X l0, Y l90, Z north) -> display (galacticSky.ts iauToDisplay). */
const GALACTIC_TO_DISPLAY: Mat3 = [[0, 1, 0], [0, 0, 1], [1, 0, 0]];

/** Sol: local (J2000 ecliptic) -> Galactic display frame. */
export function solOrientationMatrix(): Mat3 {
  const galactic = ICRS_TO_GALACTIC.map(row => [...row]) as Mat3;
  return multiply(GALACTIC_TO_DISPLAY, multiply(galactic, eclipticToIcrsMatrix()));
}

const MASK64 = (1n << 64n) - 1n;
/** Domain separation for orientation seeds ("ORBT-ORI" ASCII) and version. */
const ORIENTATION_DOMAIN = 0x4f5242542d4f5249n;

/** Parse an exact unsigned 64-bit decimal SystemAddress, or null. */
export function parseSystemAddress(address: string): bigint | null {
  if (typeof address !== 'string' || !/^(0|[1-9][0-9]{0,19})$/.test(address)) return null;
  const value = BigInt(address);
  return value <= MASK64 ? value : null;
}

/** splitmix64 (Steele, Lea & Flood 2014): returns [next state, output]. */
function splitmix64(state: bigint): [bigint, bigint] {
  const next = (state + 0x9e3779b97f4a7c15n) & MASK64;
  let z = next;
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK64;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK64;
  return [next, z ^ (z >> 31n)];
}

/** Three independent uniforms in [0, 1) (53-bit) from the exact address. */
export function orientationUniforms(address: bigint, version = SYSTEM_ORIENTATION_VERSION): [number, number, number] {
  let state = (address ^ ORIENTATION_DOMAIN ^ (BigInt(version) << 56n)) & MASK64;
  const out: number[] = [];
  for (let i = 0; i < 3; i++) {
    const [next, value] = splitmix64(state);
    state = next;
    out.push(Number(value >> 11n) / 2 ** 53);
  }
  return out as [number, number, number];
}

/** Shoemake (1992) uniform random rotation from three uniforms. */
export function uniformQuaternion(u1: number, u2: number, u3: number): Quat {
  const a = Math.sqrt(1 - u1), b = Math.sqrt(u1);
  const t2 = 2 * Math.PI * u2, t3 = 2 * Math.PI * u3;
  return canonical({ x: a * Math.sin(t2), y: a * Math.cos(t2), z: b * Math.sin(t3), w: b * Math.cos(t3) });
}

const IDENTITY: Quat = Object.freeze({ x: 0, y: 0, z: 0, w: 1 });
let solCache: Quat | null = null;

/** The display orientation of one system's local orbital frame. */
export function systemOrientation(address: string): SystemOrientation {
  const exact = parseSystemAddress(address);
  if (exact === null) {
    return { kind: 'unknown', quaternion: IDENTITY, version: SYSTEM_ORIENTATION_VERSION,
      disclosure: 'Orbital plane orientation unknown (no valid SystemAddress); scene axes used.' };
  }
  if (address === SOL_SYSTEM_ADDRESS) {
    solCache ??= quaternionFromMatrix(solOrientationMatrix());
    return { kind: 'sol-j2000-ecliptic', quaternion: solCache, version: SYSTEM_ORIENTATION_VERSION,
      disclosure: 'Sol orbital plane: researched J2000 ecliptic orientation in the Galaxy.' };
  }
  const [u1, u2, u3] = orientationUniforms(exact);
  return { kind: 'illustrative', quaternion: uniformQuaternion(u1, u2, u3), version: SYSTEM_ORIENTATION_VERSION,
    disclosure: 'Orbital plane orientation in the Galaxy is illustrative (stable per system; not recorded in journals).' };
}

/** World-space normal of the system's reference orbital plane. */
export function referencePlaneNormal(orientation: SystemOrientation): Vec3 {
  return rotateVector(orientation.quaternion, { x: 0, y: 0, z: 1 });
}
