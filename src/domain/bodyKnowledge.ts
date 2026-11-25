import { orbitResolution, orbitResolutionText } from './orbitResolution.ts';
import { numberField, textField } from './types.ts';
import { stellarScanFacts } from './stellarScan.ts';
import { isAsteroidBeltCluster, orbitingBands } from './orbitingBands.ts';
import { beltPlaneDescription, beltPlaneForHost } from './beltOrientation.ts';
import { RING_RECIPE_VERSION, ringModel } from './planetaryRings.ts';
import { BELT_RECIPE_VERSION, beltProvenanceFacts, beltSystemModel } from './asteroidBelts.ts';
import type { OrbitingBand } from './orbitingBands.ts';
import type { BodyNode, BodyTree, RawScan } from './types.ts';

const AU_METRES = 149_597_870_700;
const LIGHT_SECOND_METRES = 299_792_458;
const EARTH_GRAVITY = 9.80665;
const EARTH_MASS_KG = 5.9722e24;

export interface BodyFact {
  label: string;
  value: string;
  note?: string;
}
export interface FactSection {
  title: string;
  facts: BodyFact[];
}
export interface BodyInsight {
  title: string;
  description: string;
  provenance: 'Journal' | 'Derived' | 'System comparison';
}
export interface BodyReport {
  classification: string;
  sections: FactSection[];
  insights: BodyInsight[];
}

const fmt = (value: number, decimals = 2) =>
  value.toLocaleString('en-US', { maximumFractionDigits: decimals });
const fact = (label: string, value: string, note?: string): BodyFact => ({ label, value, note });
const bool = (value: unknown): string | null =>
  typeof value === 'boolean' ? (value ? 'Yes' : 'No') : null;
const prettyName = (value: string) => value.replace(/^eRingClass_/i, '').replace(/_/g, ' ')
  .replace(/([a-z])([A-Z])/g, '$1 $2').trim();

export function isMoonBody(node: BodyNode, nodes: Map<number, BodyNode>): boolean {
  let id = node.parentId;
  const visited = new Set<number>();
  while (id !== null && !visited.has(id)) {
    visited.add(id);
    const parent = nodes.get(id);
    if (!parent) break;
    if (parent.kind === 'Planet') return true;
    if (parent.kind === 'Star') return false;
    id = parent.parentId;
  }
  return false;
}

export function terraformingLabel(state: string | null): string | null {
  const normalized = state?.trim().toLowerCase() ?? '';
  // "Candidate for terraforming" is not the active "Terraforming" state.
  if (normalized === 'terraformable' || normalized === 'candidate for terraforming') {
    return 'Terraformable';
  }
  if (normalized === 'terraforming') return 'Terraforming';
  if (normalized === 'terraformed') return 'Terraformed';
  return null;
}

