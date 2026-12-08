import { DISCOVERY_THRESHOLDS, type DiscoveryOverrides } from './discoveryPreferences.ts';

/** Presentation for authoritative native discovery results. */
export type DiscoveryGroup = 'Exploration' | 'Interesting Quirks';
export interface DiscoveryCriterion {
  id: string;
  label: string;
  section: 'rings' | 'physical' | 'orbits' | 'landable' | 'stellar' | 'giants';
  group: DiscoveryGroup;
  detail: string;
  scope?: 'system';
}
export const DISCOVERY_CRITERIA: readonly DiscoveryCriterion[] = [
  {"id":"discovery:wide_ring","label":"Wide rings","section":"rings","group":"Interesting Quirks","detail":"Derived from valid recorded ring radii and host radius."},
  {"id":"discovery:cold","label":"Extremely cold body","section":"physical","group":"Interesting Quirks","detail":"Requires positive recorded world temperature."},
  {"id":"discovery:eccentric","label":"Highly eccentric orbit","section":"orbits","group":"Interesting Quirks","detail":"Requires valid recorded elliptic eccentricity."},
  {"id":"discovery:large_landable","label":"Large landable","section":"landable","group":"Exploration","detail":"Explicit landability with a valid recorded radius."},
  {"id":"discovery:high_g_landable","label":"High-gravity landable","section":"landable","group":"Exploration","detail":"Explicit landability with positive recorded surface gravity."},
  {"id":"discovery:eccentric_landable","label":"Eccentric landable","section":"landable","group":"Exploration","detail":"Explicit landability with valid recorded elliptic eccentricity."},
  {"id":"discovery:rapid_rotation","label":"Rapid non-locked rotation","section":"physical","group":"Interesting Quirks","detail":"Requires explicit non-lock and a nonzero absolute rotation period."},
  {"id":"discovery:ringed_landable","label":"Ringed landable","section":"landable","group":"Exploration","detail":"Landable with a recorded named ring"},
  {"id":"discovery:tiny","label":"Tiny body","section":"physical","group":"Interesting Quirks","detail":"Requires a positive recorded world radius."},
  {"id":"discovery:taylor_ring","label":"Taylor's ring candidate","section":"rings","group":"Interesting Quirks","detail":"Derived from valid recorded ring radii and host radius. Candidate screening convention."},
  {"id":"discovery:ringed_star","label":"Ringed star","section":"rings","group":"Interesting Quirks","detail":"Star with a recorded named ring"},
  {"id":"discovery:fast_orbit","label":"Fast orbit","section":"orbits","group":"Interesting Quirks","detail":"Requires a positive recorded orbital period."},
  {"id":"discovery:extreme_tilt","label":"Extreme axial tilt","section":"physical","group":"Interesting Quirks","detail":"Requires valid recorded axial tilt."},
  {"id":"discovery:retrograde","label":"Retrograde orbit","section":"orbits","group":"Interesting Quirks","detail":"Recorded absolute orbital inclination above 90 and at most 180 degrees; reference frame"},
  {"id":"discovery:ringed_earth","label":"Ringed Earth-like world","section":"rings","group":"Exploration","detail":"Earth-like world with a recorded named ring"},
  {"id":"discovery:ringed_water","label":"Ringed water world","section":"rings","group":"Exploration","detail":"Water world with a recorded named ring"},
  {"id":"discovery:rel_close_parent","label":"Close parent approach","section":"orbits","group":"Interesting Quirks","detail":"Derived periapsis around a resolved physical parent, excluding overlap of recorded spheres."},
  {"id":"discovery:rel_close_ring","label":"Close parent-ring candidate","section":"rings","group":"Interesting Quirks","detail":"Derived radial orbit-to-ring clearance; actual ring plane unknown."},
  {"id":"discovery:rel_close_belt","label":"Close asteroid-belt candidate","section":"rings","group":"Interesting Quirks","detail":"Derived radial orbit-to-belt clearance; actual belt plane unknown."},
  {"id":"discovery:rel_close_binary","label":"Close binary candidate","section":"orbits","group":"Interesting Quirks","detail":"Modeled periapsis for a compatible pair."},
  {"id":"discovery:rel_contact_binary","label":"Contact binary candidate","section":"orbits","group":"Interesting Quirks","detail":"Compatible pair; modeled minimum center separation at most combined radii, not a confirmed contact"},
  {"id":"discovery:rel_equal_binary","label":"Nearly equal-sized binary","section":"orbits","group":"Interesting Quirks","detail":"Derived radius ratio for a compatible pair."},
  {"id":"discovery:rel_inclined_landable","label":"Inclined landable near rings","section":"landable","group":"Exploration","detail":"Explicit landability and a valid parent ring. Inclination is relative to the journal reference plane."},
  {"id":"discovery:rel_shepherd","label":"Shepherd moon candidate","section":"rings","group":"Interesting Quirks","detail":"Entire moon orbit, including its radius, lies within a recorded parent ring's outer boundary; includes enclosed gaps; confinement unconfirmed"},
  {"id":"discovery:rel_nested_moon","label":"Nested moon","section":"orbits","group":"Interesting Quirks","detail":"Recorded direct moon parent itself orbits a planet"},
  {"id":"discovery:rel_landable_parent","label":"Moon of a landable world","section":"landable","group":"Exploration","detail":"Recorded direct planetary parent explicitly landable"},
  {"id":"discovery:rel_uncommon_secondary","label":"Uncommon secondary star","section":"stellar","group":"Interesting Quirks","detail":"Selected uncommon spectral type; positive arrival distance and a unique zero-distance arrival star"},
  {"id":"discovery:rel_trojan","label":"Trojan candidate","section":"orbits","group":"Interesting Quirks","detail":"Near-circular co-orbiters of the same parent, compatible planes and periods; modeled phase separation 50â€“70 degrees, stability unconfirmed"},
  {"id":"discovery:rel_guardian_site","label":"Guardian sites / ruins","section":"landable","group":"Exploration","detail":"Positive explicit Guardian site signal from recorded planetary FSS/SAA observations; precise ruins or structure subtype unconfirmed"},
  {"id":"discovery:rel_hot_jupiter","label":"Hot Jupiter candidate","section":"physical","group":"Interesting Quirks","detail":"Recorded gas giant on a resolved, non-overlapping orbit around a luminous star."},
  {"id":"discovery:rel_multistar_eclipse","label":"Multiple-star eclipse candidate","section":"stellar","group":"Interesting Quirks","detail":"Resolved physical orbits show overlapping stellar discs or two occulted stars from this world's centre at a sampled epoch; not an exhaustive eclipse forecast"},
  {"id":"discovery:rel_full_fsd_materials","label":"Full FSD injection materials","scope":"system","section":"landable","group":"Exploration","detail":"All eight historical/current recipe-union raw materials recorded across landable worlds in this system."},
  {"id":"discovery:ggg_observed","label":"Green Gas Giant (your observation)","section":"giants","group":"Exploration","detail":"You recorded this exact body as green in Orbitographer. Local observation, not a journal fact; edit or retract it in the body inspector."},
  {"id":"discovery:ggg_catalogued","label":"Green Gas Giant (EDGGG catalogue)","section":"giants","group":"Exploration","detail":"Listed in the bundled EDGGG confirmed-GGG catalogue and matched to this scanned body by name, recorded StarPos and class. Catalogue data: EDGGG (https://ed-ggg.github.io/edggg/)."},
  {"id":"discovery:ggg_predicted","label":"Green Gas Giant (predicted)","section":"giants","group":"Exploration","detail":"Deterministic exact crack hit under the published EDGGG appearance rule (model of game behaviour, ggg-predictor-1). Not a confirmed observation."},
  {"id":"discovery:ggg_candidate","label":"Green Gas Giant candidate (uncertain)","section":"giants","group":"Exploration","detail":"Crack hit that a hidden random adjustment may change, or an outcome that flips within journal rounding or float32 precision. Uncertain; always-randomized giants are not listed."},
  {"id":"discovery:rel_temperature_variation","label":"Extreme temperature variation candidate","section":"orbits","group":"Interesting Quirks","detail":"Modeled irradiation contrast for a direct orbit around the sole known luminous star. Surface temperature changes are unmeasured."},
];
const BY_ID = new Map(DISCOVERY_CRITERIA.map(criterion => [criterion.id, criterion]));
export function discoveryCriterion(id: string): DiscoveryCriterion | undefined {
  return BY_ID.get(id);
}

export function discoveryDetail(criterion: DiscoveryCriterion, values: DiscoveryOverrides): string {
  const limits = DISCOVERY_THRESHOLDS.filter(row => row.facet === criterion.id).map(row =>
    row.label + ' ' + (values[row.key] ?? row.defaultValue).toLocaleString('en-US', { maximumFractionDigits: 12 })
    + (row.unit ? ' ' + row.unit : ''));
  return limits.length ? criterion.detail + ' ' + limits.join(' · ') + '.' : criterion.detail;
}
