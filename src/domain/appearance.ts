import type { BodyRecord } from './types.ts';
import { numberField, textField } from './types.ts';
import { classifyEnvironment } from './environment.ts';
import { unusualStellarClass, UNUSUAL_APPEARANCE_COLORS } from './unusualStellarFamilies.ts';
import { hotSupergiantClass, HOT_SUPERGIANT_APPEARANCE_COLORS } from './hotSupergiants.ts';
import { coolGiantClass, COOL_GIANT_APPEARANCE_COLORS } from './coolGiants.ts';
import { whiteDwarfClass, WHITE_DWARF_APPEARANCE_COLOR } from './whiteDwarfs.ts';
import type { EnvironmentalSelection, PlanetClassKey } from './environment.ts';

const GROUPS: Array<[string, number]> = [
  ['AMW', 6], ['ELW', 8], ['HMC', 37], ['ICY', 10], ['MRB', 14], ['RBD', 6],
  ['RIB', 4], ['WTR', 13], ['GG1', 20], ['GG2', 8], ['GG3', 13],
  ['GG4', 13], ['GG5', 5], ['GGA', 14], ['GGH', 9], ['GGW', 25], ['WTG', 7]
];
export const PLANET_VARIANT_IDS: string[] = GROUPS.flatMap(([prefix, max]) =>
  Array.from({ length: max }, (_, index) => prefix + 'v' + (index + 1))
);
export const RESERVED_PLANET_IDS = new Set(['ELWv6', 'HMCv10', 'HMCv15', 'HMCv21', 'HMCv22', 'GGAv10']);
export const STELLAR_IMAGE_IDS = [
  'A', 'B', 'C', 'D', 'D_extremelyHot', 'D_hot', 'D_veryHot', 'F', 'G',
  'H', 'H_intermediate', 'H_stellar', 'K', 'L', 'M', 'N', 'N_massive',
  'N_veryMassive', 'Nebula', 'O', 'RoguePlanet', 'StellarRemnantNebula',
  'SuperMassiveBlackHole', 'T', 'Unknown', 'X', 'Y'
] as const;

export type MaterialFamily = 'star' | 'rocky' | 'ice' | 'earth' | 'water' |
  'gas' | 'ammonia' | 'metal' | 'unknown';
export interface Appearance {
  family: MaterialFamily;
  color: number;
  label: string;
  preset: string;
  approximate: boolean; // Artwork remains illustrative even with a matched journal rule.
  environment?: EnvironmentalSelection;
}

const PLANET_FAMILIES: Record<PlanetClassKey, [MaterialFamily, number, string]> = {
  earth: ['earth', 0x65b4ff, 'ELWv5'], water: ['water', 0x3699cd, 'WTRv7'],
  ammonia: ['ammonia', 0x9cb39c, 'AMWv1'], icy: ['ice', 0xc7e9f2, 'ICYv4'],
  rockyIce: ['ice', 0x9bb3c8, 'RIBv1'], hmc: ['metal', 0xb09885, 'HMCv3'],
  metalRich: ['metal', 0xd2a67b, 'MRBv1'], rocky: ['rocky', 0x9e8d7e, 'RBDv1'],
  gas1: ['gas', 0xd3ac90, 'GG1v1'], gas2: ['gas', 0xd3ac90, 'GG2v1'],
  gas3: ['gas', 0xd3ac90, 'GG3v1'], gas4: ['gas', 0xd3ac90, 'GG4v1'],
  gas5: ['gas', 0xd3ac90, 'GG5v1'], waterGiant: ['gas', 0xd3ac90, 'WTGv1'],
  waterLife: ['gas', 0xd3ac90, 'GGWv1'], waterGiantLife: ['gas', 0xd3ac90, 'GGWv1'],
  ammoniaLife: ['gas', 0xbab482, 'GGAv1'], helium: ['gas', 0xa8c7e0, 'GGHv1'],
  heliumRich: ['gas', 0xa8c7e0, 'GGHv1']
};

/** Shared journal classifier; family fallback never asserts missing environment facts. */
export function classifyAppearance(body: BodyRecord): Appearance {
  if (body.kind === 'Star') {
    const type = textField(body.scan, 'StarType') ?? 'G';
    // Exact multi-letter journal literals first: TTS is not a T brown dwarf,
    // AeBe is not an ordinary A star, and black holes emit no stellar colour.
    const exact = ({
      TTS: [0xffb878, 'TTS'], AEBE: [0xe0ebff, 'AeBe'],
      H: [0x2a2f3a, 'H'], SUPERMASSIVEBLACKHOLE: [0x2a2f3a, 'SuperMassiveBlackHole']
    } as Record<string, [number, string]>)[type.trim().toUpperCase()];
    if (exact) return { family: 'star', color: exact[0], label: type + '-type star', preset: exact[1], approximate: true };
    // S-type, Carbon and Wolf–Rayet literals: never reduced to M/C/W initials.
    const unusual = unusualStellarClass(type);
    if (unusual) return { family: 'star', color: UNUSUAL_APPEARANCE_COLORS[unusual.code], label: type + '-type star', preset: unusual.code, approximate: true };
    // A/B/F supergiant literals: never reduced to an ordinary A/B/F initial.
    const supergiant = hotSupergiantClass(type);
    if (supergiant) return { family: 'star', color: HOT_SUPERGIANT_APPEARANCE_COLORS[supergiant.code], label: type + '-type star', preset: supergiant.code, approximate: true };
    // K giant and M giant/supergiant literals: never reduced to a K/M dwarf.
    const giant = coolGiantClass(type);
    if (giant) return { family: 'star', color: COOL_GIANT_APPEARANCE_COLORS[giant.code], label: type + '-type star', preset: giant.code, approximate: true };
    // White-dwarf literals: DO/DOV are never `O`, and no subtype collapses to `D`.
    const whiteDwarf = whiteDwarfClass(type);
    if (whiteDwarf) return { family: 'star', color: WHITE_DWARF_APPEARANCE_COLOR, label: type + '-type star', preset: whiteDwarf.code, approximate: true };
    const initial = type[0]?.toUpperCase();
    const color = ({ O: 0xa6c8ff, B: 0xb1caff, A: 0xdce7ff, F: 0xfff2d8,
      G: 0xffd58a, K: 0xffae64, M: 0xff7048, L: 0xd26a48,
      T: 0x9e5b62, Y: 0x795b7e, N: 0xd1edff, D: 0xd6e8ff } as Record<string, number>)[initial] ?? 0xffbd8d;
    return { family: 'star', color, label: type + '-type star', preset: initial ?? 'Unknown', approximate: true };
  }
  const environment = classifyEnvironment(body.scan);
  const kind = environment.environment.planetClass;
  const base = kind ? PLANET_FAMILIES[kind] : null;
  if (!base || body.kind !== 'Planet') return {
    family: 'unknown', color: 0x8f9ba7, label: textField(body.scan, 'PlanetClass') ?? 'Unknown',
    preset: 'Unknown', approximate: true, environment
  };
  const temp = numberField(body.scan, 'SurfaceTemperature');
  const color = temp !== null && temp > 700
    ? kind === 'hmc' ? 0xd69b78 : kind === 'rocky' ? 0xb67766 : base[1]
    : base[1];
  return { family: base[0], color, label: textField(body.scan, 'PlanetClass') ?? 'Unknown',
    preset: environment.reference ?? base[2], approximate: true, environment };
}
