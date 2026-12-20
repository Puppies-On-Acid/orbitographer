/**
 * Presentation helpers for community (Spansh) data.
 *
 * Pure text only. Values arrive already normalized by the native side into
 * journal field names and journal units (metres, seconds, kelvin, degrees,
 * radians, pascals, m/s²); nothing here converts, guesses or fills values.
 */
import type { BodyCommunity, CommunitySearch, SystemCommunity, SystemSnapshot } from './types.ts';
import { distanceLy, galacticContextFor, type GalacticPositionRecord } from './galacticCoordinates.ts';

export const COMMUNITY_CREDIT = 'Community data: Spansh (spansh.co.uk), built from player uploads via EDDN.';

/** Journal key → reader label with the journal unit. Unknown keys show as is. */
const LABELS: Record<string, string> = {
  '@name': 'Name',
  '@kind': 'Body type',
  SemiMajorAxis: 'Semi-major axis (m)',
  Eccentricity: 'Eccentricity',
  OrbitalInclination: 'Inclination (°)',
  Periapsis: 'Argument of periapsis (°)',
  AscendingNode: 'Ascending node (°)',
  OrbitalPeriod: 'Orbital period (s)',
  MeanAnomaly: 'Mean anomaly (°)',
  MeanAnomalyTimestamp: 'Mean anomaly sampled (UTC)',
  Parents: 'Parents',
  DistanceFromArrivalLS: 'Distance from arrival (ls)',
  SurfaceTemperature: 'Surface temperature (K)',
  RotationPeriod: 'Rotation period (s)',
  AxialTilt: 'Axial tilt (rad)',
  Rings: 'Rings and belts',
  StarType: 'Star type',
  Subclass: 'Subclass',
  Luminosity: 'Luminosity class',
  StellarMass: 'Stellar mass (solar masses)',
  Radius: 'Radius (m)',
  AbsoluteMagnitude: 'Absolute magnitude',
  Age_MY: 'Age (million years)',
  PlanetClass: 'Planet class',
  MassEM: 'Mass (Earth masses)',
  SurfaceGravity: 'Surface gravity (m/s²)',
  SurfacePressure: 'Surface pressure (Pa)',
  Landable: 'Landable',
  TidalLock: 'Tidally locked',
  Volcanism: 'Volcanism',
  AtmosphereType: 'Atmosphere type',
  Atmosphere: 'Atmosphere',
  AtmosphereComposition: 'Atmosphere composition',
  Composition: 'Solid composition',
  Materials: 'Materials',
  TerraformState: 'Terraform state',
  ReserveLevel: 'Reserve level'
};

export function communityFieldLabel(key: string): string {
  return LABELS[key] ?? key;
}

function number(value: number): string {
  if (!Number.isFinite(value)) return String(value);
  const abs = Math.abs(value);
  if (abs !== 0 && (abs >= 1e7 || abs < 1e-3)) return value.toExponential(4);
  return String(Number(value.toPrecision(7)));
}

/** Short, faithful text for a journal-shaped value. Empty text is the journal's "none". */
export function formatCommunityValue(value: unknown): string {
  if (value === null || value === undefined) return 'not recorded';
  if (typeof value === 'number') return number(value);
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (typeof value === 'string') return value === '' ? 'none' : value;
  if (Array.isArray(value)) {
    if (value.length === 0) return 'none';
    return value.map(item => {
      if (item && typeof item === 'object' && 'Name' in item && 'Percent' in item) {
        const row = item as { Name: unknown; Percent: unknown };
        return `${String(row.Name)} ${typeof row.Percent === 'number' ? number(row.Percent) : String(row.Percent)}%`;
      }
      if (item && typeof item === 'object' && 'Name' in item) return String((item as { Name: unknown }).Name);
      if (item && typeof item === 'object') return Object.entries(item).map(([k, v]) => `${k} ${String(v)}`).join(' ');
      return formatCommunityValue(item);
    }).join(', ');
  }
  if (typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>).map(([k, v]) => `${k} ${formatCommunityValue(v)}`).join(', ');
  }
  return String(value);
}

/** `YYYY-MM-DD` of a UTC timestamp, or the raw text when it is not one. */
export function utcDay(stamp: string | null): string {
  if (!stamp) return 'unknown';
  return /^\d{4}-\d{2}-\d{2}T/.test(stamp) ? stamp.slice(0, 10) : stamp;
}

