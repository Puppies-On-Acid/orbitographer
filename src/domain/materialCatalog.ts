import type { Appearance, MaterialFamily } from './appearance.ts';
import {
  PLANET_VARIANT_IDS, RESERVED_PLANET_IDS, STELLAR_IMAGE_IDS
} from './appearance.ts';
import { numberField, textField } from './types.ts';
import type { BodyRecord } from './types.ts';
import { fnv1a32 } from './seededRandom.ts';

/**
 * M3 first-pass catalog. EDDiscovery IDs are classification REFERENCES ONLY;
 * every image path points to artwork authored for Orbitographer.
 *
 * This maps all reference IDs to a *shared family material*, not 239 unique
 * finished textures. Reserved references remain reserved until source rules
 * and their intended use have been reviewed in the later M5 coverage pass.
 */
export const MATERIAL_CATALOG_VERSION = 'm3-foundation-1';

// Version only the new art; changing the foundation seed would reshuffle the
// already reviewed terrestrial/gas variations. This is part of this catalog.
export const STELLAR_MATERIAL_VERSION = MATERIAL_CATALOG_VERSION + ':stellar-3';
export const STELLAR_FIRST_PASS_FAMILIES = ['B', 'A', 'F', 'G', 'K', 'M', 'T', 'N'] as const;
/** Families backed by a curated owner-observed journal Scan in the private atlas. */
export const STELLAR_SUPPORTED_FAMILIES = [...STELLAR_FIRST_PASS_FAMILIES, 'L', 'Y'] as const;
/** M3 Priority 3 batch 2. Exact journal literals; no owner-observed Scan yet,
 * so review uses explicitly labelled synthetic fixtures only. */
export const STELLAR_BATCH2_FAMILIES = ['TTS', 'AeBe', 'H', 'SupermassiveBlackHole'] as const;
/** M3 Priority 3 batch 3: exact S-type, Carbon and Wolf–Rayet literals.
 * No owner-observed Scan exists; review uses labelled synthetic fixtures. */
export const STELLAR_BATCH3_FAMILIES = ['MS', 'S', 'CS', 'C', 'CN', 'CJ', 'CH', 'CHd', 'W', 'WN', 'WNC', 'WC', 'WO'] as const;
/** M3 Priority 3 batch 4: exact hot/intermediate supergiant literals
 * (A/B blue-white, F white). No owner-observed Scan exists; review uses
 * labelled synthetic fixtures and the synthetic demo gallery. */
export const STELLAR_BATCH4_FAMILIES = ['A_BlueWhiteSuperGiant', 'B_BlueWhiteSuperGiant', 'F_WhiteSuperGiant'] as const;
/** M3 Priority 3 batch 5: exact cool evolved giant literals (K orange giant,
 * M red giant, M red supergiant). No owner-observed Scan exists; review uses
 * labelled synthetic fixtures and the synthetic demo gallery. */
export const STELLAR_BATCH5_FAMILIES = ['K_OrangeGiant', 'M_RedGiant', 'M_RedSuperGiant'] as const;
/** M3 Priority 3 batch 6: the ordinary O class and the fifteen exact Elite
 * white-dwarf literals. No owner-observed Scan exists; review uses labelled
 * synthetic fixtures and the synthetic demo gallery. */
export const STELLAR_BATCH6_FAMILIES = ['O', 'D', 'DA', 'DAB', 'DAO', 'DAZ', 'DAV', 'DB', 'DBZ', 'DBV', 'DO', 'DOV', 'DQ', 'DC', 'DCV', 'DX'] as const;
export const STELLAR_RENDERED_FAMILIES = [...STELLAR_SUPPORTED_FAMILIES, ...STELLAR_BATCH2_FAMILIES, ...STELLAR_BATCH3_FAMILIES, ...STELLAR_BATCH4_FAMILIES, ...STELLAR_BATCH5_FAMILIES, ...STELLAR_BATCH6_FAMILIES] as const;
export type StellarFamily = typeof STELLAR_RENDERED_FAMILIES[number];
export const BLACK_HOLE_FAMILIES: readonly StellarFamily[] = ['H', 'SupermassiveBlackHole'];
/** Whole-literal journal match. The journal spells `SupermassiveBlackHole`;
 * EDDiscovery's image ID spells `SuperMassiveBlackHole`. Case is not a type. */
