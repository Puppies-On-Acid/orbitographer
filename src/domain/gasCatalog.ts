import type { PlanetClassKey } from './environment.ts';

/** Original visual families, not measured meteorology or copied EDD artwork.
 * `hood`/`hoodStrength` (gas-families-4): illustrative polar-region tint
 * blended above the body's polar-turbulence latitude. */
export interface GasProfile {
  palette: number[][]; salt: number; storms: number; width: number; aspect: number;
  twist: number; warp: number; jets: number; filaments: number;
  mode: 'ribbons' | 'plumes' | 'belts' | 'billows' | 'veils' | 'cells' | 'decks' | 'strata';
  hood: number[]; hoodStrength: number;
}
export const GAS_PROFILES = {
  rose: { palette: [[98,82,83],[166,142,135],[217,202,184]], salt:0, storms:5, width:0.16, aspect:0.65, twist:3.6, warp:0.065, jets:19, filaments:245, mode:'ribbons', hood:[118,104,122], hoodStrength:0.25 },
  maroon: { palette:[[39,23,30],[91,44,48],[145,83,77]], salt:1013, storms:7, width:0.28, aspect:0.65, twist:5, warp:0.33, jets:7, filaments:180, mode:'plumes', hood:[38,24,30], hoodStrength:0.3 },
  olive: { palette:[[77,77,53],[150,145,110],[224,214,179]], salt:2027, storms:11, width:0.12, aspect:0.5, twist:3.6, warp:0.13, jets:12, filaments:180, mode:'belts', hood:[96,100,74], hoodStrength:0.3 },
  ivory: { palette:[[79,58,45],[175,150,118],[239,229,207]], salt:3037, storms:9, width:0.20, aspect:0.48, twist:4.2, warp:0.11, jets:15, filaments:220, mode:'belts', hood:[120,112,102], hoodStrength:0.32 },
  pearl: { palette:[[98,98,119],[175,167,184],[237,231,226]], salt:4051, storms:6, width:0.23, aspect:0.7, twist:2.8, warp:0.08, jets:9, filaments:240, mode:'billows', hood:[150,150,176], hoodStrength:0.25 },
  indigo: { palette:[[18,26,58],[47,61,108],[108,119,155]], salt:5059, storms:4, width:0.32, aspect:0.55, twist:4.8, warp:0.19, jets:11, filaments:220, mode:'veils', hood:[20,26,60], hoodStrength:0.3 },
  gold: { palette:[[89,63,45],[185,150,101],[250,228,180]], salt:6073, storms:8, width:0.24, aspect:0.85, twist:4.6, warp:0.29, jets:6, filaments:195, mode:'cells', hood:[128,96,68], hoodStrength:0.25 },
  copper: { palette:[[55,35,31],[151,95,66],[217,175,127]], salt:7079, storms:10, width:0.14, aspect:0.55, twist:3.8, warp:0.12, jets:17, filaments:260, mode:'ribbons', hood:[82,60,54], hoodStrength:0.25 },
  slate: { palette:[[54,43,38],[111,121,127],[193,206,205]], salt:8089, storms:12, width:0.16, aspect:0.55, twist:4.4, warp:0.14, jets:10, filaments:215, mode:'belts', hood:[72,80,88], hoodStrength:0.3 },
  helium: { palette:[[86,74,58],[166,154,122],[224,220,194]], salt:9103, storms:3, width:0.27, aspect:0.6, twist:2.6, warp:0.055, jets:6, filaments:180, mode:'strata', hood:[150,146,130], hoodStrength:0.2 },
  heliumRich: { palette:[[61,77,91],[127,154,169],[207,220,220]], salt:10111, storms:5, width:0.21, aspect:0.5, twist:3.2, warp:0.08, jets:8, filaments:200, mode:'veils', hood:[100,118,132], hoodStrength:0.22 },
  steam: { palette:[[62,92,106],[144,181,190],[227,238,230]], salt:11113, storms:8, width:0.22, aspect:0.8, twist:3.2, warp:0.17, jets:8, filaments:230, mode:'decks', hood:[210,228,236], hoodStrength:0.35 },
  // Independent ULTRACOOL cloud-structure studies (L/T/Y), not gas-giant classes.
  // Palettes are display albedo of the condensate decks: L iron/silicate (dusky red-brown), T deep
  // silicates with Na2S/KCl and methane absorption (muted violet-grey), Y water/ammonia (cool grey).
  ultracoolL: { palette:[[58,34,26],[128,80,58],[190,136,102]], salt:12119, storms:7, width:0.24, aspect:0.6, twist:3.4, warp:0.2, jets:6, filaments:210, mode:'billows', hood:[70,44,34], hoodStrength:0.15 },
  ultracoolT: { palette:[[38,30,46],[90,74,100],[152,130,156]], salt:13127, storms:5, width:0.22, aspect:0.6, twist:3.0, warp:0.16, jets:8, filaments:220, mode:'belts', hood:[54,44,64], hoodStrength:0.15 },
  ultracoolY: { palette:[[40,44,52],[100,108,120],[170,178,190]], salt:14143, storms:3, width:0.2, aspect:0.6, twist:2.6, warp:0.12, jets:10, filaments:200, mode:'veils', hood:[60,66,76], hoodStrength:0.15 }
} satisfies Record<string, GasProfile>;
export type GasStudy = keyof typeof GAS_PROFILES;
export const GAS_STUDIES = Object.keys(GAS_PROFILES) as GasStudy[];

export const GAS_CLASS_STUDIES: Partial<Record<PlanetClassKey, GasStudy>> = {
  gas1:'ivory', gas2:'pearl', gas3:'rose', gas4:'maroon', gas5:'gold',
  ammoniaLife:'olive', waterLife:'slate', waterGiantLife:'slate',
  helium:'helium', heliumRich:'heliumRich', waterGiant:'steam'
};
// Finite reference manifest, including the one reserved gas ID. No substring
// classifier: only the journal classifier selects a physical class or reference.
export const GAS_REFERENCE_STUDIES: ReadonlyMap<string, GasStudy | null> = new Map(
  ([['GG1',20,'ivory'],['GG2',8,'pearl'],['GG3',13,'indigo'],['GG4',13,'maroon'],
    ['GG5',5,'gold'],['GGA',14,'olive'],['GGH',9,'helium'],['GGW',25,'copper'],['WTG',7,'steam']] as const)
    .flatMap(([prefix,count,base]) => Array.from({length:count}, (_,i): [string, GasStudy | null] => {
      const id = prefix + 'v' + (i + 1);
      if (id === 'GGAv10') return [id,null];
      if (id === 'GG3v7') return [id,'rose'];
      if (['GG3v9','GG3v11','GG3v13','GG3v6'].includes(id)) return [id,'copper'];
      if (['GGWv6','GGWv18','GGWv10','GGWv11','GGWv23','GGWv5','GGWv12','GGWv4','GGWv19'].includes(id)) return [id,'slate'];
      return [id,base];
    }))
);