/** The journal names the planetary composition; moon status comes from Parents. */
export function bodyClassLabel(node: BodyNode, nodes: Map<number, BodyNode>): string {
  if (node.kind === 'Star') {
    const raw = textField(node.scan, 'StarType');
    if (!raw) return 'Unclassified Star';
    const code = raw.trim().toUpperCase();
    if (code === 'N') return 'Neutron Star';
    if (code === 'H') return 'Black Hole';
    if (code === 'SUPERMASSIVEBLACKHOLE') return 'Supermassive Black Hole';
    if (code.startsWith('D')) return 'White Dwarf (' + raw + ')';
    if (code === 'TTS') return 'T Tauri Star';
    if (code === 'AEBE') return 'Herbig Ae/Be Star';
    if (/^W(N|NC|C|O)?$/.test(code)) return 'Wolf-Rayet Star (' + raw + ')';
    if (/^(C|CS|CN|CJ|CH|CHD)$/.test(code)) return 'Carbon Star (' + raw + ')';
    if (code === 'MS' || code === 'S') return 'S-type Star (' + raw + ')';
    if (code === 'X') return 'Exotic Star (X)';
    if (code === 'ROGUEPLANET') return 'Rogue Planet';
    if (code === 'NEBULA') return 'Nebula';
    if (code === 'STELLARREMNANTNEBULA') return 'Stellar Remnant Nebula';
    const giant = code.match(/^([ABFKM])_(BLUEWHITESUPERGIANT|WHITESUPERGIANT|REDSUPERGIANT|REDGIANT|ORANGEGIANT)$/);
    if (giant) {
      const name = ({
        BLUEWHITESUPERGIANT: 'Blue-White Supergiant', WHITESUPERGIANT: 'White Supergiant',
        REDSUPERGIANT: 'Red Supergiant', REDGIANT: 'Red Giant', ORANGEGIANT: 'Orange Giant'
      } as Record<string, string>)[giant[2]];
      return giant[1] + '-Class ' + name;
    }
    if (/^[OBAFGKMLTY][0-9]?$/.test(code)) return code[0] + '-Class Star';
    return raw + ' Star';
  }
  if (node.kind === 'Barycentre') return 'Orbital Barycentre';
  // Individual belt clusters are journal Scan bodies without a PlanetClass.
  if (isAsteroidBeltCluster(node)) return 'Asteroid Belt';
  if (node.kind !== 'Planet') return 'Unclassified Body';

  const moon = isMoonBody(node, nodes);
  const raw = textField(node.scan, 'PlanetClass') ?? '';
  const lower = raw.toLowerCase();
  let label: string;
  if (!raw) label = 'Unclassified ' + (moon ? 'Moon' : 'Planet');
  else if (lower.includes('earthlike') || lower.includes('earth-like')) label = moon ? 'Earth-like Moon' : 'Earth-like World';
  else if (lower.includes('water world')) label = moon ? 'Water Moon' : 'Water World';
  else if (lower.includes('ammonia world')) label = moon ? 'Ammonia Moon' : 'Ammonia World';
  else if (lower.includes('water giant')) label = 'Water Giant';
  else if (lower.includes('gas giant')) {
    const match = raw.match(/\bclass\s+(IV|III|II|I|V)\b/i);
    if (match) label = 'Class ' + match[1].toUpperCase() + ' Gas Giant';
    else if (lower.includes('ammonia based life')) label = 'Ammonia-Life Gas Giant';
    else if (lower.includes('water based life')) label = 'Water-Life Gas Giant';
    else if (lower.includes('helium')) label = 'Helium-rich Gas Giant';
    else label = 'Gas Giant';
  } else if (lower.includes('high metal content')) label = 'High Metal Content ' + (moon ? 'Moon' : 'Planet');
  else if (lower.includes('metal rich')) label = 'Metal-rich ' + (moon ? 'Moon' : 'Planet');
  else if (lower.includes('rocky ice')) label = 'Rocky-Ice ' + (moon ? 'Moon' : 'Planet');
  else if (lower.includes('icy')) label = 'Icy ' + (moon ? 'Moon' : 'Planet');
  else if (lower.includes('rocky')) label = 'Rocky ' + (moon ? 'Moon' : 'Planet');
  else label = raw.replace(/\s+body$/i, ' ' + (moon ? 'Moon' : 'Planet'));

  const terraform = terraformingLabel(textField(node.scan, 'TerraformState'));
  return terraform ? terraform + ' ' + label : label;
}

