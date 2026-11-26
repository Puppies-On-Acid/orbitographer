/** User's local catalog only. All 'recorded' values come from real Scan JSON. */
export interface AvailableRecord {
  metric: string;
  qualifyingBodies: number;
}
export interface RecordHolder {
  systemAddress: string; // exact 64-bit decimal TEXT
  systemName: string;
  /** Null for a system-level record, which opens the system overview. */
  bodyId: number | null;
  bodyName: string;
  bodyScanned: boolean;
  value: number;
  bodyScope: 'planet' | 'moon' | 'star' | 'unknown' | 'system';
  planetClass: string | null;
}
export interface RecordLeaderboard {
  metric: string;
  qualifyingBodies: number;
  entries: RecordHolder[];
}
export interface BodyRecordBadge {
  bodyId: number;
  metric: string;
  rank: number;
  value: number;
  tied: boolean;
}
export interface MetricPresentation {
  title: string;
  group: string;
  world: boolean;
  /** System-wide records have no BodyID and fit the destination system. */
  system?: boolean;
  derived: boolean;
  units: string;
  /** The initial selected ranking direction, user can toggle high/low. */
  ascending: boolean;
}
const preset: Record<string, Omit<MetricPresentation, 'title' | 'group'>> = {
  world_radius: { world: true, derived: false, units: 'diameter_km', ascending: false },
  world_temperature: { world: true, derived: false, units: 'K', ascending: false },
  world_mass: { world: true, derived: false, units: 'Earth masses', ascending: false },
  world_gravity: { world: true, derived: false, units: 'g', ascending: false },
  world_pressure: { world: true, derived: false, units: 'atm', ascending: false },
  world_density: { world: true, derived: true, units: 'kg/m³', ascending: false },
  world_escape_speed: { world: true, derived: true, units: 'km/s', ascending: false },
  world_equatorial_speed_derived: { world: true, derived: true, units: 'km/s', ascending: false },
  world_biological_signals: { world: true, derived: false, units: 'biological signals', ascending: false },
  world_geological_signals: { world: true, derived: false, units: 'geological signals', ascending: false },
  world_organic_species: { world: true, derived: false, units: 'observed organic species', ascending: false },
  world_organic_variants: { world: true, derived: false, units: 'observed organic variants', ascending: false },
  world_orbital_period: { world: true, derived: false, units: 'days', ascending: false },
  world_rotation_period: { world: true, derived: false, units: 'days', ascending: false },
  world_eccentricity: { world: true, derived: false, units: '', ascending: false },
  world_semimajor_axis: { world: true, derived: false, units: 'AU', ascending: false },
  world_periapsis_derived: { world: true, derived: true, units: 'AU', ascending: false },
  world_apoapsis_derived: { world: true, derived: true, units: 'AU', ascending: false },
  world_axial_tilt: { world: true, derived: false, units: '°', ascending: false },
  world_ring_count: { world: true, derived: false, units: 'rings', ascending: false },
  world_ring_outer: { world: true, derived: false, units: 'km', ascending: false },
  world_ring_width: { world: true, derived: true, units: 'km', ascending: false },
  world_ring_mass: { world: true, derived: false, units: 'megatonnes', ascending: false },
  world_ring_density_derived: { world: true, derived: true, units: 'kg/m²', ascending: false },
  world_orbital_inclination: { world: true, derived: false, units: '°', ascending: false },
  star_radius: { world: false, derived: false, units: 'solar radii', ascending: false },
  star_temperature: { world: false, derived: false, units: 'K', ascending: false },
  star_mass: { world: false, derived: false, units: 'solar masses', ascending: false },
  star_age: { world: false, derived: false, units: 'million years', ascending: false },
  star_abs_magnitude: { world: false, derived: false, units: 'mag', ascending: true },
  star_luminosity_derived: { world: false, derived: true, units: 'L☉', ascending: false },
  star_rotation_period: { world: false, derived: false, units: 'days', ascending: false },
  star_orbital_period: { world: false, derived: false, units: 'days', ascending: false },
  star_eccentricity: { world: false, derived: false, units: '', ascending: false },
  star_semimajor_axis: { world: false, derived: false, units: 'AU', ascending: false },
  star_periapsis_derived: { world: false, derived: true, units: 'AU', ascending: false },
  star_apoapsis_derived: { world: false, derived: true, units: 'AU', ascending: false },
  star_axial_tilt: { world: false, derived: false, units: '°', ascending: false },
  star_orbital_inclination: { world: false, derived: false, units: '°', ascending: false },
  moon_count: { world: true, derived: false, units: 'recorded moons', ascending: false },
  system_scanned_bodies: { world: false, system: true, derived: false, units: 'scanned bodies', ascending: false },
  system_scanned_stars: { world: false, system: true, derived: false, units: 'scanned stars', ascending: false },
  system_scanned_worlds: { world: false, system: true, derived: false, units: 'scanned worlds', ascending: false },
  system_scanned_planets: { world: false, system: true, derived: false, units: 'scanned planets', ascending: false },
  system_scanned_moons: { world: false, system: true, derived: false, units: 'scanned moons', ascending: false },
  system_terraformables: { world: false, system: true, derived: false, units: 'terraformable worlds', ascending: false },
  system_ringed_worlds: { world: false, system: true, derived: false, units: 'ringed worlds', ascending: false },
  system_landable_worlds: { world: false, system: true, derived: false, units: 'landable worlds', ascending: false },
  system_volcanic_worlds: { world: false, system: true, derived: false, units: 'volcanic worlds', ascending: false },
  system_earthlike_worlds: { world: false, system: true, derived: false, units: 'Earth-like worlds', ascending: false },
  system_water_worlds: { world: false, system: true, derived: false, units: 'water worlds', ascending: false },
  system_ammonia_worlds: { world: false, system: true, derived: false, units: 'ammonia worlds', ascending: false },
  system_biological_worlds: { world: false, system: true, derived: false, units: 'worlds with biological signals', ascending: false },
  system_geological_worlds: { world: false, system: true, derived: false, units: 'worlds with geological signals', ascending: false },
  system_biological_signals: { world: false, system: true, derived: false, units: 'biological signals', ascending: false },
  system_geological_signals: { world: false, system: true, derived: false, units: 'geological signals', ascending: false },
  system_organic_species: { world: false, system: true, derived: false, units: 'observed organic species', ascending: false },
  system_organic_variants: { world: false, system: true, derived: false, units: 'observed organic variants', ascending: false },
  system_moon_hosts: { world: false, system: true, derived: false, units: 'moon-hosting bodies', ascending: false },
  system_distance_sol: { world: false, system: true, derived: true, units: 'ly', ascending: false }
};
const titles: Record<string,string> = {
  world_radius:'Largest world (diameter)',world_temperature:'Surface temperature',world_mass:'World mass',
  world_gravity:'Surface gravity',world_pressure:'Atmospheric pressure',
  world_density:'Bulk density (derived)',world_escape_speed:'Escape velocity (derived)',
  world_equatorial_speed_derived:'Equatorial rotation speed (derived)',
  world_biological_signals:'Most recorded biological signals',
  world_geological_signals:'Most recorded geological signals',
  world_organic_species:'Most distinct recorded organic species',
  world_organic_variants:'Most distinct recorded organic variants',
  world_orbital_period:'Orbital period',world_rotation_period:'Rotation period',
  world_eccentricity:'Orbital eccentricity',world_semimajor_axis:'Semimajor axis',
  world_periapsis_derived:'Periapsis distance (derived)',world_apoapsis_derived:'Apoapsis distance (derived)',
  world_axial_tilt:'Axial tilt',world_ring_count:'Number of recorded rings',
  world_ring_outer:'Largest outer ring radius',world_ring_width:'Widest ring (derived)',
  world_ring_mass:'Most massive ring',
  world_ring_density_derived:'Highest estimated mean ring surface density',
  world_orbital_inclination:'Greatest orbital inclination',star_radius:'Stellar radius',star_temperature:'Stellar temperature',
  star_mass:'Stellar mass',star_age:'Stellar age',star_abs_magnitude:'Brightest absolute magnitude',
  star_luminosity_derived:'Stellar luminosity (estimated)',star_rotation_period:'Stellar rotation period',
  star_orbital_period:'Stellar orbital period',star_eccentricity:'Stellar eccentricity',
  star_semimajor_axis:'Stellar semimajor axis',star_periapsis_derived:'Stellar periapsis (derived)',
  star_apoapsis_derived:'Stellar apoapsis (derived)',star_axial_tilt:'Stellar axial tilt',
  star_orbital_inclination:'Stellar orbital inclination',
  moon_count:'Most recorded moons around one body',
  system_scanned_bodies:'Most recorded scanned bodies',
  system_scanned_stars:'Most recorded stars',
  system_scanned_worlds:'Most recorded worlds',
  system_scanned_planets:'Most recorded planets',
  system_scanned_moons:'Most recorded moons in a system',
  system_terraformables:'Most scanned terraformable worlds',
  system_ringed_worlds:'Most scanned ringed worlds',
  system_landable_worlds:'Most scanned landable worlds',
  system_volcanic_worlds:'Most scanned volcanic worlds',
  system_earthlike_worlds:'Most scanned Earth-like worlds',
  system_water_worlds:'Most scanned water worlds',
  system_ammonia_worlds:'Most scanned ammonia worlds',
  system_biological_worlds:'Most worlds with recorded biological signals',
  system_geological_worlds:'Most worlds with recorded geological signals',
  system_biological_signals:'Most recorded biological signals',
  system_geological_signals:'Most recorded geological signals',
  system_organic_species:'Most distinct observed organic species',
  system_organic_variants:'Most distinct observed organic variants',
  system_moon_hosts:'Most distinct moon-hosting bodies',
  system_distance_sol:'Farthest recorded system from Sol'
};
const groups: Record<string,string> = {
  world_radius:'Size & Mass',world_mass:'Size & Mass',world_density:'Size & Mass',world_escape_speed:'Size & Mass',world_gravity:'Size & Mass',
  world_temperature:'Atmosphere & Climate',world_pressure:'Atmosphere & Climate',
  world_biological_signals:'Life & Geology',
  world_geological_signals:'Life & Geology',
  world_organic_species:'Life & Geology',world_organic_variants:'Life & Geology',
  world_equatorial_speed_derived:'Orbits & Rotation',
  world_orbital_inclination:'Orbits & Rotation',
  star_orbital_inclination:'Stars',
  world_ring_count:'Rings',world_ring_outer:'Rings',world_ring_width:'Rings',world_ring_mass:'Rings',
  world_ring_density_derived:'Rings',
  moon_count:'Moon Systems'
};
function words(text: string): string {
  return text.replace(/([a-z])([A-Z])/g,'$1 $2').replace(/_/g,' ').trim();
}
/** An extensible registry: atmospheric species, surface materials and exact
 * journal planet classes appear only when indexed real measurements exist. */
