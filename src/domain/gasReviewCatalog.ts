import type { RawScan, SystemSnapshot } from './types.ts';

/** Synthetic review fixtures. Temperatures from research examples where noted;
 * identities/orbits are invented and never written to the user's journal cache.
 * Since the pre-M6 refinement each case also carries realistic recorded-style
 * gravity (m/s^2), radius, rotation and composition, chosen near the owner
 * catalog's per-class medians (2026-11-21) unless the label says otherwise. */
const hhe = (h: number, he: number) => [{Name:'Hydrogen',Percent:h},{Name:'Helium',Percent:he}];
const water = [{Name:'Water',Percent:98.41},{Name:'Ammonia',Percent:0.53},{Name:'Methane',Percent:0.53}];
const giant = (t: number, g: number, radius: number, rotation: number, composition: unknown) =>
  ({SurfaceTemperature:t,SurfaceGravity:g,Radius:radius,RotationPeriod:rotation,AtmosphereComposition:composition,
    MassEM:Math.round(g * (radius / 6.371e6) ** 2 / 9.80665 * 1000) / 1000});
export const GAS_REVIEW_CASES: { label: string; scan: RawScan }[] = [
  {label:'Class I',scan:{PlanetClass:'Class I gas giant',...giant(112,12,4.85e7,1.13e5,hhe(73.7,26.3))}},
  {label:'Class II',scan:{PlanetClass:'Class II gas giant',...giant(159,21,6.9e7,1.25e5,hhe(73.6,26.4))}},
  {label:'Class III - rose',scan:{PlanetClass:'Class III gas giant',...giant(637,80,7.4e7,1.12e5,hhe(73.3,26.7))}},
  {label:'Class III - indigo',scan:{PlanetClass:'Class III gas giant',...giant(378,17,5.8e7,4.5e4,hhe(70.9,29.1))}},
  {label:'Class IV',scan:{PlanetClass:'Class IV gas giant',...giant(1117,268,6.75e7,1.11e5,hhe(73.5,26.5))}},
  {label:'Class V',scan:{PlanetClass:'Class V gas giant',...giant(1700,84,7.0e7,1.3e5,hhe(73.9,26.1))}},
  {label:'Ammonia life',scan:{PlanetClass:'Gas giant with ammonia based life',...giant(123,13,5.3e7,1.09e5,hhe(73.6,26.4))}},
  {label:'Water life - copper',scan:{PlanetClass:'Gas giant with water based life',...giant(153,22,6.9e7,1.23e5,[{Name:'Oxygen',Percent:0.1},{Name:'Hydrogen',Percent:74.9},{Name:'Helium',Percent:25}])}},
  {label:'Water life - slate',scan:{PlanetClass:'Gas giant with water based life',...giant(215,7,2.4e7,1.3e7,hhe(70,30))}},
  {label:'Helium',scan:{PlanetClass:'Helium gas giant',...giant(140,30,6e7,9e4,[{Name:'Helium',Percent:92},{Name:'Hydrogen',Percent:8}])}},
  {label:'Helium rich',scan:{PlanetClass:'Helium rich gas giant',...giant(140,36,6.7e7,1.2e5,hhe(66.7,33.3))}},
  {label:'Water giant',scan:{PlanetClass:'Water giant',...giant(165,42,2.1e7,1.04e5,water)}},
  {label:'Water giant with life',scan:{PlanetClass:'Water giant with life',...giant(215,40,2.2e7,9e4,water)}},
  {label:'Incomplete data',scan:{PlanetClass:'Class II gas giant'}}
];
export const GAS_REVIEW_BODY_IDS = [10, 11, 13] as const;
export const GAS_REVIEW_EPOCH = Date.parse('2026-11-15T12:00:00Z');
export function gasReviewSystem(index: number, phase: number, variation: number): SystemSnapshot {
  const entry = GAS_REVIEW_CASES[index];
  if (!entry || !Number.isInteger(variation) || variation < 0 || variation > 2) throw new RangeError('Invalid review case');
  return {address:'9007199254741999',name:'Original gas families - synthetic geometry',bodies:[
    {id:0,name:'Review sun',kind:'Star',scan:{StarType:'G',Radius:695700000,SurfaceTemperature:5772}},
    {id:GAS_REVIEW_BODY_IDS[variation],name:entry.label,kind:'Planet',scan:{Radius:70000000,RotationPeriod:36000,...entry.scan,
      Parents:[{Star:0}],SemiMajorAxis:1.5e11,OrbitalPeriod:31557600,
      Eccentricity:0,OrbitalInclination:0,Periapsis:0,AscendingNode:0,MeanAnomaly:phase,
      timestamp:new Date(GAS_REVIEW_EPOCH).toISOString(),AxialTilt:0}}
  ]};
}