function addNumber(
  rows: BodyFact[], scan: RawScan, key: string, label: string,
  render: (value: number) => string, note?: string
): void {
  const value = numberField(scan, key);
  if (value !== null) rows.push(fact(label, render(value), note));
}
function addText(rows: BodyFact[], scan: RawScan, key: string, label: string): void {
  const value = textField(scan, key);
  if (value !== null) rows.push(fact(label, value));
}
function addBoolean(rows: BodyFact[], scan: RawScan, key: string, label: string): void {
  const value = bool(scan[key]);
  if (value !== null) rows.push(fact(label, value));
}
function period(seconds: number): string {
  const absolute = Math.abs(seconds);
  const rendered = absolute >= 86400 ? fmt(absolute / 86400, 3) + ' days'
    : absolute >= 3600 ? fmt(absolute / 3600, 2) + ' hours'
    : fmt(absolute, 1) + ' seconds';
  return rendered + (seconds < 0 ? ' (retrograde)' : '');
}
function listObjects(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(
    (entry): entry is Record<string, unknown> =>
      !!entry && typeof entry === 'object' && !Array.isArray(entry)
  ) : [];
}
function namedPercentRows(value: unknown): BodyFact[] {
  // Older journals may store materials as a name-to-percent object.
  const entries = Array.isArray(value) ? listObjects(value) :
    value && typeof value === 'object'
      ? Object.entries(value).map(([Name, Percent]) => ({ Name, Percent })) : [];
  return entries.flatMap(entry => {
    const name = textField(entry, 'Name');
    const percent = numberField(entry, 'Percent');
    return name && percent !== null ? [fact(prettyName(name), fmt(percent, 2) + '%')] : [];
  }).sort((a, b) => Number.parseFloat(b.value) - Number.parseFloat(a.value));
}
function signalSummary(value: unknown): string | null {
  const parts = listObjects(value).flatMap(entry => {
    const label = textField(entry, 'Type_Localised') ??
      textField(entry, 'Type')?.replace(/^\$SAA_SignalType_/, '').replace(/;$/, '');
    const count = numberField(entry, 'Count');
    return label && count !== null ? [fmt(count, 0) + ' ' + prettyName(label)] : [];
  });
  return parts.length ? parts.join(' · ') : null;
}
function organics(value: unknown): BodyFact[] {
  const byVariant = new Map<string, { name: string; stage: string; priority: number }>();
  for (const entry of listObjects(value)) {
    const genus = textField(entry, 'Genus_Localised') ??
      textField(entry, 'Genus') ?? '';
    const species = textField(entry, 'Species_Localised') ??
      textField(entry, 'Species') ?? '';
    const variant = textField(entry, 'Variant_Localised') ??
      textField(entry, 'Variant') ?? '';
    const stage = textField(entry, 'ScanType') ?? 'Recorded';
    const key = [genus, species, variant].join('|');
    const priority = /analyse/i.test(stage) ? 3 : /sample/i.test(stage) ? 2 : 1;
    if (species && (!byVariant.has(key) || byVariant.get(key)!.priority < priority)) {
      byVariant.set(key, { name: variant || species, stage, priority });
    }
  }
  return [...byVariant.values()].sort((a, b) => a.name.localeCompare(b.name))
    .map((item, i) => fact('Organic ' + (i + 1), item.name + ' (' + item.stage + ')'));
}