export function describeRecordMetric(metric: string): MetricPresentation | null {
  if (preset[metric]) {
    return { ...preset[metric], title:titles[metric], group:groups[metric] ??
      (metric.startsWith('system_')?'System Records':metric.startsWith('star_')?'Stars':'Orbits & Rotation') };
  }
  for (const [prefix,group,unit] of [
    ['atmos_','Atmospheric Composition','%'],
    ['partial_','Atmospheric Partial Pressures','Pa'],
    ['material_','Surface Materials','%'],
    ['solid_','Solid Composition','%']
  ] as const) {
    if (metric.startsWith(prefix) && metric.length > prefix.length) {
      return { title:words(metric.slice(prefix.length)),group,units:unit,
        world:true,derived:prefix==='partial_',ascending:false };
    }
  }
  return null;
}
const AU = 149597870700;
function neat(value: number, digits=3) {
  return value.toLocaleString('en-US',{maximumFractionDigits:digits});
}
export function formatRecordValue(metric: string, value: number): string {
  const info = describeRecordMetric(metric);
  if (!info || !Number.isFinite(value)) return 'Unknown';
  switch(info.units) {
    case 'diameter_km': return neat(value*2/1000,0)+' km diameter';
    case 'g': return neat(value/9.80665,3)+' g';
    case 'atm': return neat(value/101325,4)+' atm';
    case 'km/s': return neat(value/1000,3)+' km/s';
    case 'kg/m²': return neat(value,3)+' kg/m²';
    case 'AU': return neat(value/AU,5)+' AU';
    case 'days': return neat(value/86400,3)+' days';
    case '°': return neat(value*180/Math.PI,2)+'°';
    case 'solar radii': return neat(value/695700000,3)+' R☉';
    case 'km': return neat(value/1000,0)+' km';
    case 'rings':return neat(value,0)+' rings';
    case 'recorded moons':return neat(value,0)+' recorded moons';
    case 'ly':return neat(value,2)+' ly';
    case 'scanned bodies': case 'scanned stars': case 'scanned worlds':
    case 'scanned planets': case 'scanned moons': case 'terraformable worlds':
    case 'ringed worlds': case 'landable worlds': case 'volcanic worlds':
    case 'Earth-like worlds': case 'water worlds': case 'ammonia worlds':
    case 'worlds with biological signals': case 'worlds with geological signals':
    case 'biological signals': case 'geological signals':
    case 'observed organic species': case 'observed organic variants':
    case 'moon-hosting bodies':return neat(value,0)+' '+info.units;
    default: return neat(value,info.units==='K'?0:3)+(info.units?' '+info.units:'');
  }
}
/** Sort by discoverability first; dynamic species/material categories follow. */
export function recordCategoryOrder(a: AvailableRecord,b: AvailableRecord): number {
  const priority = ['moon_count','system_scanned_bodies','system_scanned_moons',
    'system_organic_species','system_distance_sol','world_temperature','world_pressure','world_radius','world_mass',
    'world_gravity','world_density','world_escape_speed','star_radius','star_temperature','star_mass'];
  const ai=priority.indexOf(a.metric),bi=priority.indexOf(b.metric);
  if(ai>=0||bi>=0) return (ai<0?999:ai)-(bi<0?999:bi);
  const ag=describeRecordMetric(a.metric)?.group ?? 'Other';
  const bg=describeRecordMetric(b.metric)?.group ?? 'Other';
  return ag.localeCompare(bg)||a.metric.localeCompare(b.metric);
}


/** Competition ranks: a tie for first produces #1, #1, #3. The result
 * still contains at most five bodies ordered deterministically by the DB. */
export function recordRank(entries: readonly RecordHolder[], index: number): {
  rank: number; tied: boolean
} {
  const value = entries[index]?.value;
  if (value === undefined) return { rank: index+1, tied: false };
  const first = entries.findIndex(entry=>entry.value===value);
  return {
    rank: first+1,
    tied: entries.some((entry,i)=>i!==index && entry.value===value)
  };
}
