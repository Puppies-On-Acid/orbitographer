/**
 * M3 Priority 9 Phase C1: EDAstro Nebulae Coordinates Catalogue.
 *
 * Source: EDAstro Nebulae Coordinates Catalogue, credit EDAstro, CMDR Orvidius
 * and CMDR Marx. The owner reports the catalogue owner's permission to
 * integrate it into Orbitographer (2026-11-19 clarification); that does NOT
 * extend to offering the catalogue as an independent public download.
 *
 * Pure module: parsing, validation, identity and spatial lookup only. No
 * Three.js, no orbit/LOG/REAL code.
 *
 * ## Data rules
 * - Rows are reference POINTS in Elite galactic coordinates (light years,
 *   left-handed StarPos frame, Sol at the origin). They carry no radius,
 *   shape, brightness or distance uncertainty.
 * - `Name` (catalogue designation, possibly decorated, e.g. "Aemonz WZ-Y
 *   e6771 (Lazurite Nebula)") and `System` (the associated reference star
 *   system) are distinct; never treat them as synonyms.
 * - `Type` is preserved verbatim: `real`, `procgen` or `planetary`.
 * - `RegionID` is an EDAstro region index, not an extent.
 * - Stable identity is the exact `Name` (unique in the snapshot).
 */

export const NEBULA_TYPES = ['real', 'procgen', 'planetary'] as const;
export type NebulaType = typeof NEBULA_TYPES[number];

export const NEBULA_CSV_HEADER = ['Name', 'System', 'X', 'Y', 'Z', 'Type', 'RegionID'] as const;
export const NEBULA_RUNTIME_FORMAT = 'orbitographer-nebula-catalogue';
export const NEBULA_RUNTIME_FORMAT_VERSION = 1;
export const NEBULA_CATALOGUE_CREDIT = 'EDAstro, CMDR Orvidius and CMDR Marx';

export interface SnapshotExpectation {
  readonly title: string; readonly url: string; readonly sha256: string; readonly bytes: number; readonly rows: number;
  readonly counts: Readonly<Record<'real' | 'procgen' | 'planetary', number>>;
}
/** The validated EDAstro snapshot this build integrates. */
export const EDASTRO_SNAPSHOT: SnapshotExpectation = Object.freeze({
  title: 'EDAstro Nebulae Coordinates Catalogue',
  url: 'https://edastro.com/mapcharts/files/nebulae-coordinates.csv',
  sha256: '862b9447a86fc6f3550bd4d752dfad45feaf1c1e8e8e6f0ced4e4b6aa42938e3',
  bytes: 474354,
  rows: 5875,
  counts: Object.freeze({ real: 182, procgen: 166, planetary: 5527 })
});

/** Elite StarPos components are bounded well inside this (Phase A rule). */
const MAX_ABS_LY = 100_000;

export interface NebulaEntry {
  /** Stable catalogue identity: the exact `Name`. */
  readonly id: string;
  /** Row order in the source snapshot (deterministic tie-break only). */
  readonly index: number;
  readonly name: string;
  readonly system: string;
  readonly type: NebulaType;
  readonly regionId: number;
  /** Elite galactic coordinates (ly), exactly as catalogued. */
  readonly position: { readonly x: number; readonly y: number; readonly z: number };
}

export interface NebulaCatalogue {
  readonly version: string;
  readonly sourceSha256: string;
  readonly credit: string;
  readonly entries: readonly NebulaEntry[];
  readonly counts: Readonly<Record<NebulaType, number>>;
}

export class NebulaCatalogueError extends Error {
  readonly diagnostics: readonly string[];
  constructor(message: string, diagnostics: readonly string[] = []) {
    super(diagnostics.length ? `${message}: ${diagnostics.slice(0, 8).join('; ')}` : message);
    this.name = 'NebulaCatalogueError';
    this.diagnostics = diagnostics;
  }
}

// ---------------------------------------------------------------------------
// CSV (RFC 4180 subset: quoted fields, doubled quotes, CRLF or LF records).
// ---------------------------------------------------------------------------
export function parseCsvRecords(text: string): string[][] {
  const records: string[][] = [];
  let field = '', record: string[] = [], quoted = false, i = 0;
  if (text.charCodeAt(0) === 0xfeff) i = 1; // tolerate a BOM; the snapshot has none
  for (; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += ch;
    } else if (ch === '"' && field === '') quoted = true;
    else if (ch === ',') { record.push(field); field = ''; }
    else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      record.push(field); field = '';
      records.push(record); record = [];
    } else field += ch;
  }
  if (quoted) throw new NebulaCatalogueError('Unterminated quoted CSV field');
  if (field !== '' || record.length) { record.push(field); records.push(record); }
  return records.filter(r => !(r.length === 1 && r[0] === ''));
}