export function isBlackHoleStarType(starType: string | null | undefined): boolean {
  const code = typeof starType === 'string' ? starType.trim().toUpperCase() : '';
  return code === 'H' || code === 'SUPERMASSIVEBLACKHOLE';
}
export const YOUNG_STAR_FAMILIES: readonly StellarFamily[] = ['TTS', 'AeBe'];
export const S_TYPE_FAMILIES: readonly StellarFamily[] = ['MS', 'S'];
export const CARBON_FAMILIES: readonly StellarFamily[] = ['CS', 'C', 'CN', 'CJ', 'CH', 'CHd'];
export const WOLF_RAYET_FAMILIES: readonly StellarFamily[] = ['W', 'WN', 'WNC', 'WC', 'WO'];
export const SUPERGIANT_FAMILIES: readonly StellarFamily[] = STELLAR_BATCH4_FAMILIES;
export const COOL_GIANT_FAMILIES: readonly StellarFamily[] = STELLAR_BATCH5_FAMILIES;
export const O_STAR_FAMILIES: readonly StellarFamily[] = ['O'];
export const WHITE_DWARF_FAMILIES: readonly StellarFamily[] = STELLAR_BATCH6_FAMILIES.filter(f => f !== 'O');
export interface StellarProfile {
  scale: number;
  contrast: number;
  network: number;
  limb: number;
  color: number;
  glow: number;
}
/** Original morphology, not sampled/traced game artwork or physical measurements. */
export const STELLAR_PROFILES: Readonly<Record<StellarFamily, StellarProfile>> = {
  B: { scale: 92, contrast: 0.16, network: 0.07, limb: 0.30, color: 0xd6edff, glow: 0.12 },
  A: { scale: 125, contrast: 0.20, network: 0.09, limb: 0.36, color: 0xedf5ff, glow: 0.10 },
  F: { scale: 144, contrast: 0.23, network: 0.08, limb: 0.43, color: 0xfff3df, glow: 0.09 },
  G: { scale: 108, contrast: 0.36, network: 0.22, limb: 0.51, color: 0xffe6ae, glow: 0.09 },
  K: { scale: 130, contrast: 0.43, network: 0.32, limb: 0.55, color: 0xffd478, glow: 0.08 },
  M: { scale: 76, contrast: 0.52, network: 0.48, limb: 0.50, color: 0xff702e, glow: 0.065 },
  L: { scale: 18, contrast: 0.6, network: 0, limb: 0.5, color: 0xc77a49, glow: 0 },
  Y: { scale: 12, contrast: 0.3, network: 0, limb: 0.5, color: 0x8d7966, glow: 0 },
  T: { scale: 25, contrast: 0.55, network: 0.20, limb: 0.50, color: 0x9f7658, glow: 0 },
  N: { scale: 0, contrast: 0, network: 0, limb: 0.12, color: 0xc5e6ff, glow: 0.18 },
  // Young pre-main-sequence stars: TTS is a cool active spotted photosphere;
  // AeBe is a hotter, deliberately restrained radiative surface.
  TTS: { scale: 84, contrast: 0.46, network: 0.30, limb: 0.58, color: 0xff7a30, glow: 0.08 },
  AeBe: { scale: 132, contrast: 0.2, network: 0.05, limb: 0.4, color: 0xdce8ff, glow: 0.11 },
  // Black holes have no photosphere; these entries exist only for type safety.
  H: { scale: 0, contrast: 0, network: 0, limb: 0, color: 0x000000, glow: 0 },
  SupermassiveBlackHole: { scale: 0, contrast: 0, network: 0, limb: 0, color: 0x000000, glow: 0 },
  // Cool S-type giants: few huge convective cells under oxide molecular
  // opacity. MS sits nearer an M giant (deeper TiO-like patches); S is a
  // slightly warmer bronze-amber with ZrO-inspired softer absorption.
  MS: { scale: 4.2, contrast: 0.5, network: 0.2, limb: 0.64, color: 0xff7440, glow: 0.05 },
  S: { scale: 3.6, contrast: 0.44, network: 0.15, limb: 0.6, color: 0xee8a4c, glow: 0.05 },
  // Carbon stars: C2/CN molecular opacity suppresses blue-green light, giving
  // deep ruby/copper cool giants (not 'carbon flames'). CS is transitional
  // toward S; CN deepest; CJ a distinct 13C-rich variant; CH a smaller,
  // warmer metal-poor giant; CHd a warmer hydrogen-deficient star. These are
  // artistic profiles; temperature/radius come from the journal when present.
  CS: { scale: 3.8, contrast: 0.46, network: 0.15, limb: 0.62, color: 0xff6634, glow: 0.05 },
  C: { scale: 3.4, contrast: 0.5, network: 0.12, limb: 0.66, color: 0xff522a, glow: 0.05 },
  CN: { scale: 3.0, contrast: 0.54, network: 0.1, limb: 0.7, color: 0xf04224, glow: 0.05 },
  CJ: { scale: 3.2, contrast: 0.5, network: 0.12, limb: 0.68, color: 0xf44e2e, glow: 0.05 },
  CH: { scale: 7.5, contrast: 0.4, network: 0.2, limb: 0.58, color: 0xff9a58, glow: 0.06 },
  CHd: { scale: 6, contrast: 0.3, network: 0.12, limb: 0.5, color: 0xffc488, glow: 0.07 },
  // Wolf–Rayet: very hot optically thick wind / pseudo-photosphere. Smooth,
  // bright, finely clumped wind base; no convective granulation. Colour is
  // led by the recorded temperature; subtype changes texture, not neon hues.
  W: { scale: 0, contrast: 0.16, network: 0.05, limb: 0.4, color: 0xd8e4ff, glow: 0.12 },
  WN: { scale: 0, contrast: 0.18, network: 0.06, limb: 0.4, color: 0xd2deff, glow: 0.12 },
  WNC: { scale: 0, contrast: 0.17, network: 0.06, limb: 0.4, color: 0xd6e0ff, glow: 0.12 },
  WC: { scale: 0, contrast: 0.17, network: 0.05, limb: 0.42, color: 0xe0e8ff, glow: 0.12 },
  WO: { scale: 0, contrast: 0.13, network: 0.04, limb: 0.38, color: 0xccd8ff, glow: 0.13 },
  // Hot/intermediate supergiants: extended, low-gravity atmospheres with a
  // softer limb than the dwarfs. A: smooth broad brightness under stratified
  // veils; B: hot radiative surface with soft macroturbulent patches; F:
  // ivory with subdued, very large convective cells (`scale` = cells per
  // radius). Colour is led by the recorded temperature where present.
  A_BlueWhiteSuperGiant: { scale: 0, contrast: 0.12, network: 0.05, limb: 0.3, color: 0xe8efff, glow: 0.1 },
  B_BlueWhiteSuperGiant: { scale: 0, contrast: 0.1, network: 0.04, limb: 0.24, color: 0xc8d8ff, glow: 0.12 },
  F_WhiteSuperGiant: { scale: 6, contrast: 0.18, network: 0.08, limb: 0.4, color: 0xffe3c0, glow: 0.09 },
  // Cool evolved giants: low-gravity convective envelopes with far fewer,
  // larger cells than the K/M dwarfs (`scale` = cells per radius) and
  // stronger limb darkening. K giant: golden-orange, medium/coarse irregular
  // cells; M giant: deep red-orange soft islands under broad oxygen-rich
  // molecular opacity; red supergiant: a handful of enormous asymmetric
  // structures. Colour is led by the recorded temperature where present.
  K_OrangeGiant: { scale: 16, contrast: 0.3, network: 0.14, limb: 0.62, color: 0xffa04c, glow: 0.07 },
  M_RedGiant: { scale: 5.5, contrast: 0.34, network: 0.3, limb: 0.66, color: 0xff6430, glow: 0.06 },
  M_RedSuperGiant: { scale: 1.5, contrast: 0.4, network: 0.36, limb: 0.6, color: 0xe03a26, glow: 0.06 },
  // O: very hot radiative atmosphere, blue-white to nearly white, soft limb.
  O: { scale: 0, contrast: 0.1, network: 0.04, limb: 0.3, color: 0xd2deff, glow: 0.12 },
  // White dwarfs: compact high-gravity photospheres, very smooth, with a
  // crisper limb than giants. Near-neutral base colours; the recorded
  // temperature leads (see stellarAppearance.ts). Not suffix colour identities.
  D: { scale: 0, contrast: 0.05, network: 0, limb: 0.45, color: 0xf2f4f8, glow: 0.05 },
  DA: { scale: 0, contrast: 0.05, network: 0, limb: 0.45, color: 0xf2f5ff, glow: 0.05 },
  DAB: { scale: 0, contrast: 0.05, network: 0, limb: 0.45, color: 0xf2f5fd, glow: 0.05 },
  DAO: { scale: 0, contrast: 0.05, network: 0, limb: 0.45, color: 0xedf2ff, glow: 0.05 },
  DAZ: { scale: 0, contrast: 0.05, network: 0, limb: 0.45, color: 0xf3f5fc, glow: 0.05 },
  DAV: { scale: 0, contrast: 0.05, network: 0, limb: 0.45, color: 0xf2f5ff, glow: 0.05 },
  DB: { scale: 0, contrast: 0.05, network: 0, limb: 0.45, color: 0xf4f5fd, glow: 0.05 },
  DBZ: { scale: 0, contrast: 0.05, network: 0, limb: 0.45, color: 0xf5f5fb, glow: 0.05 },
  DBV: { scale: 0, contrast: 0.05, network: 0, limb: 0.45, color: 0xf4f5fd, glow: 0.05 },
  DO: { scale: 0, contrast: 0.05, network: 0, limb: 0.45, color: 0xecf1ff, glow: 0.05 },
  DOV: { scale: 0, contrast: 0.05, network: 0, limb: 0.45, color: 0xecf1ff, glow: 0.05 },
  DQ: { scale: 0, contrast: 0.05, network: 0, limb: 0.45, color: 0xfff2e6, glow: 0.05 },
  DC: { scale: 0, contrast: 0.05, network: 0, limb: 0.45, color: 0xf5f5f5, glow: 0.05 },
  DCV: { scale: 0, contrast: 0.05, network: 0, limb: 0.45, color: 0xf5f5f5, glow: 0.05 },
  DX: { scale: 0, contrast: 0.05, network: 0, limb: 0.45, color: 0xf2f4f8, glow: 0.05 }
};