function systemInsights(node: BodyNode, tree: BodyTree): BodyInsight[] {
  const insights: BodyInsight[] = [];
  const scan = node.scan;
  if (isAsteroidBeltCluster(node)) insights.push({
    title: 'Asteroid belt cluster',
    description: 'The journal identifies this as a belt cluster, not a planet or moon. ' +
      'Its location is represented by the parent belt when radial data is available.',
    provenance: 'Journal'
  });
  const terraform = terraformingLabel(textField(scan, 'TerraformState'));
  if (terraform) insights.push({
    title: terraform, description: 'Terraforming state recorded in the journal.',
    provenance: 'Journal'
  });
  if (scan.TidalLock === true) insights.push({
    title: 'Tidally locked', description: 'The body is recorded as tidally locked.',
    provenance: 'Journal'
  });
  const volcanism = textField(scan, 'Volcanism');
  if (volcanism && !/^(none|no volcanism)$/i.test(volcanism)) insights.push({
    title: 'Volcanic activity', description: volcanism, provenance: 'Journal'
  });
  const bands = orbitingBands(scan);
  if (bands.rings.length) insights.push({
    title: 'Ringed body', description: fmt(bands.rings.length, 0) +
      ' confirmed ring band(s) recorded.', provenance: 'Journal'
  });
  if (bands.asteroidBelts.length) insights.push({
    title: 'Asteroid belts', description: fmt(bands.asteroidBelts.length, 0) +
      ' asteroid belt(s) recorded; these are not planetary rings.', provenance: 'Journal'
  });
  if (bands.unclassified.length) insights.push({
    title: 'Unclassified orbital structures',
    description: fmt(bands.unclassified.length, 0) +
      ' Scan.Rings record(s) without a recognizable Ring/Belt name; type not assumed.',
    provenance: 'Journal'
  });
  const reportedSignals = [
    ...listObjects(scan.FSSSignals),
    ...listObjects(scan.SAAObservations).flatMap(row => listObjects(row.Signals))
  ];
  const signalNames = reportedSignals.map(row => textField(row, 'Type_Localised') ??
    textField(row, 'Type') ?? '').join(' ').toLowerCase();
  if (signalNames.includes('biological')) insights.push({
    title: 'Biological signals', description: 'Biological signatures were recorded by FSS or surface scanning.',
    provenance: 'Journal'
  });
  if (organics(scan.OrganicObservations).length) insights.push({
    title: 'Organic specimens recorded', description:
      fmt(organics(scan.OrganicObservations).length, 0) +
      ' distinct organic varieties have journal entries.',
    provenance: 'Journal'
  });
  if (node.orbit.geometry && node.orbit.geometry.eccentricity >= 0.5) insights.push({
    title: 'Highly eccentric orbit', description: 'Recorded orbital eccentricity is ' +
      fmt(node.orbit.geometry.eccentricity, 3) + ' (threshold: 0.5).', provenance: 'Derived'
  });

  // Compare only bodies with recorded measurements, never unknown catalog
  // entries. This reports an observation among scans, not a universal record.
  const scanned = [...tree.nodes.values()].filter(body => !body.inferred);
  function rank(
    key: string, predicate: (body: BodyNode) => boolean,
    title: string, highest: boolean
  ): void {
    const candidates = scanned.filter(predicate)
      .map(body => ({ id: body.id, value: numberField(body.scan, key) }))
      .filter((row): row is { id: number; value: number } => row.value !== null);
    if (candidates.length < 2) return;
    const sorted = candidates.sort((a, b) => highest ? b.value - a.value : a.value - b.value);
    if (sorted[0].id === node.id && sorted[0].value !== sorted[1].value) {
      insights.push({ title, description: 'Among ' + candidates.length +
        ' bodies with recorded ' + key + ' in this system.',
        provenance: 'System comparison' });
    }
  }
  rank('Radius', body => body.kind === node.kind && body.kind !== 'Barycentre',
    'Largest scanned ' + (node.kind === 'Star' ? 'star' : 'world'), true);
  rank('SurfaceTemperature', body => body.kind === node.kind && body.kind !== 'Barycentre',
    'Hottest scanned ' + (node.kind === 'Star' ? 'star' : 'world'), true);
  rank('SurfaceTemperature', body => body.kind === node.kind && body.kind !== 'Barycentre',
    'Coldest scanned ' + (node.kind === 'Star' ? 'star' : 'world'), false);
  if (node.kind === 'Planet') {
    rank('SurfaceGravity', body => body.kind === 'Planet',
      'Highest-gravity scanned world', true);
    rank('MassEM', body => body.kind === 'Planet',
      'Most massive scanned world', true);
  }
  if (node.kind === 'Star') {
    rank('StellarMass', body => body.kind === 'Star',
      'Most massive scanned star', true);
  }
  return insights;
}

