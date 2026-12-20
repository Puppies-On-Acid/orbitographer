/**
 * Deterministic identity hashing and pseudo-random sequences for illustrative
 * structure (ring and belt profiles, nebula volumes and interiors, the
 * Galactic star field, surface appearance seeds).
 *
 * Every procedural detail that is NOT recorded in a journal must still be
 * stable: the same body, ring, belt or nebula must look the same in every
 * session, on every machine and after every scene rebuild. So seeds are
 * derived from exact identities (decimal-TEXT SystemAddress, BodyID, names)
 * plus a recipe/version tag, never from `Math.random`, time or memory
 * addresses.
 *
 * CHANGING EITHER ALGORITHM RESHUFFLES EVERY APPROVED ILLUSTRATIVE LOOK. To
 * change an appearance, bump the owning module's recipe/version constant (which
 * is part of the hashed text) instead. `tests/seededRandom.test.ts` pins
 * reference vectors and real call-site seeds.
 */

/**
 * 32-bit FNV-1a over the string's UTF-16 code units (offset basis 2166136261,
 * prime 16777619). For ASCII text this equals byte-wise FNV-1a. Returns an
 * unsigned 32-bit integer; callers apply their own documented post-processing
 * (e.g. a non-zero fallback or a modulo).
 */
export function fnv1a32(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619) >>> 0;
  return h;
}

/**
 * Mulberry32 generator: a fast 32-bit PRNG returning floats in [0, 1).
 * Statistical quality is ample for illustrative placement; it is not
 * cryptographic. The seed is taken as an unsigned 32-bit integer.
 */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Mulberry32's additive constant (shared with GPU ports, which must not restate it). */
export const MULBERRY32_INCREMENT = 0x6d2b79f5;

/**
 * One Mulberry32 step on an arbitrary 32-bit seed, returning the raw unsigned output
 * (`mulberry32(seed)() === mulberry32Bits(seed) / 2^32`). Used as a stateless hash by the
 * procedural photosphere, whose GLSL twin is built from MULBERRY32_INCREMENT.
 */
export function mulberry32Bits(seed: number): number {
  let t = (seed + MULBERRY32_INCREMENT) >>> 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return (t ^ (t >>> 14)) >>> 0;
}