/** Display-art controls, never measured magnetic activity or plasma density.
 * Deliberately cover only the eight authorized families, not all 27 IDs. */
export interface StellarEffectProfile {
  chroma: number; corona: number; color: number; loops: number; height: number; activity: number;
  /** Multiplier on the illustrative surface-evolution cycle (default 1, about
   * a day). Giant convection evolves far more slowly than dwarf granulation;
   * never a measured pulsation or convective period. */
  cadence?: number;
}
export const STELLAR_EFFECT_PROFILES: Readonly<Record<StellarFamily, StellarEffectProfile>> = {
  // M5 Package D: B and A dwarfs have radiative envelopes and no solar-type
  // convective dynamo, so no magnetic loop arcade, no activity cycle and only
  // a faint scattering rim (A stars are X-ray dark; B coronae are wind-shock
  // emission, not loops). Early-F dynamos are weak: fewer, lower loops.
  B: { chroma: 0.14, corona: 0.06, color: 0x9ddfff, loops: 0, height: 0, activity: 0 },
  A: { chroma: 0.12, corona: 0, color: 0xc9ebff, loops: 0, height: 0, activity: 0 },
  F: { chroma: 0.3, corona: 0.12, color: 0xffd9a0, loops: 6, height: 0.1, activity: 0.08 },
  G: { chroma: 0.46, corona: 0.18, color: 0xffaa51, loops: 15, height: 0.15, activity: 0.16 },
  K: { chroma: 0.44, corona: 0.16, color: 0xff863a, loops: 17, height: 0.17, activity: 0.16 },
  M: { chroma: 0.38, corona: 0.13, color: 0xff4d24, loops: 12, height: 0.16, activity: 0.18 },
  L: { chroma: 0, corona: 0, color: 0xc77a49, loops: 0, height: 0, activity: 0 },
  T: { chroma: 0, corona: 0, color: 0x9f7658, loops: 0, height: 0, activity: 0 },
  Y: { chroma: 0, corona: 0, color: 0x8d7966, loops: 0, height: 0, activity: 0 },
  N: { chroma: 0.85, corona: 0.55, color: 0x8db7ff, loops: 0, height: 0, activity: 0.12 },
  // Young convective TTS: strong illustrative chromospheric activity. AeBe:
  // no stable magnetic loop arcade is assumed for radiative envelopes.
  TTS: { chroma: 0.50, corona: 0.22, color: 0xff9d5c, loops: 16, height: 0.20, activity: 0.24 },
  AeBe: { chroma: 0.30, corona: 0.17, color: 0xc6e4ff, loops: 0, height: 0, activity: 0.05 },
  H: { chroma: 0, corona: 0, color: 0x000000, loops: 0, height: 0, activity: 0 },
  SupermassiveBlackHole: { chroma: 0, corona: 0, color: 0x000000, loops: 0, height: 0, activity: 0 },
  // Extended cool giant atmospheres: faint chromosphere, no compact loops.
  MS: { chroma: 0.24, corona: 0.09, color: 0xff7a44, loops: 0, height: 0, activity: 0.04 },
  S: { chroma: 0.22, corona: 0.08, color: 0xf08c50, loops: 0, height: 0, activity: 0.04 },
  CS: { chroma: 0.22, corona: 0.08, color: 0xff6a38, loops: 0, height: 0, activity: 0.04 },
  C: { chroma: 0.2, corona: 0.07, color: 0xff5a30, loops: 0, height: 0, activity: 0.04 },
  CN: { chroma: 0.18, corona: 0.06, color: 0xf04a2a, loops: 0, height: 0, activity: 0.04 },
  CJ: { chroma: 0.2, corona: 0.07, color: 0xf45232, loops: 0, height: 0, activity: 0.04 },
  CH: { chroma: 0.26, corona: 0.09, color: 0xff9a5c, loops: 0, height: 0, activity: 0.05 },
  CHd: { chroma: 0.24, corona: 0.09, color: 0xffc08a, loops: 0, height: 0, activity: 0.04 },
  // Wolf–Rayet winds replace chromosphere/corona shells (see wolfRayetWind).
  // Colours are restrained emission accents, not literal element colours.
  W: { chroma: 0, corona: 0, color: 0xbcd0ff, loops: 0, height: 0, activity: 0.08 },
  WN: { chroma: 0, corona: 0, color: 0xb2c0ff, loops: 0, height: 0, activity: 0.08 },
  WNC: { chroma: 0, corona: 0, color: 0xc4c8ff, loops: 0, height: 0, activity: 0.08 },
  WC: { chroma: 0, corona: 0, color: 0xe8d8ff, loops: 0, height: 0, activity: 0.08 },
  WO: { chroma: 0, corona: 0, color: 0xb8b4ff, loops: 0, height: 0, activity: 0.09 },
  // Supergiants: only a very faint chromospheric edge (a crisp bright rim would
  // misread an extended atmosphere) and a soft corona (EXAG-only plasma),
  // no compact magnetic loop arcades and no prominences.
  A_BlueWhiteSuperGiant: { chroma: 0.06, corona: 0.1, color: 0xd2e4ff, loops: 0, height: 0, activity: 0.05 },
  B_BlueWhiteSuperGiant: { chroma: 0.07, corona: 0.12, color: 0xb6ccff, loops: 0, height: 0, activity: 0.06 },
  F_WhiteSuperGiant: { chroma: 0.05, corona: 0.08, color: 0xffdcb0, loops: 0, height: 0, activity: 0.05 },
  // Cool giants: a thin, faint chromospheric edge (K slightly more than M),
  // a very soft EXAG-only corona and NO prominences or loop arcades (giant
  // surfaces are not scaled-up solar activity). `activity` drives the slow,
  // illustrative convective brightness evolution (see stellarMaterial.ts).
  // Cadence: about a week (K), a month (M giant) and a season (red
  // supergiant) per illustrative cycle, independent of the recorded rotation.
  K_OrangeGiant: { chroma: 0.12, corona: 0.06, color: 0xffa060, loops: 0, height: 0, activity: 0.08, cadence: 6 },
  M_RedGiant: { chroma: 0.08, corona: 0.05, color: 0xff7044, loops: 0, height: 0, activity: 0.1, cadence: 24 },
  M_RedSuperGiant: { chroma: 0.07, corona: 0.05, color: 0xf86040, loops: 0, height: 0, activity: 0.12, cadence: 80 },
  // O: faint chromospheric edge and soft corona only; no magnetic loops,
  // arcs or prominences (no field is recorded).
  O: { chroma: 0.06, corona: 0.12, color: 0xb8ccff, loops: 0, height: 0, activity: 0.05 },
  // White dwarfs: no chromosphere, corona, loops or convective activity
  // cycle drawn; optional V-class variation is a separate model.
  D: { chroma: 0, corona: 0, color: 0xe8eeff, loops: 0, height: 0, activity: 0 },
  DA: { chroma: 0, corona: 0, color: 0xe8eeff, loops: 0, height: 0, activity: 0 },
  DAB: { chroma: 0, corona: 0, color: 0xe8eeff, loops: 0, height: 0, activity: 0 },
  DAO: { chroma: 0, corona: 0, color: 0xe8eeff, loops: 0, height: 0, activity: 0 },
  DAZ: { chroma: 0, corona: 0, color: 0xe8eeff, loops: 0, height: 0, activity: 0 },
  DAV: { chroma: 0, corona: 0, color: 0xe8eeff, loops: 0, height: 0, activity: 0 },
  DB: { chroma: 0, corona: 0, color: 0xe8eeff, loops: 0, height: 0, activity: 0 },
  DBZ: { chroma: 0, corona: 0, color: 0xe8eeff, loops: 0, height: 0, activity: 0 },
  DBV: { chroma: 0, corona: 0, color: 0xe8eeff, loops: 0, height: 0, activity: 0 },
  DO: { chroma: 0, corona: 0, color: 0xe8eeff, loops: 0, height: 0, activity: 0 },
  DOV: { chroma: 0, corona: 0, color: 0xe8eeff, loops: 0, height: 0, activity: 0 },
  DQ: { chroma: 0, corona: 0, color: 0xe8eeff, loops: 0, height: 0, activity: 0 },
  DC: { chroma: 0, corona: 0, color: 0xe8eeff, loops: 0, height: 0, activity: 0 },
  DCV: { chroma: 0, corona: 0, color: 0xe8eeff, loops: 0, height: 0, activity: 0 },
  DX: { chroma: 0, corona: 0, color: 0xe8eeff, loops: 0, height: 0, activity: 0 }
};