/** A strict decimal number as written in the CSV (no exponent, no blanks). */
const DECIMAL = /^-?(?:\d+)(?:\.\d+)?$/;

export interface ParsedNebulaRow {
  readonly name: string; readonly system: string;
  readonly x: number; readonly y: number; readonly z: number;
  readonly type: NebulaType; readonly regionId: number;
  /** Original coordinate text, for exactness checks. */
  readonly text: { readonly x: string; readonly y: string; readonly z: string };
}

/**
 * Parse and validate the EDAstro CSV by HEADER NAME (no column-order
 * assumption). Throws with diagnostics on missing/duplicate/unknown headers,
 * malformed or non-finite coordinates, unknown types, blank or duplicate
 * names/systems. Nothing is repaired or relabelled.
 */
export function parseNebulaCsv(text: string): ParsedNebulaRow[] {
  const records = parseCsvRecords(text);
  if (!records.length) throw new NebulaCatalogueError('Empty catalogue');
  const header = records[0];
  const problems: string[] = [];
  const column = new Map<string, number>();
  header.forEach((name, i) => {
    if (column.has(name)) problems.push(`duplicate header "${name}"`);
    column.set(name, i);
  });
  for (const name of NEBULA_CSV_HEADER) if (!column.has(name)) problems.push(`missing header "${name}"`);
  for (const name of header) if (!(NEBULA_CSV_HEADER as readonly string[]).includes(name)) problems.push(`unknown header "${name}"`);
  if (problems.length) throw new NebulaCatalogueError('Invalid catalogue header', problems);
  const at = (record: string[], name: string) => record[column.get(name)!];
  const rows: ParsedNebulaRow[] = [];
  const names = new Set<string>(), systems = new Set<string>();
  records.slice(1).forEach((record, r) => {
    const line = r + 2;
    if (record.length !== header.length) { problems.push(`line ${line}: ${record.length} fields`); return; }
    const name = at(record, 'Name'), system = at(record, 'System'), type = at(record, 'Type');
    const coords = ['X', 'Y', 'Z'].map(k => at(record, k));
    const region = at(record, 'RegionID');
    if (!name.trim()) problems.push(`line ${line}: blank Name`);
    if (!system.trim()) problems.push(`line ${line}: blank System`);
    if (names.has(name)) problems.push(`line ${line}: duplicate Name "${name}"`);
    if (systems.has(system)) problems.push(`line ${line}: duplicate System "${system}"`);
    names.add(name); systems.add(system);
    if (!(NEBULA_TYPES as readonly string[]).includes(type)) problems.push(`line ${line}: unknown Type "${type}"`);
    const values = coords.map(Number);
    coords.forEach((c, k) => {
      if (!DECIMAL.test(c) || !Number.isFinite(values[k]) || Math.abs(values[k]) > MAX_ABS_LY) {
        problems.push(`line ${line}: invalid ${'XYZ'[k]} "${c}"`);
      }
    });
    if (!/^\d+$/.test(region)) problems.push(`line ${line}: invalid RegionID "${region}"`);
    rows.push({ name, system, x: values[0], y: values[1], z: values[2], type: type as NebulaType,
      regionId: Number(region), text: { x: coords[0], y: coords[1], z: coords[2] } });
  });
  if (problems.length) throw new NebulaCatalogueError('Invalid catalogue rows', problems);
  return rows;
}

// ---------------------------------------------------------------------------
// Versioned runtime representation (generated by scripts/m3/build-nebula-catalogue.ts).
// ---------------------------------------------------------------------------
export type RuntimeRow = [name: string, system: string, x: number, y: number, z: number, type: NebulaType, regionId: number];
export interface RuntimeCatalogueDocument {
  readonly format: typeof NEBULA_RUNTIME_FORMAT;
  readonly formatVersion: number;
  readonly catalogueVersion: string;
  readonly source: {
    readonly title: string; readonly url: string; readonly sha256: string; readonly bytes: number;
    readonly rows: number; readonly header: readonly string[];
  };
  readonly credit: string;
  readonly permission: string;
  readonly counts: Readonly<Record<NebulaType, number>>;
  readonly columns: readonly string[];
  readonly rows: readonly RuntimeRow[];
}

export const RUNTIME_COLUMNS = ['name', 'system', 'x', 'y', 'z', 'type', 'regionId'] as const;

export function catalogueVersionFor(sha256: string): string {
  return `edastro-nebulae-v${NEBULA_RUNTIME_FORMAT_VERSION}-${sha256.slice(0, 12)}`;
}