function bandFacts(bands: OrbitingBand[], type: 'Ring' | 'Belt' | 'Unclassified'): BodyFact[] {
  const facts: BodyFact[] = [];
  for (const [index, band] of bands.entries()) {
    const name = textField(band, 'Name') ?? 'Unnamed structure ' + (index + 1);
    const material = textField(band, 'RingClass');
    facts.push(fact(name, material ? prettyName(material) : 'Composition not recorded'));
    const inner = numberField(band, 'InnerRad');
    const outer = numberField(band, 'OuterRad');
    if (inner !== null) facts.push(fact('  Inner radius', fmt(inner / 1000, 0) + ' km'));
    if (outer !== null) facts.push(fact('  Outer radius', fmt(outer / 1000, 0) + ' km'));
    if (inner !== null && outer !== null && outer > inner) {
      facts.push(fact('  ' + type + ' width (derived)', fmt((outer - inner) / 1000, 0) + ' km'));
    }
    addNumber(facts, band, 'MassMT', '  ' + type + ' mass',
      value => fmt(value, 2) + ' million tonnes');
  }
  return facts;
}

/** M3 Priority 6: derived and illustrative ring-model values, clearly labelled. */
function ringModelFacts(node: BodyNode, tree: BodyTree): BodyFact[] {
  const model = ringModel(node.scan, node.kind, tree.address, node.id);
  if (!model) return [];
  const facts: BodyFact[] = [fact('Ring rendering', model.summary)];
  for (const ring of model.rings) {
    if (ring.surfaceDensityKgM2 !== null) facts.push(fact('  ' + ring.name + ' surface density (derived)',
      fmt(ring.surfaceDensityKgM2, ring.surfaceDensityKgM2 < 10 ? 2 : 0) + ' kg/m²', 'Mean Σ = MassMT / (π (OuterRad² − InnerRad²)).'));
    facts.push(fact('  ' + ring.name + ' optical depth (illustrative)', 'τ ≈ ' + fmt(ring.meanTau, ring.meanTau < 0.1 ? 3 : 2),
      ring.tauEstimate !== null
        ? 'Estimated from Σ under assumed particle size/density, display-compressed; not a measured optical depth.'
        : 'Illustrative default: no valid MassMT recorded.'));
  }
  if (model.rings.length) facts.push(fact('  Radial structure', 'Illustrative (' + RING_RECIPE_VERSION + ')',
    'Bands, ringlets and gaps are seeded from SystemAddress, BodyID and ring identity; recorded radii and the mass-derived mean are preserved. Rings assumed equatorial.'));
  for (const issue of model.issues) facts.push(fact('  Data check', issue.text));
  return facts;
}

/** M3 Priority 8: how each recorded belt is drawn, and what is not known. */
function beltModelFacts(node: BodyNode, tree: BodyTree): BodyFact[] {
  const model = beltSystemModel(node.scan, node.kind, tree.address, node.id);
  if (!model) return [];
  const facts: BodyFact[] = [fact('Belt rendering', 'Illustrative asteroid field within the recorded radii (' + BELT_RECIPE_VERSION + ')',
    'The journal records no individual asteroids: positions, sizes, clumps, sparse regions and the restrained thickness are seeded from SystemAddress, BodyID and belt identity. Lighting uses the physical per-star model. In LOG/EXAG view only, the part of a belt that would fall inside the exaggerated star is shifted outward (display only).')];
  for (const belt of model.belts) for (const item of beltProvenanceFacts(belt)) facts.push(fact(item.label, item.value, item.note));
  // Illustrative circular Keplerian particle motion from the RECORDED host mass only.
  const period = (s: number) => s >= 2 * 365.25 * 86400 ? fmt(s / (365.25 * 86400), 2) + ' yr' : s >= 2 * 86400 ? fmt(s / 86400, 1) + ' d' : fmt(s / 3600, 1) + ' h';
  if (model.gravity.gm === null) facts.push(fact('  Particle motion', 'Stationary', model.gravity.reason ?? 'Host mass unavailable; no orbital period invented.'));
  else for (const belt of model.belts) if (belt.motion) facts.push(fact('  ' + belt.name + ' particle periods (illustrative)',
    period(belt.motion.innerPeriodS) + ' (inner) – ' + period(belt.motion.outerPeriodS) + ' (outer)',
    'Circular Keplerian orbits, ω = √(GM/r³), GM from recorded ' + model.gravity.source + '; inner particles orbit faster. Individual asteroid eccentricities, inclinations and phases are not recorded.'));
  for (const issue of model.issues) facts.push(fact('  Data check', issue.text));
  return facts;
}