export interface AuthoredTexture {
  id: string;
  path: string;
  author: 'Orbitographer';
  stage: 'prototype' | 'm3-first-pass';
}

export const AUTHORED_TEXTURES: readonly AuthoredTexture[] = [
  { id: 'rocky-regolith', path: '/textures/rocky.svg', author: 'Orbitographer', stage: 'prototype' },
  { id: 'rocky-basalt', path: '/textures/rocky-basalt.svg', author: 'Orbitographer', stage: 'm3-first-pass' },
  { id: 'metal-rich', path: '/textures/metal.svg', author: 'Orbitographer', stage: 'prototype' },
  { id: 'frozen-crust', path: '/textures/ice.svg', author: 'Orbitographer', stage: 'prototype' },
  { id: 'ocean', path: '/textures/water.svg', author: 'Orbitographer', stage: 'prototype' },
  { id: 'habitable', path: '/textures/earth.svg', author: 'Orbitographer', stage: 'prototype' },
  { id: 'gas-warm', path: '/textures/gas.svg', author: 'Orbitographer', stage: 'prototype' },
  { id: 'gas-cool', path: '/textures/gas-cool.svg', author: 'Orbitographer', stage: 'm3-first-pass' },
  { id: 'stellar-photosphere', path: '/textures/star-photosphere.svg', author: 'Orbitographer', stage: 'm3-first-pass' }
];