/** Build the runtime document from validated CSV rows (used by the build script). */
export function runtimeDocumentFrom(rows: readonly ParsedNebulaRow[], source: { sha256: string; bytes: number }, permission: string): RuntimeCatalogueDocument {
  const counts = { real: 0, procgen: 0, planetary: 0 };
  for (const row of rows) counts[row.type]++;
  return {
    format: NEBULA_RUNTIME_FORMAT, formatVersion: NEBULA_RUNTIME_FORMAT_VERSION,
    catalogueVersion: catalogueVersionFor(source.sha256),
    source: { title: EDASTRO_SNAPSHOT.title, url: EDASTRO_SNAPSHOT.url, sha256: source.sha256, bytes: source.bytes,
      rows: rows.length, header: [...NEBULA_CSV_HEADER] },
    credit: NEBULA_CATALOGUE_CREDIT, permission, counts, columns: [...RUNTIME_COLUMNS],
    rows: rows.map(r => [r.name, r.system, r.x, r.y, r.z, r.type, r.regionId])
  };
}

/**
 * Validate a runtime document (parsed JSON of unknown shape) and build the
 * catalogue. Fail closed: any structural, count, type, coordinate or identity
 * problem throws, so a damaged asset never yields a partial catalogue.
 */
export function catalogueFromRuntime(value: unknown, expected: SnapshotExpectation = EDASTRO_SNAPSHOT): NebulaCatalogue {
  const doc = value as Partial<RuntimeCatalogueDocument> | null;
  const problems: string[] = [];
  if (!doc || typeof doc !== 'object') throw new NebulaCatalogueError('Runtime catalogue is not an object');
  if (doc.format !== NEBULA_RUNTIME_FORMAT) problems.push('wrong format');
  if (doc.formatVersion !== NEBULA_RUNTIME_FORMAT_VERSION) problems.push('wrong format version');
  if (doc.source?.sha256 !== expected.sha256) problems.push('source SHA-256 mismatch');
  if (doc.catalogueVersion !== catalogueVersionFor(expected.sha256)) problems.push('catalogue version mismatch');
  if (doc.credit !== NEBULA_CATALOGUE_CREDIT) problems.push('missing required credit');
  if (JSON.stringify(doc.columns) !== JSON.stringify(RUNTIME_COLUMNS)) problems.push('unexpected columns');
  if (!Array.isArray(doc.rows) || doc.rows.length !== expected.rows) problems.push(`row count ${Array.isArray(doc.rows) ? doc.rows.length : 'missing'}`);
  if (problems.length) throw new NebulaCatalogueError('Invalid runtime catalogue', problems);
  const counts = { real: 0, procgen: 0, planetary: 0 };
  const names = new Set<string>(), systems = new Set<string>();
  const entries: NebulaEntry[] = [];
  doc.rows!.forEach((row, index) => {
    const ok = Array.isArray(row) && row.length === 7
      && typeof row[0] === 'string' && row[0].trim() !== '' && typeof row[1] === 'string' && row[1].trim() !== ''
      && [row[2], row[3], row[4]].every(v => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= MAX_ABS_LY)
      && (NEBULA_TYPES as readonly unknown[]).includes(row[5]) && Number.isInteger(row[6]) && (row[6] as number) >= 0;
    if (!ok) { problems.push(`row ${index} malformed`); return; }
    const [name, system, x, y, z, type, regionId] = row;
    if (names.has(name)) problems.push(`duplicate Name "${name}"`);
    if (systems.has(system)) problems.push(`duplicate System "${system}"`);
    names.add(name); systems.add(system);
    counts[type]++;
    entries.push(Object.freeze({ id: name, index, name, system, type, regionId,
      position: Object.freeze({ x, y, z }) }));
  });
  for (const type of NEBULA_TYPES) if (counts[type] !== expected.counts[type]) problems.push(`${type} count ${counts[type]}`);
  if (problems.length) throw new NebulaCatalogueError('Invalid runtime catalogue rows', problems);
  return Object.freeze({ version: doc.catalogueVersion!, sourceSha256: doc.source!.sha256, credit: doc.credit!,
    entries: Object.freeze(entries), counts: Object.freeze(counts) });
}

// ---------------------------------------------------------------------------
// Spatial index: static uniform grid in Elite coordinates.
// ---------------------------------------------------------------------------
export interface Vec3Like { readonly x: number; readonly y: number; readonly z: number }
export interface NebulaHit { readonly entry: NebulaEntry; readonly distanceLy: number }
export interface NebulaQuery {
  /** Only these types (default all). */
  readonly types?: readonly NebulaType[];
  /** Hard cap on returned hits (bounded work for callers). */
  readonly limit?: number;
}