export function formatStorage(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GiB`;
}

function bodies(n: number): string {
  return n === 1 ? '1 body' : `${n} bodies`;
}

/** Field label without its unit, for counts ("Mean anomaly", not "Mean anomaly (°)"). */
function fieldName(key: string): string {
  return communityFieldLabel(key).replace(/ \([^)]*\)$/, '');
}

/**
 * The missing-info findings as short reader lines, one per kind, so the
 * list stays a few lines long however many bodies the system has.
 */
export function missingInfoLines(community: SystemCommunity): string[] {
  const missing = community.missing;
  const lines: string[] = [];
  if (missing.bodyCountUnknown) lines.push('No FSS body count in your journals, so completeness cannot be checked');
  if (missing.bodiesMissing) {
    const { recorded, known } = missing.bodiesMissing;
    lines.push(`FSS found ${recorded} stars and planets; ${known} are in your journals`);
  }
  for (const { field, bodies: n } of missing.fields) lines.push(`${fieldName(field)} missing on ${bodies(n)}`);
  if (missing.parentsMissing > 0) {
    lines.push(missing.parentsMissing === 1
      ? '1 parent body or barycentre has no journal record'
      : `${missing.parentsMissing} parent bodies or barycentres have no journal record`);
  }
  if (missing.unscannedBodies > 0) lines.push(`${bodies(missing.unscannedBodies)} known only from signals, never scanned`);
  return lines;
}

/**
 * P3: what turning community data on sends, in the settings panel. Keep in
 * step with `src-tauri/src/external_data/live.rs` (the only network code).
 */
export const COMMUNITY_NETWORK_DISCLOSURE =
  'When on, opening a system that your journals leave incomplete asks Spansh for it once (at most one request per second and ten per minute); the answer is kept, so revisits never ask again. A request sends only the system\'s address, along with your IP address and Orbitographer\'s name and version. Searching Spansh by name (the ◇ Spansh search beside the system picker) sends the text you type, only when you press Search. Nothing from your journals, and no commander name, is ever sent. Off: Orbitographer never connects to the internet.';

/** One-line overview of a system's community data. */
export function communitySummary(community: SystemCommunity): string {
  if (community.status === 'none') {
    return community.missingInfo
      ? 'No Spansh data stored for this system; your journal record is incomplete.'
      : 'No Spansh data stored; your journal record has nothing Spansh could add.';
  }
  if (community.status === 'notFound') return `Spansh has no record of this system (checked ${utcDay(community.retrievedAt)}).`;
  if (community.communityOnlySystem) {
    const bodies = community.communityOnlyBodies;
    return bodies > 0
      ? `Not in your journals: everything in this system comes from Spansh (${bodies} ${bodies === 1 ? 'body' : 'bodies'}, data from ${utcDay(community.retrievedAt)}).`
      : `Not in your journals: Spansh knows this system's position but no bodies (data from ${utcDay(community.retrievedAt)}).`;
  }
  const parts = [
    community.filledFields === 1 ? '1 field filled' : `${community.filledFields} fields filled`,
    ...(community.conflicts > 0 ? [`${community.conflicts} kept from your journal where Spansh differs`] : []),
    ...(community.communityOnlyBodies > 0
      ? [`${community.communityOnlyBodies} ${community.communityOnlyBodies === 1 ? 'body' : 'bodies'} known only to Spansh, marked ◇ (hidden in Recorded Data Only)`]
      : [])
  ];
  return `Spansh data from ${utcDay(community.retrievedAt)}: ${parts.join(' · ')}.`;
}

/** Rows for the inspector: filled fields first, then disagreements. */
export function bodyCommunityRows(community: BodyCommunity, scan: Record<string, unknown>, name: string, kind: string) {
  const filled = community.filled.map(key => ({
    key,
    label: communityFieldLabel(key),
    value: formatCommunityValue(key === '@name' ? name : key === '@kind' ? kind : scan[key])
  }));
  const conflicts = community.conflicts.map(conflict => ({
    key: conflict.key,
    label: communityFieldLabel(conflict.key),
    journal: formatCommunityValue(conflict.journal),
    community: formatCommunityValue(conflict.community)
  }));
  return { filled, conflicts };
}

/**
 * P2b: whether `id` is a body of this snapshot, journal or community-only, so
 * a selected community body survives a refresh. Null is never a body.
 */
export function snapshotHasBody(snapshot: SystemSnapshot, id: number | null): boolean {
  if (id === null) return false;
  return snapshot.bodies.some(body => body.id === id) || (snapshot.communityBodies ?? []).some(body => body.id === id);
}

/** P3: the live state of the automatic or manual Spansh request for the shown system. */
export type CommunityFetchState =
  | { kind: 'idle' }
  | { kind: 'fetching' }
  | { kind: 'waiting' }
  | { kind: 'failed'; message: string };

/** One reader line for the request state, or null when there is nothing to say. */
export function communityFetchLine(state: CommunityFetchState): string | null {
  switch (state.kind) {
    case 'fetching': return 'Asking Spansh for this system…';
    case 'waiting': return 'Waiting a moment to stay within Spansh\'s request limits…';
    case 'failed': return `Spansh request failed: ${state.message}`;
    default: return null;
  }
}

/**
 * Whether opening this system should ask Spansh automatically: only while
 * community data is on (the native side attaches `community` only then),
 * only when nothing is stored for it, and only when the journal record has
 * missing information (owner decision 2026-12-13).
 */
export function shouldAutoFetch(system: SystemSnapshot): boolean {
  const community = system.community;
  return !!community && community.status === 'none' && community.missingInfo;
}

/**
 * P4: distance in light years from the shown system to a search result, when
 * the shown system has a known position (journal StarPos or, for a
 * community-only system, Spansh's); null otherwise. Never guessed.
 */
export function searchResultDistanceLy(
  viewing: { address: string; galacticPosition?: GalacticPositionRecord | null },
  result: { x: number; y: number; z: number }
): number | null {
  const context = galacticContextFor(viewing);
  if (context.status !== 'known') return null;
  if (![result.x, result.y, result.z].every(Number.isFinite)) return null;
  return distanceLy(context.position, { x: result.x, y: result.y, z: result.z });
}

/** P4: the reader line for a Spansh search's state, or null when there is nothing to say. */
export function communitySearchLine(search: CommunitySearch | null, pending: boolean): string | null {
  if (pending) return 'Searching Spansh…';
  if (!search) return null;
  switch (search.outcome) {
    case 'off': return 'Turn on community data in View Settings to search Spansh.';
    case 'invalid': return search.message ?? 'That search cannot be sent.';
    case 'rateLimited': return 'Waiting a moment to stay within Spansh\'s request limits; try again shortly.';
    case 'failed': return `Spansh search failed: ${search.message ?? 'unknown error'}`;
    case 'found':
      if (search.results.length === 0) return 'Spansh found no matching systems.';
      return search.count > search.results.length
        ? `${search.results.length} of ${search.count >= 10000 ? '10,000+' : search.count.toLocaleString('en-US')} matches shown; refine the name to narrow them.`
        : null;
  }
}