export type MaterialReference = {
  imageId: string;
  kind: 'Planet' | 'Star';
  family: MaterialFamily;
  baseTextureId: string | null;
  status: 'reference-base-family' | 'reserved';
};

const PLANET_PREFIXES: Readonly<Record<string, { family: MaterialFamily; textureId: string }>> = {
  AMW: { family: 'ammonia', textureId: 'frozen-crust' },
  ELW: { family: 'earth', textureId: 'habitable' },
  HMC: { family: 'metal', textureId: 'metal-rich' },
  ICY: { family: 'ice', textureId: 'frozen-crust' },
  MRB: { family: 'metal', textureId: 'metal-rich' },
  RBD: { family: 'rocky', textureId: 'rocky-regolith' },
  RIB: { family: 'ice', textureId: 'frozen-crust' },
  WTR: { family: 'water', textureId: 'ocean' },
  GG1: { family: 'gas', textureId: 'gas-warm' },
  GG2: { family: 'gas', textureId: 'gas-cool' },
  GG3: { family: 'gas', textureId: 'gas-cool' },
  GG4: { family: 'gas', textureId: 'gas-warm' },
  GG5: { family: 'gas', textureId: 'gas-warm' },
  GGA: { family: 'gas', textureId: 'gas-warm' },
  GGH: { family: 'gas', textureId: 'gas-cool' },
  GGW: { family: 'gas', textureId: 'gas-cool' },
  WTG: { family: 'gas', textureId: 'gas-cool' }
};