/** Grid cell edge (ly). Planetary entries cluster on arms; 500 ly keeps cells small. */
export const NEBULA_GRID_CELL_LY = 500;
/** Largest radius a single radius query will accept (bounded queries). */
export const NEBULA_MAX_QUERY_RADIUS_LY = 20_000;

export interface NebulaIndex {
  readonly catalogue: NebulaCatalogue;
  /** Exact `System` -> entry (case-sensitive; System values are unique). */
  bySystem(system: string): NebulaEntry | null;
  /** Case-insensitive `System` lookup, ONLY for diagnosing near-misses. */
  bySystemFolded(system: string): NebulaEntry | null;
  byId(id: string): NebulaEntry | null;
  /** Entries within `radius` ly, sorted by distance then catalogue index. */
  withinRadius(center: Vec3Like, radiusLy: number, query?: NebulaQuery): NebulaHit[];
  /** The k nearest entries (deterministic ties), searched up to the max query radius. */
  nearest(center: Vec3Like, k: number, query?: NebulaQuery): NebulaHit[];
  readonly cells: number;
}

const cellOf = (v: number) => Math.floor(v / NEBULA_GRID_CELL_LY);
const cellKey = (i: number, j: number, k: number) => `${i},${j},${k}`;
const byDistance = (a: NebulaHit, b: NebulaHit) => a.distanceLy - b.distanceLy || a.entry.index - b.entry.index;

export function buildNebulaIndex(catalogue: NebulaCatalogue): NebulaIndex {
  const grid = new Map<string, NebulaEntry[]>();
  const systems = new Map<string, NebulaEntry>(), folded = new Map<string, NebulaEntry>(), ids = new Map<string, NebulaEntry>();
  for (const entry of catalogue.entries) {
    const key = cellKey(cellOf(entry.position.x), cellOf(entry.position.y), cellOf(entry.position.z));
    const cell = grid.get(key);
    if (cell) cell.push(entry); else grid.set(key, [entry]);
    systems.set(entry.system, entry);
    ids.set(entry.id, entry);
    const f = entry.system.toLowerCase();
    if (!folded.has(f)) folded.set(f, entry);
  }
  const withinRadius = (center: Vec3Like, radiusLy: number, query: NebulaQuery = {}): NebulaHit[] => {
    if (![center.x, center.y, center.z, radiusLy].every(Number.isFinite) || radiusLy < 0) return [];
    const r = Math.min(radiusLy, NEBULA_MAX_QUERY_RADIUS_LY);
    const types = query.types ? new Set(query.types) : null;
    const hits: NebulaHit[] = [];
    const [i0, i1] = [cellOf(center.x - r), cellOf(center.x + r)];
    const [j0, j1] = [cellOf(center.y - r), cellOf(center.y + r)];
    const [k0, k1] = [cellOf(center.z - r), cellOf(center.z + r)];
    const visit = (cell: NebulaEntry[] | undefined) => {
      if (!cell) return;
      for (const entry of cell) {
        if (types && !types.has(entry.type)) continue;
        const d = Math.hypot(entry.position.x - center.x, entry.position.y - center.y, entry.position.z - center.z);
        if (d <= r) hits.push({ entry, distanceLy: d });
      }
    };
    // Few cells for small radii; for large ones walk the occupied cells instead.
    const span = (i1 - i0 + 1) * (j1 - j0 + 1) * (k1 - k0 + 1);
    if (span <= grid.size) {
      for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) for (let k = k0; k <= k1; k++) visit(grid.get(cellKey(i, j, k)));
    } else {
      for (const [key, cell] of grid) {
        const [i, j, k] = key.split(',').map(Number);
        if (i >= i0 && i <= i1 && j >= j0 && j <= j1 && k >= k0 && k <= k1) visit(cell);
      }
    }
    hits.sort(byDistance);
    return query.limit !== undefined ? hits.slice(0, Math.max(0, query.limit)) : hits;
  };
  return {
    catalogue, cells: grid.size,
    bySystem: system => systems.get(system) ?? null,
    bySystemFolded: system => folded.get(system.toLowerCase()) ?? null,
    byId: id => ids.get(id) ?? null,
    withinRadius,
    nearest(center, k, query = {}) {
      if (k <= 0) return [];
      // Expanding shells: correct because each pass is an exact radius query.
      for (let r = NEBULA_GRID_CELL_LY; ; r *= 2) {
        const radius = Math.min(r, NEBULA_MAX_QUERY_RADIUS_LY);
        const hits = withinRadius(center, radius, { types: query.types });
        if (hits.length >= k || radius >= NEBULA_MAX_QUERY_RADIUS_LY) return hits.slice(0, Math.min(k, query.limit ?? k));
      }
    }
  };
}