/** Read only observed fields, deriving clearly identified quantities from them. */
export function buildBodyReport(node: BodyNode, tree: BodyTree): BodyReport {
  const scan = node.scan;
  const sections: FactSection[] = [];
  const pushSection = (title: string, facts: BodyFact[]) => {
    if (facts.length) sections.push({ title, facts });
  };
  const physical: BodyFact[] = [fact('Classification', bodyClassLabel(node, tree.nodes))];
  addText(physical, scan, 'PlanetClass', 'Journal planet class');
  addText(physical, scan, 'StarType', 'Journal stellar type');
  addNumber(physical, scan, 'Radius', 'Radius', value => fmt(value / 1000, 0) + ' km');
  addNumber(physical, scan, 'Radius', 'Diameter (derived)', value =>
    fmt(value * 2 / 1000, 0) + ' km', 'Calculated from recorded radius.');
  addNumber(physical, scan, 'SurfaceTemperature', 'Surface temperature', value =>
    fmt(value, 0) + ' K (' + fmt(value - 273.15, 1) + ' °C)');
  addNumber(physical, scan, 'DistanceFromArrivalLS', 'Distance from arrival', value =>
    fmt(value, 2) + ' light-seconds');
  if (node.kind === 'Star') {
    const stellar = stellarScanFacts(scan);
    if (stellar.spectralDesignation) physical.push(fact('Spectral designation (journal)',
      stellar.spectralDesignation,
      'Combined from recorded StarType, Subclass and Luminosity fields; no inferred MK subtype.'));
    if (stellar.bolometricLuminositySolar !== null) physical.push(fact(
      'Bolometric luminosity (derived)',
      stellar.bolometricLuminositySolar.toPrecision(4) + ' solar luminosities',
      'Approximate R²T⁴ estimate from recorded radius and effective temperature. Distinct from the journal Luminosity class and AbsoluteMagnitude.'));
    addNumber(physical, scan, 'StellarMass', 'Stellar mass', value => fmt(value, 4) + ' solar masses');
    addNumber(physical, scan, 'Age_MY', 'Stellar age', value =>
      value >= 1000 ? fmt(value / 1000, 3) + ' billion years' : fmt(value, 0) + ' million years');
    addNumber(physical, scan, 'Subclass', 'Spectral subclass', value => fmt(value, 0));
    addText(physical, scan, 'Luminosity', 'Luminosity class');
    addNumber(physical, scan, 'AbsoluteMagnitude', 'Absolute magnitude', value => fmt(value, 3));
  } else if (node.kind === 'Planet') {
    addNumber(physical, scan, 'MassEM', 'Mass', value => fmt(value, 4) + ' Earth masses');
    addNumber(physical, scan, 'SurfaceGravity', 'Surface gravity', value =>
      fmt(value / EARTH_GRAVITY, 3) + ' g (' + fmt(value, 3) + ' m/s²)');
    const mass = numberField(scan, 'MassEM');
    const radius = numberField(scan, 'Radius');
    if (mass !== null && mass > 0 && radius !== null && radius > 0) {
      const density = mass * EARTH_MASS_KG / (4 / 3 * Math.PI * radius ** 3);
      if (Number.isFinite(density)) {
        physical.push(fact('Bulk density (derived)', fmt(density, 0) + ' kg/m³',
          'Calculated from journal mass and radius; assumes a spherical body.'));
      }
    }
  }
  addNumber(physical, scan, 'RotationPeriod', 'Rotation period', period);
  addNumber(physical, scan, 'AxialTilt', 'Axial tilt', value =>
    fmt(value * 180 / Math.PI, 2) + '°', 'Journal AxialTilt is in radians.');
  pushSection('PHYSICAL CHARACTERISTICS', physical);

  if (node.kind === 'Planet') {
    const environment: BodyFact[] = [];
    addText(environment, scan, 'TerraformState', 'Terraforming state');
    addBoolean(environment, scan, 'Landable', 'Landable');
    addBoolean(environment, scan, 'TidalLock', 'Tidally locked');
    addText(environment, scan, 'Atmosphere', 'Atmosphere');
    addText(environment, scan, 'AtmosphereType', 'Atmosphere type');
    addNumber(environment, scan, 'SurfacePressure', 'Surface pressure', value =>
      fmt(value, 0) + ' Pa (' + fmt(value / 101325, 4) + ' atm)');
    addText(environment, scan, 'Volcanism', 'Volcanism');
    addText(environment, scan, 'ReserveLevel', 'Reserve level');
    pushSection('ENVIRONMENT & SURFACE', environment);
    pushSection('ATMOSPHERIC COMPOSITION', namedPercentRows(scan.AtmosphereComposition));
    const composition: BodyFact[] = [];
    if (scan.Composition && typeof scan.Composition === 'object' &&
        !Array.isArray(scan.Composition)) {
      for (const [label, fraction] of Object.entries(scan.Composition as Record<string, unknown>)) {
        if (typeof fraction === 'number' && Number.isFinite(fraction)) {
          composition.push(fact(prettyName(label),
            fraction >= 0 && fraction <= 1 ? fmt(fraction * 100, 2) + '%' : fmt(fraction, 4)));
        }
      }
    }
    pushSection('SOLID COMPOSITION', composition);
    pushSection('SURFACE MATERIALS', namedPercentRows(scan.Materials));
  }

  const orbital: BodyFact[] = [];
  const parent = node.parentId === null ? null : tree.nodes.get(node.parentId);
  orbital.push(fact('Parent', parent?.name ?? (node.parentId === null
    ? 'System reference' : 'Unresolved parent')));
  orbital.push(fact('Orbit data', node.orbit.quality === 'full' ? 'Geometry and phase available'
    : node.orbit.quality === 'geometryOnly' ? 'Geometry only; position unverified'
    : 'Orbital geometry unavailable'));
  const resolution = orbitResolution(tree, node.id);
  if (resolution?.kind === 'inherited' || resolution?.kind === 'unanchored')
    orbital.push(fact('Position', orbitResolutionText(resolution) ?? 'Unresolved'));
  const axis = numberField(scan, 'SemiMajorAxis');
  const eccentricity = numberField(scan, 'Eccentricity');
  if (axis !== null && axis > 0) {
    orbital.push(fact('Semi-major axis', fmt(axis / AU_METRES, 6) + ' AU (' +
      fmt(axis / LIGHT_SECOND_METRES, 3) + ' ls)'));
    if (eccentricity !== null && eccentricity >= 0 && eccentricity < 1) {
      orbital.push(fact('Periapsis distance (derived)',
        fmt(axis * (1 - eccentricity) / 1000, 0) + ' km'));
      orbital.push(fact('Apoapsis distance (derived)',
        fmt(axis * (1 + eccentricity) / 1000, 0) + ' km'));
    }
  }
  addNumber(orbital, scan, 'OrbitalPeriod', 'Orbital period', period);
  addNumber(orbital, scan, 'Eccentricity', 'Eccentricity', value => fmt(value, 6));
  addNumber(orbital, scan, 'OrbitalInclination', 'Inclination', value => fmt(value, 3) + '°');
  addNumber(orbital, scan, 'AscendingNode', 'Ascending node', value => fmt(value, 3) + '°');
  addNumber(orbital, scan, 'Periapsis', 'Argument of periapsis', value => fmt(value, 3) + '°');
  addNumber(orbital, scan, 'MeanAnomaly', 'Mean anomaly at scan', value => fmt(value, 3) + '°');
  if (node.orbit.reason) orbital.push(fact('Data limitation', node.orbit.reason));
  pushSection('ORBITAL MECHANICS', orbital);

  // The journal's Rings collection includes asteroid belts. Keep their
  // measurements, but report them separately from genuine ring bands.
  const bands = orbitingBands(scan);
  pushSection('RINGS', [...bandFacts(bands.rings, 'Ring'), ...ringModelFacts(node, tree)]);
  const beltFacts = bandFacts(bands.asteroidBelts, 'Belt');
  for (const [index, belt] of bands.asteroidBelts.entries()) {
    const name = textField(belt, 'Name') ?? 'Belt ' + (index + 1);
    beltFacts.push(fact(name + ' placeholder plane',
      beltPlaneDescription(beltPlaneForHost(tree, node.id, belt)),
      'Display orientation only; the belt inclination and eccentricity are not measured.'));
  }
  beltFacts.push(...beltModelFacts(node, tree));
  pushSection('ASTEROID BELTS', beltFacts);
  if (bands.unclassified.length) {
    pushSection('UNCLASSIFIED ORBITAL STRUCTURES', [
      fact('Classification unavailable', 'Journal name does not identify Ring or Belt'),
      ...bandFacts(bands.unclassified, 'Unclassified')
    ]);
  }

  const exploration: BodyFact[] = [];
  addText(exploration, scan, 'ScanType', 'Scan type');
  addText(exploration, scan, 'timestamp', 'Last Scan event');
  addBoolean(exploration, scan, 'WasDiscovered', 'Previously discovered');
  addBoolean(exploration, scan, 'WasMapped', 'Previously mapped');
  addBoolean(exploration, scan, 'MappedByPlayer', 'Mapped by this journal');
  addNumber(exploration, scan, 'MappingProbesUsed', 'Mapping probes used', value => fmt(value, 0));
  addNumber(exploration, scan, 'MappingEfficiencyTarget', 'Efficiency target', value => fmt(value, 0));
  addText(exploration, scan, 'MappingTimestamp', 'Mapping event');
  addText(exploration, scan, 'FSSSignalsTimestamp', 'FSS signals recorded');
  exploration.push(fact('Body ID', String(node.id)));
  exploration.push(fact('System address', tree.address, 'Exact decimal 64-bit identifier.'));
  exploration.push(fact('Known direct satellites', fmt(node.children.length, 0),
    'Includes inferred hierarchy nodes, not necessarily all bodies in the system.'));
  pushSection('EXPLORATION RECORD', exploration);

  const signals: BodyFact[] = [];
  const fss = signalSummary(scan.FSSSignals);
  if (fss) signals.push(fact('FSS body signals', fss));
  for (const observation of listObjects(scan.SAAObservations)) {
    const source = textField(observation, 'BodyName') ?? node.name;
    const summary = signalSummary(observation.Signals);
    if (summary) signals.push(fact(source, summary));
    const genera = listObjects(observation.Genuses).map(genus =>
      textField(genus, 'Genus_Localised') ?? textField(genus, 'Genus')).filter(
      (name): name is string => !!name);
    if (genera.length) signals.push(fact('  Reported genera', genera.join(', ')));
  }
  signals.push(...organics(scan.OrganicObservations));
  pushSection('SIGNALS & ORGANIC LIFE', signals);

  return { classification: bodyClassLabel(node, tree.nodes), sections,
    insights: systemInsights(node, tree) };
}