const planetReferences: MaterialReference[] = PLANET_VARIANT_IDS.map((imageId): MaterialReference => {
  const prefix = imageId.split('v', 1)[0];
  const base = PLANET_PREFIXES[prefix];
  if (!base) throw new Error('Unexpected planet reference family: ' + imageId);
  return {
    imageId, kind: 'Planet', family: base.family,
    baseTextureId: base.textureId,
    status: RESERVED_PLANET_IDS.has(imageId) ? 'reserved' : 'reference-base-family'
  };
});

const stellarReferences: MaterialReference[] = STELLAR_IMAGE_IDS.map((imageId): MaterialReference => ({
  imageId, kind: 'Star', family: 'star',
  baseTextureId: imageId === 'H' || imageId === 'SuperMassiveBlackHole'
    ? null : 'stellar-photosphere',
  status: 'reference-base-family'
}));

export const REFERENCE_MATERIAL_MANIFEST: readonly MaterialReference[] =
  [...planetReferences, ...stellarReferences];
export const AUTHORED_TEXTURE_PATHS: readonly string[] =
  AUTHORED_TEXTURES.map(asset => asset.path);

export interface SurfaceMaterialRecipe {
  assetId: string | null;
  texturePath: string | null;
  family: MaterialFamily;
  roughness: number;
  metalness: number;
  approximate: boolean;
}

const textureById = new Map<string, string>(
  AUTHORED_TEXTURES.map(asset => [asset.id, asset.path] as const));

function texture(id: string | null): string | null {
  return id === null ? null : textureById.get(id) ?? null;
}

function defaultTextureId(family: MaterialFamily): string | null {
  switch (family) {
    case 'rocky': return 'rocky-regolith';
    case 'metal': return 'metal-rich';
    case 'ice':
    case 'ammonia': return 'frozen-crust';
    case 'earth': return 'habitable';
    case 'water': return 'ocean';
    case 'gas': return 'gas-warm';
    case 'star': return 'stellar-photosphere';
    default: return null;
  }
}

/**
 * Choose a family from observed Scan facts, not from orbital distance guesses.
 * Unknown fields retain the family's neutral asset; this is not full EDD
 * environmental-rule parity and does not assert unique per-ID art coverage.
 */
export function surfaceMaterialFor(
  body: BodyRecord, appearance: Appearance
): SurfaceMaterialRecipe {
  let assetId = defaultTextureId(appearance.family);
  const preset = REFERENCE_MATERIAL_MANIFEST.find(reference =>
    reference.imageId === appearance.preset && reference.kind === body.kind);
  if (preset && preset.status !== 'reserved') {
    assetId = preset.baseTextureId;
  }

  const temp = numberField(body.scan, 'SurfaceTemperature');
  if ((appearance.family === 'rocky' || appearance.family === 'metal') &&
      temp !== null && temp >= 850) {
    assetId = 'rocky-basalt';
  }
  if (appearance.family === 'gas' && (
    appearance.preset.startsWith('GGH') ||
    appearance.preset.startsWith('GGW') ||
    appearance.preset.startsWith('WTG')
  )) {
    assetId = 'gas-cool';
  }
  // The present classifier maps black holes approximately; don't invent
  // an emitting photosphere texture for an explicitly recorded black hole.
  if (body.kind === 'Star' && (
    isBlackHoleStarType(textField(body.scan, 'StarType')) ||
    appearance.preset === 'SuperMassiveBlackHole'
  )) {
    assetId = null;
  }

  return {
    assetId,
    texturePath: texture(assetId),
    family: appearance.family,
    roughness: appearance.family === 'metal' ? 0.82 : 0.96,
    metalness: appearance.family === 'metal' ? 0.08 : 0,
    approximate: appearance.approximate
  };
}

/** Stable across sessions and safe for a full decimal 64-bit SystemAddress. */
export function appearanceSeed(systemAddress: string, bodyId: number): number {
  if (!/^\d+$/.test(systemAddress) || !Number.isSafeInteger(bodyId)) {
    throw new RangeError('Appearance identity requires a decimal address and safe integer BodyID');
  }
  const input = MATERIAL_CATALOG_VERSION + ':' + systemAddress + ':' + bodyId;
  return fnv1a32(input);
}
