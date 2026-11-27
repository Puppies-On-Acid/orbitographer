//! Local, offline-first journal importer and SQLite catalog.
//! All 64-bit SystemAddress IDs are kept as decimal TEXT across the JS boundary.
use rusqlite::{params, params_from_iter, Connection, OpenFlags, OptionalExtension, Transaction, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::{BTreeSet, HashMap};
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Seek, SeekFrom};
use std::path::{Path, PathBuf};

/// Error type of fallible catalog operations. Tauri commands convert it to a
/// `String`, which the frontend receives as the rejected `invoke` promise.
type CatalogError = Box<dyn std::error::Error + Send + Sync>;

/// One cached body whose recorded journal data satisfied a contents filter.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BodyMatch {
    body_id: i64,
    body_name: String,
    facet: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemSummary {
    address: String,
    name: String,
    body_count: i64,
    updated_at: String,
    /// Only present for contents-filtered searches: the first few matching
    /// bodies and the total number of matching (body, facet) observations.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    matches: Vec<BodyMatch>,
    #[serde(skip_serializing_if = "Option::is_none")]
    match_count: Option<i64>,
}
/// Journal-contents filter. Each group is a list of exact facet values that
/// are alternatives (OR). With `match_all`, a system must contain a recorded
/// body for EVERY group; otherwise for ANY group. The frontend derives the
/// facet values from the application's stellar/planetary taxonomy.
#[derive(Deserialize, Default, Debug, Clone)]
#[serde(rename_all = "camelCase", default)]
pub struct ContentsFilter {
    pub groups: Vec<Vec<String>>,
    pub match_all: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemSearchPage {
    pub items: Vec<SystemSummary>,
    pub total: i64,
    pub next_offset: Option<i64>,
}
#[derive(Serialize)]
pub struct BodyRecord {
    id: i64,
    name: String,
    kind: String,
    scan: Value,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemSnapshot {
    address: String,
    name: String,
    bodies: Vec<BodyRecord>,
    /// Journal-recorded Elite galactic position, or `null` when no valid
    /// `StarPos` has been observed for this system (unknown, never guessed).
    galactic_position: Option<GalacticPosition>,
    /// Earliest valid UTC body Scan in the owner's available local journals.
    first_scan_at: Option<String>,
    /// Most recent valid Location/FSDJump event, not the last Scan.
    last_visited_at: Option<String>,
}

/// One system's journal `StarPos` in Elite Dangerous galactic coordinates:
/// light years, Sol at the origin, +y toward the north Galactic pole and +z
/// toward Sagittarius A*; the Elite axes form a LEFT-handed frame (see
/// `src/domain/galacticCoordinates.ts`). This frame is entirely independent
/// of any system's local orbital/scene frame.
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GalacticPosition {
    x: f64,
    y: f64,
    z: f64,
    /// `FSDJump` or `Location`: the journal event that recorded it.
    source_event: String,
    /// The recording event's journal timestamp (UTC text, exactly as written).
    observed_at: String,
    /// Journal file name only (no directory, so no user path is stored).
    journal_file: String,
    /// True once two observations of one system disagreed. The newest
    /// observation is kept; a replay never clears or re-counts the flag.
    conflict_detected: bool,
}

#[derive(Serialize, Debug, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CoordinateBackfillReport {
    /// Journal files that had already been imported (cursor > 0) and were read.
    files_scanned: usize,
    /// Bytes read, bounded by each file's stored cursor.
    bytes_scanned: u64,
    /// FSDJump/Location events encountered.
    travel_events: usize,
    /// Valid `StarPos` observations offered to the coordinate table.
    valid_positions: usize,
    /// Events whose `StarPos` was present but malformed (rejected).
    invalid_positions: usize,
    /// Events without any `StarPos` (left unknown).
    missing_positions: usize,
    elapsed_ms: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportReport {
    journal_directory: String,
    pub(crate) processed_events: usize,
    body_updates: usize,
    pub(crate) system_count: i64,
    /// Valid `StarPos` observations processed by this incremental import.
    coordinate_updates: usize,
    /// Malformed `StarPos` values rejected by this incremental import.
    invalid_coordinates: usize,
    /// Present only when this import ran the one-time historical backfill.
    #[serde(skip_serializing_if = "Option::is_none")]
    coordinate_backfill: Option<CoordinateBackfillReport>,
}

#[cfg(test)]
pub fn initialize(path: &Path) -> rusqlite::Result<()> {
    initialize_connection(Connection::open(path)?)
}

/// Initialize a reserved file or upgrade a recognized catalog before its
/// connection is exposed to commands. Opening without CREATE fails closed.
pub fn initialize_existing(path: &Path) -> rusqlite::Result<()> {
    initialize_connection(open(path)?)
}

fn initialize_connection(mut conn: Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "PRAGMA journal_mode=WAL;
         PRAGMA foreign_keys=ON;
         CREATE TABLE IF NOT EXISTS systems (
           address TEXT PRIMARY KEY,
           name TEXT NOT NULL,
           updated_at TEXT NOT NULL DEFAULT ''
         );
         CREATE TABLE IF NOT EXISTS bodies (
           system_address TEXT NOT NULL,
           body_id INTEGER NOT NULL,
           name TEXT NOT NULL,
           kind TEXT NOT NULL,
           scan_json TEXT NOT NULL,
           PRIMARY KEY(system_address, body_id)
         );
         CREATE TABLE IF NOT EXISTS cursors (
           file_path TEXT PRIMARY KEY,
           byte_offset INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS settings (
           key TEXT PRIMARY KEY,
           value TEXT NOT NULL
         );
         CREATE INDEX IF NOT EXISTS bodies_system_idx ON bodies(system_address);
         CREATE TABLE IF NOT EXISTS body_facets (
           system_address TEXT NOT NULL,
           body_id INTEGER NOT NULL,
           facet TEXT NOT NULL,
           PRIMARY KEY(system_address, body_id, facet)
         ) WITHOUT ROWID;
         CREATE INDEX IF NOT EXISTS body_facets_facet_idx ON body_facets(facet, system_address);
         CREATE TABLE IF NOT EXISTS system_history (
           system_address TEXT PRIMARY KEY,
           first_scan_at TEXT,
           last_visited_at TEXT
         ) WITHOUT ROWID;
         CREATE TABLE IF NOT EXISTS system_coordinates (
           system_address TEXT PRIMARY KEY,
           x REAL NOT NULL,
           y REAL NOT NULL,
           z REAL NOT NULL,
           source_event TEXT NOT NULL,
           observed_at TEXT NOT NULL,
           journal_file TEXT NOT NULL,
           conflict_detected INTEGER NOT NULL DEFAULT 0
         ) WITHOUT ROWID;",
    )?;
    crate::records::initialize_tables(&conn)?;
    ensure_body_facets(&mut conn)
}

/// Version of the derived body-facet definitions in `facet_select`. Bump it
/// whenever a facet expression changes: `ensure_body_facets` then recreates
/// the triggers and re-derives every facet from the CACHED Scan JSON. It never
/// replays journals and never modifies `bodies`.
const BODY_FACET_VERSION: &str = "1";
const FACET_TRIGGERS: [&str; 3] =
    ["bodies_facets_after_insert", "bodies_facets_after_update", "bodies_facets_after_delete"];

/// Searchable journal facts ("facets") derived from one cached body row.
///
/// `source` must yield `system_address, body_id, kind, scan_json`. Facets are
/// exact, normalized RECORDED values only; nothing is inferred from
/// appearance, and a missing field yields no facet (unknown, not "absent"):
/// - `star:<UPPER(trim(StarType))>`: whole journal literal, so `O` never
///   matches `WO`, `DO` or `DOV`.
/// - `planet:<PlanetClass lowercased without whitespace, '-' or '_'>`, the same
///   compaction the frontend environment taxonomy uses (`earthlikebody`).
/// - `terraform:terraformable|terraforming|terraformed` from TerraformState
///   ("Candidate for terraforming" is terraformable).
/// - `landable:true` only for an explicit JSON `Landable: true`.
///
/// SQLite forbids CTEs inside triggers, so the parsed-JSON source is inlined
/// in each branch. Invalid JSON yields NULL and therefore no facets.
fn facet_select(source: &str) -> String {
    let src = format!(
        "(SELECT system_address, body_id, kind,
                 CASE WHEN json_valid(scan_json) THEN scan_json END AS j
          FROM {source})"
    );
    let compact_class = "lower(replace(replace(replace(replace(replace(replace(\
        json_extract(j,'$.PlanetClass'),' ',''),char(9),''),char(10),''),char(13),''),'-',''),'_',''))";
    format!(
        "SELECT system_address, body_id, 'star:' || upper(trim(json_extract(j,'$.StarType')))
           FROM {src} WHERE kind='Star' AND json_type(j,'$.StarType')='text'
             AND trim(json_extract(j,'$.StarType'))<>''
         UNION ALL
         SELECT system_address, body_id, 'planet:' || {compact_class}
           FROM {src} WHERE kind='Planet' AND json_type(j,'$.PlanetClass')='text'
             AND {compact_class}<>''
         UNION ALL
         SELECT system_address, body_id, 'terraform:' || state FROM (
           SELECT system_address, body_id,
                  CASE lower(trim(json_extract(j,'$.TerraformState')))
                    WHEN 'terraformable' THEN 'terraformable'
                    WHEN 'candidate for terraforming' THEN 'terraformable'
                    WHEN 'terraforming' THEN 'terraforming'
                    WHEN 'terraformed' THEN 'terraformed' END AS state
           FROM {src} WHERE kind='Planet' AND json_type(j,'$.TerraformState')='text'
         ) WHERE state IS NOT NULL
         UNION ALL
         SELECT system_address, body_id, 'landable:true'
           FROM {src} WHERE kind='Planet' AND json_type(j,'$.Landable')='true'"
    )
}

/// Create/refresh the trigger-maintained facet index. Triggers (rather than
/// Rust-side bookkeeping) keep facets exact for every writer of `bodies`,
/// including live journal imports and older application builds.
fn ensure_body_facets(conn: &mut Connection) -> rusqlite::Result<()> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let version: Option<String> =
        tx.query_row("SELECT value FROM settings WHERE key='body_facet_version'", [], |row| row.get(0)).optional()?;
    let triggers: i64 = tx.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type='trigger' AND name IN (?1,?2,?3)",
        params![FACET_TRIGGERS[0], FACET_TRIGGERS[1], FACET_TRIGGERS[2]],
        |row| row.get(0),
    )?;
    if version.as_deref() == Some(BODY_FACET_VERSION) && triggers == FACET_TRIGGERS.len() as i64 {
        return Ok(());
    }
    for name in FACET_TRIGGERS {
        tx.execute_batch(&format!("DROP TRIGGER IF EXISTS {name};"))?;
    }
    let new_row = "(SELECT NEW.system_address AS system_address, NEW.body_id AS body_id,
                           NEW.kind AS kind, NEW.scan_json AS scan_json)";
    let insert_new =
        format!("INSERT OR IGNORE INTO body_facets(system_address, body_id, facet) {};", facet_select(new_row));
    tx.execute_batch(&format!(
        "CREATE TRIGGER {insert} AFTER INSERT ON bodies BEGIN {insert_new} END;
         CREATE TRIGGER {update} AFTER UPDATE ON bodies BEGIN
           DELETE FROM body_facets WHERE system_address=OLD.system_address AND body_id=OLD.body_id;
           {insert_new}
         END;
         CREATE TRIGGER {delete} AFTER DELETE ON bodies BEGIN
           DELETE FROM body_facets WHERE system_address=OLD.system_address AND body_id=OLD.body_id;
         END;
         DELETE FROM body_facets;
         INSERT OR IGNORE INTO body_facets(system_address, body_id, facet) {backfill};",
        insert = FACET_TRIGGERS[0],
        update = FACET_TRIGGERS[1],
        delete = FACET_TRIGGERS[2],
        backfill = facet_select("bodies")
    ))?;
    upsert_setting(&tx, "body_facet_version", BODY_FACET_VERSION)?;
    tx.commit()
}
fn open(path: &Path) -> rusqlite::Result<Connection> {
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    conn.busy_timeout(std::time::Duration::from_secs(10))?;
    Ok(conn)
}
pub fn get_setting(path: &Path, key: &str) -> rusqlite::Result<Option<String>> {
    open(path)?.query_row("SELECT value FROM settings WHERE key=?1", [key], |row| row.get(0)).optional()
}
pub fn put_setting(path: &Path, key: &str, value: &str) -> rusqlite::Result<()> {
    upsert_setting(&open(path)?, key, value)
}
/// Insert or replace one `settings` row. Works on a plain connection or,
/// through deref, inside an open transaction (imports and migrations).
fn upsert_setting(conn: &Connection, key: &str, value: &str) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO settings(key,value) VALUES(?1,?2)
         ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        params![key, value],
    )?;
    Ok(())
}
/// Hermetic journal-directory resolver for the synthetic tests (Issue #83).
///
/// A test database names its own fixture directory through the stored
/// `journal_directory` setting, and ONLY that setting is used: an inherited
/// `ORRERY_JOURNAL_DIR` override must never redirect a synthetic test to the
/// developer's real journals, and a missing setting is an error instead of a
/// silent fall back to the real Saved Games folder. Production resolves the
/// folder in `data_storage` (override, saved setting, default) and passes it
/// explicitly to `import_journals_with_progress`; this function is test-only.
#[cfg(test)]
pub fn journal_directory(path: &Path) -> Result<PathBuf, CatalogError> {
    match get_setting(path, "journal_directory")? {
        Some(stored) if !stored.trim().is_empty() => Ok(PathBuf::from(stored)),
        _ => Err("Test database has no journal_directory fixture; refusing to read real journals.".into()),
    }
}

/// Resolver for the explicit, ignored owner-copy benchmarks ONLY: the
/// `ORRERY_JOURNAL_DIR` override first, then the copy's stored directory, then
/// the Elite default. Synthetic tests must never use it.
#[cfg(test)]
fn benchmark_journal_directory(path: &Path) -> Result<PathBuf, CatalogError> {
    if let Some(override_dir) =
        std::env::var_os("ORRERY_JOURNAL_DIR").filter(|v| !v.to_string_lossy().trim().is_empty())
    {
        return Ok(PathBuf::from(override_dir));
    }
    match get_setting(path, "journal_directory")? {
        Some(stored) => Ok(PathBuf::from(stored)),
        None => crate::data_storage::default_journal_directory(),
    }
}

/// Bounds that keep a contents filter's dynamic SQL small and well-formed.
const MAX_FILTER_GROUPS: usize = 32;
const MAX_FILTER_VALUES: usize = 96;
/// At most this many example matching bodies are returned per system.
const MAX_MATCHES_PER_SYSTEM: usize = 4;

/// A facet value is `<kind>:<value>` in a strict ASCII alphabet; anything else
/// is a caller bug, never silently widened into a partial/substring match.
fn valid_facet(value: &str) -> bool {
    let Some((kind, rest)) = value.split_once(':') else { return false };
    value.len() <= 96
        && !kind.is_empty()
        && !rest.is_empty()
        && kind.bytes().all(|b| b.is_ascii_lowercase())
        && rest.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
}
fn normalized_groups(filter: &ContentsFilter) -> Result<Vec<Vec<String>>, CatalogError> {
    if filter.groups.len() > MAX_FILTER_GROUPS {
        return Err("Too many contents filters.".into());
    }
    let mut groups = Vec::with_capacity(filter.groups.len());
    let mut total = 0usize;
    for group in &filter.groups {
        let unique: BTreeSet<&str> = group.iter().map(String::as_str).collect();
        if unique.is_empty() {
            return Err("A contents filter has no values.".into());
        }
        if let Some(bad) = unique.iter().find(|value| !valid_facet(value)) {
            return Err(format!("Unsupported contents filter value: {bad}").into());
        }
        total += unique.len();
        groups.push(unique.into_iter().map(str::to_string).collect::<Vec<_>>());
    }
    if total > MAX_FILTER_VALUES {
        return Err("Too many contents filter values.".into());
    }
    Ok(groups)
}
fn placeholders(first: usize, count: usize) -> String {
    (first..first + count).map(|index| format!("?{index}")).collect::<Vec<_>>().join(",")
}

/// Search the entire local catalog in small, deterministic pages.
///
/// The optional contents filter restricts results to systems with a cached
/// body whose RECORDED journal data has a matching facet (see `facet_select`):
/// for ANY group, or with `match_all` for EVERY group (see `ContentsFilter`). It is combined with the name/address query by AND. The
/// lookup uses the `body_facets(facet, system_address)` index, so it never
/// replays journals or parses Scan JSON per keystroke.
pub fn search_systems(
    path: &Path,
    query: &str,
    offset: i64,
    limit: i64,
    contents: &ContentsFilter,
) -> Result<SystemSearchPage, CatalogError> {
    let conn = open(path)?;
    let query = query.trim();
    let offset = offset.max(0);
    let limit = limit.clamp(1, 100);
    let groups = normalized_groups(contents)?;

    // ?1 is the text query; facet values follow from ?2.
    let mut values: Vec<rusqlite::types::Value> = vec![query.to_string().into()];
    let mut contents_clause = String::new();
    let group_sets: Vec<Vec<String>> = if contents.match_all || groups.len() <= 1 {
        groups.clone()
    } else {
        // ANY: one combined alternative set, still a single indexed lookup.
        vec![groups.iter().flatten().cloned().collect::<BTreeSet<_>>().into_iter().collect()]
    };
    for set in &group_sets {
        contents_clause.push_str(&format!(
            " AND s.address IN (SELECT system_address FROM body_facets WHERE facet IN ({}))",
            placeholders(values.len() + 1, set.len())
        ));
        values.extend(set.iter().map(|value| rusqlite::types::Value::from(value.clone())));
    }
    // instr() treats %, _ and other characters literally (unlike LIKE).
    let where_clause =
        format!("WHERE (?1 = '' OR instr(lower(s.name), lower(?1)) > 0 OR instr(s.address, ?1) > 0){contents_clause}");
    let total: i64 = conn.query_row(
        &format!("SELECT COUNT(*) FROM systems s {where_clause}"),
        params_from_iter(values.iter()),
        |row| row.get(0),
    )?;
    // Keep sorting stable across pages and prefer exact/prefix name matches.
    let limit_index = values.len() + 1;
    let mut stmt = conn.prepare(&format!(
        "SELECT s.address, s.name, s.updated_at,
                (SELECT COUNT(*) FROM bodies b WHERE b.system_address=s.address)
         FROM systems s
         {where_clause}
         ORDER BY
           CASE WHEN lower(s.name) = lower(?1) THEN 0
                WHEN substr(lower(s.name), 1, length(?1)) = lower(?1) THEN 1
                ELSE 2 END,
           s.updated_at DESC, s.name COLLATE NOCASE ASC, s.address ASC
         LIMIT ?{limit_index} OFFSET ?{}",
        limit_index + 1
    ))?;
    let mut page_values = values.clone();
    page_values.push(limit.into());
    page_values.push(offset.into());
    let rows = stmt.query_map(params_from_iter(page_values.iter()), |row| {
        Ok(SystemSummary {
            address: row.get(0)?,
            name: row.get(1)?,
            updated_at: row.get(2)?,
            body_count: row.get(3)?,
            matches: Vec::new(),
            match_count: None,
        })
    })?;
    let mut items = rows.collect::<rusqlite::Result<Vec<_>>>()?;
    if !groups.is_empty() && !items.is_empty() {
        attach_matches(&conn, &mut items, &groups)?;
    }
    let consumed = offset.saturating_add(items.len() as i64);
    let next_offset = if consumed < total && !items.is_empty() { Some(consumed) } else { None };
    Ok(SystemSearchPage { items, total, next_offset })
}

/// Explain each returned system: which recorded bodies satisfied the filter.
fn attach_matches(conn: &Connection, items: &mut [SystemSummary], groups: &[Vec<String>]) -> rusqlite::Result<()> {
    let facets: Vec<String> = groups.iter().flatten().cloned().collect::<BTreeSet<_>>().into_iter().collect();
    let mut values: Vec<rusqlite::types::Value> = items.iter().map(|item| item.address.clone().into()).collect();
    let address_slots = placeholders(1, values.len());
    let facet_slots = placeholders(values.len() + 1, facets.len());
    values.extend(facets.into_iter().map(rusqlite::types::Value::from));
    let mut stmt = conn.prepare(&format!(
        "SELECT f.system_address, b.body_id, b.name, f.facet
         FROM body_facets f JOIN bodies b
           ON b.system_address=f.system_address AND b.body_id=f.body_id
         WHERE f.system_address IN ({address_slots}) AND f.facet IN ({facet_slots})
         ORDER BY f.system_address, b.body_id, f.facet"
    ))?;
    let mut found: HashMap<String, (Vec<BodyMatch>, i64)> = HashMap::new();
    let mut rows = stmt.query(params_from_iter(values.iter()))?;
    while let Some(row) = rows.next()? {
        let entry = found.entry(row.get(0)?).or_default();
        entry.1 += 1;
        if entry.0.len() < MAX_MATCHES_PER_SYSTEM {
            entry.0.push(BodyMatch { body_id: row.get(1)?, body_name: row.get(2)?, facet: row.get(3)? });
        }
    }
    for item in items.iter_mut() {
        let (matches, count) = found.remove(&item.address).unwrap_or_default();
        item.matches = matches;
        item.match_count = Some(count);
    }
    Ok(())
}
pub fn get_system(path: &Path, address: &str) -> rusqlite::Result<SystemSnapshot> {
    let conn = open(path)?;
    let name: String = conn.query_row("SELECT name FROM systems WHERE address=?1", [address], |row| row.get(0))?;
    let mut stmt = conn.prepare(
        "SELECT body_id,name,kind,scan_json FROM bodies
         WHERE system_address=?1 ORDER BY body_id ASC",
    )?;
    let bodies: Vec<BodyRecord> = stmt
        .query_map([address], |row| {
            let raw: String = row.get(3)?;
            let scan = serde_json::from_str(&raw).map_err(|err| {
                rusqlite::Error::FromSqlConversionFailure(3, rusqlite::types::Type::Text, Box::new(err))
            })?;
            Ok(BodyRecord { id: row.get(0)?, name: row.get(1)?, kind: row.get(2)?, scan })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let galactic_position = galactic_position(&conn, address)?;
    let (first_scan_at, last_visited_at): (Option<String>, Option<String>) = conn
        .query_row(
            "SELECT first_scan_at,last_visited_at FROM system_history WHERE system_address=?1",
            [address],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?
        .unwrap_or((None, None));
    Ok(SystemSnapshot { address: address.into(), name, bodies, galactic_position, first_scan_at, last_visited_at })
}

/// The stored journal galactic position of one system, if any was recorded.
pub fn galactic_position(conn: &Connection, address: &str) -> rusqlite::Result<Option<GalacticPosition>> {
    conn.query_row(
        "SELECT x,y,z,source_event,observed_at,journal_file,conflict_detected
         FROM system_coordinates WHERE system_address=?1",
        [address],
        |row| {
            Ok(GalacticPosition {
                x: row.get(0)?,
                y: row.get(1)?,
                z: row.get(2)?,
                source_event: row.get(3)?,
                observed_at: row.get(4)?,
                journal_file: row.get(5)?,
                conflict_detected: row.get::<_, i64>(6)? != 0,
            })
        },
    )
    .optional()
}

/// Version of the one-time historical `StarPos` backfill. Bump it only if
/// the coordinate extraction rules change; `backfill_coordinates` then reads
/// the already-imported part of each local journal ONCE more, touching only
/// `system_coordinates` (and inserting a missing `systems` row). Bodies,
/// facets, cursors and the current-system settings are never modified.
const GALACTIC_COORDINATE_VERSION: &str = "1";
/// Generous sanity bound (light years) for one Elite `StarPos` component.
/// The Elite galaxy spans roughly x ±45,000, y ±7,000, z -25,000..+70,000 ly
/// around Sol; anything beyond this is treated as corrupt, not as a location.
const MAX_STAR_POS_ABS_LY: f64 = 100_000.0;
/// Elite publishes `StarPos` on a 1/32 ly grid, so distinct values differ by
/// far more than this; smaller differences are float noise, not a conflict.
const STAR_POS_CONFLICT_TOLERANCE_LY: f64 = 1.0e-6;

/// Outcome of reading `StarPos` from one journal event.
#[derive(Debug, PartialEq)]
enum StarPosField {
    Missing,
    Invalid,
    Valid([f64; 3]),
}

/// Strictly parse journal `StarPos`: exactly three finite JSON numbers within
/// `MAX_STAR_POS_ABS_LY`. Strings, nulls, wrong lengths, NaN-like or absurd
/// values are rejected as a whole; a partial position is never stored.
fn star_pos(event: &Value) -> StarPosField {
    let Some(raw) = event.get("StarPos") else { return StarPosField::Missing };
    if raw.is_null() {
        return StarPosField::Missing;
    }
    let Some(items) = raw.as_array().filter(|items| items.len() == 3) else {
        return StarPosField::Invalid;
    };
    let mut position = [0.0_f64; 3];
    for (slot, item) in position.iter_mut().zip(items) {
        match item.as_f64() {
            Some(value) if item.is_number() && value.is_finite() && value.abs() <= MAX_STAR_POS_ABS_LY => {
                *slot = value;
            }
            _ => return StarPosField::Invalid,
        }
    }
    StarPosField::Valid(position)
}

/// Store one validated `StarPos` observation.
///
/// Precedence is "newest journal timestamp wins": an older or equally old
/// observation never replaces the stored row, so replaying the same journal
/// is a no-op and the backfill can run in any order relative to live import.
/// Any disagreement beyond float noise sets `conflict_detected` (sticky and
/// idempotent; never a counter that a replay could inflate).
fn record_coordinates(
    tx: &Transaction<'_>,
    address: &str,
    position: [f64; 3],
    source_event: &str,
    observed_at: &str,
    journal_file: &str,
) -> rusqlite::Result<()> {
    tx.execute(
        "INSERT INTO system_coordinates
           (system_address,x,y,z,source_event,observed_at,journal_file,conflict_detected)
         VALUES(?1,?2,?3,?4,?5,?6,?7,0)
         ON CONFLICT(system_address) DO UPDATE SET
           conflict_detected = CASE WHEN system_coordinates.conflict_detected<>0
               OR abs(excluded.x-system_coordinates.x)>?8
               OR abs(excluded.y-system_coordinates.y)>?8
               OR abs(excluded.z-system_coordinates.z)>?8 THEN 1 ELSE 0 END,
           x = CASE WHEN excluded.observed_at > system_coordinates.observed_at
               THEN excluded.x ELSE system_coordinates.x END,
           y = CASE WHEN excluded.observed_at > system_coordinates.observed_at
               THEN excluded.y ELSE system_coordinates.y END,
           z = CASE WHEN excluded.observed_at > system_coordinates.observed_at
               THEN excluded.z ELSE system_coordinates.z END,
           source_event = CASE WHEN excluded.observed_at > system_coordinates.observed_at
               THEN excluded.source_event ELSE system_coordinates.source_event END,
           journal_file = CASE WHEN excluded.observed_at > system_coordinates.observed_at
               THEN excluded.journal_file ELSE system_coordinates.journal_file END,
           observed_at = CASE WHEN excluded.observed_at > system_coordinates.observed_at
               THEN excluded.observed_at ELSE system_coordinates.observed_at END",
        params![
            address,
            position[0],
            position[1],
            position[2],
            source_event,
            observed_at,
            journal_file,
            STAR_POS_CONFLICT_TOLERANCE_LY
        ],
    )?;
    Ok(())
}

fn journal_file_name(path: &Path) -> String {
    path.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default()
}

/// One-time, versioned historical `StarPos` backfill for catalogs imported
/// before coordinates were captured. For every journal file it reads only the
/// bytes BEFORE that file's stored cursor (the already-imported part); the
/// normal incremental import handles everything after the cursor. Journal
/// files are opened read-only and never modified. Runs inside the import
/// transaction, so a failure leaves the version unset and nothing committed.
fn backfill_coordinates(
    tx: &Transaction<'_>,
    journals: &[PathBuf],
) -> Result<Option<CoordinateBackfillReport>, CatalogError> {
    let version: Option<String> = tx
        .query_row("SELECT value FROM settings WHERE key='galactic_coordinate_version'", [], |row| row.get(0))
        .optional()?;
    if version.as_deref() == Some(GALACTIC_COORDINATE_VERSION) {
        return Ok(None);
    }
    let started = std::time::Instant::now();
    let mut report = CoordinateBackfillReport::default();
    for file in journals {
        let key = file.to_string_lossy().to_string();
        let cursor: u64 = tx
            .query_row("SELECT byte_offset FROM cursors WHERE file_path=?1", [&key], |row| row.get::<_, i64>(0))
            .optional()?
            .unwrap_or(0)
            .max(0) as u64;
        if cursor == 0 {
            continue;
        }
        let limit = cursor.min(fs::metadata(file)?.len());
        let journal_file = journal_file_name(file);
        let mut reader = BufReader::new(File::open(file)?);
        let mut consumed = 0u64;
        let mut line = Vec::new();
        report.files_scanned += 1;
        while consumed < limit {
            line.clear();
            let bytes = reader.read_until(b'\n', &mut line)? as u64;
            if bytes == 0 || consumed + bytes > limit {
                break;
            }
            consumed += bytes;
            // Cheap byte prefilter: only travel events can carry StarPos here.
            let has = |needle: &[u8]| line.windows(needle.len()).any(|w| w == needle);
            if !has(b"FSDJump") && !has(b"Location") {
                continue;
            }
            let text = String::from_utf8_lossy(&line);
            let Ok(event) = serde_json::from_str::<Value>(text.trim().trim_start_matches('\u{feff}')) else { continue };
            let kind = event_type(&event);
            if kind != "FSDJump" && kind != "Location" {
                continue;
            }
            let Some(address) = decimal_address(&event) else { continue };
            report.travel_events += 1;
            match star_pos(&event) {
                StarPosField::Valid(position) => {
                    // Never rename or re-date an existing system; only make
                    // sure the coordinate row has a system to belong to.
                    tx.execute(
                        "INSERT OR IGNORE INTO systems(address,name,updated_at) VALUES(?1,?2,?3)",
                        params![
                            address,
                            event_text(&event, "StarSystem").unwrap_or("Unknown system"),
                            event_text(&event, "timestamp").unwrap_or("")
                        ],
                    )?;
                    record_coordinates(
                        tx,
                        &address,
                        position,
                        kind,
                        event_text(&event, "timestamp").unwrap_or(""),
                        &journal_file,
                    )?;
                    report.valid_positions += 1;
                }
                StarPosField::Invalid => report.invalid_positions += 1,
                StarPosField::Missing => report.missing_positions += 1,
            }
        }
        report.bytes_scanned += consumed;
    }
    upsert_setting(tx, "galactic_coordinate_version", GALACTIC_COORDINATE_VERSION)?;
    report.elapsed_ms = started.elapsed().as_millis() as u64;
    Ok(Some(report))
}

fn decimal_address(obj: &Value) -> Option<String> {
    let value = obj.get("SystemAddress")?;
    if let Some(num) = value.as_u64() {
        return Some(num.to_string());
    }
    value.as_str().and_then(|raw| raw.parse::<u64>().ok()).map(|num| num.to_string())
}
fn journal_number(obj: &Value, key: &str) -> Option<i64> {
    obj.get(key)?.as_i64()
}
fn event_type(obj: &Value) -> &str {
    obj.get("event").and_then(Value::as_str).unwrap_or("")
}
fn event_text<'a>(obj: &'a Value, key: &str) -> Option<&'a str> {
    obj.get(key).and_then(Value::as_str)
}
fn upsert_system(tx: &Transaction<'_>, address: &str, name: &str, time: &str) -> rusqlite::Result<()> {
    tx.execute(
        "INSERT INTO systems(address,name,updated_at) VALUES(?1,?2,?3)
         ON CONFLICT(address) DO UPDATE SET
           name=CASE WHEN excluded.name='' THEN systems.name ELSE excluded.name END,
           updated_at=CASE WHEN excluded.updated_at > systems.updated_at
                THEN excluded.updated_at ELSE systems.updated_at END",
        params![address, name, time],
    )?;
    Ok(())
}
fn upsert_body(
    tx: &Transaction<'_>,
    address: &str,
    id: i64,
    name: &str,
    kind: &str,
    event: &Value,
) -> Result<(), CatalogError> {
    let previous: Option<(String, String, String)> = tx
        .query_row(
            "SELECT name,kind,scan_json FROM bodies
         WHERE system_address=?1 AND body_id=?2",
            params![address, id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?;
    // A Scan-derived star or planet always wins over a coincident barycentre placeholder.
    if kind == "Barycentre" && previous.as_ref().is_some_and(|prior| prior.1 == "Star" || prior.1 == "Planet") {
        return Ok(());
    }
    let mut combined: Map<String, Value> = if let Some((_, _, ref json)) = previous {
        serde_json::from_str::<Value>(json)?.as_object().cloned().unwrap_or_default()
    } else {
        Map::new()
    };
    if let Some(object) = event.as_object() {
        for (key, value) in object {
            if !value.is_null() {
                combined.insert(key.clone(), value.clone());
            }
        }
        // The mean anomaly and its sample epoch are one measurement. If a
        // subsequent sparse Scan omits MeanAnomaly, keep the previous phase
        // timestamp rather than assigning the later Scan's clock to it.
        // Catalogs cached before this field existed were re-paired once by the
        // versioned journal replay in `import_journals`
        // (`mean_anomaly_epoch_version`); a timestamp is never invented.
        if object.get("MeanAnomaly").and_then(Value::as_f64).is_some() {
            if let Some(time) = object.get("timestamp").and_then(Value::as_str) {
                combined.insert("MeanAnomalyTimestamp".into(), Value::String(time.into()));
            }
        }
    }
    // JSON numeric IDs beyond 2^53 are unsafe in JS. Convert before IPC or storage.
    combined.insert("SystemAddress".into(), Value::String(address.into()));
    let effective_name =
        if name.is_empty() { previous.as_ref().map(|v| v.0.as_str()).unwrap_or("Unknown body") } else { name };
    let effective_kind = if kind == "Unknown" { previous.as_ref().map(|v| v.1.as_str()).unwrap_or(kind) } else { kind };
    let updated = Value::Object(combined);
    tx.execute(
        "INSERT INTO bodies(system_address,body_id,name,kind,scan_json)
         VALUES(?1,?2,?3,?4,?5)
         ON CONFLICT(system_address,body_id) DO UPDATE SET
           name=excluded.name, kind=excluded.kind, scan_json=excluded.scan_json",
        params![address, id, effective_name, effective_kind, serde_json::to_string(&updated)?],
    )?;
    crate::records::update_body(tx, address, id, effective_kind, &updated)?;
    Ok(())
}

/// Store FSS/SAA/organic discoveries alongside Scan without overwriting the
/// actual scan's timestamp or physical fields. Observations may arrive before
/// Scan and must survive the later sparse merge.
fn upsert_body_observation(tx: &Transaction<'_>, address: &str, id: i64, event: &Value) -> Result<(), CatalogError> {
    let kind = event_type(event);
    let previous: Option<String> = tx
        .query_row("SELECT scan_json FROM bodies WHERE system_address=?1 AND body_id=?2", params![address, id], |row| {
            row.get(0)
        })
        .optional()?;
    let earlier: Value =
        previous.as_deref().and_then(|raw| serde_json::from_str(raw).ok()).unwrap_or_else(|| Value::Object(Map::new()));
    let mut patch = Map::new();

    match kind {
        "FSSBodySignals" => {
            if let Some(signals) = event.get("Signals").filter(|value| value.is_array()) {
                patch.insert("FSSSignals".into(), signals.clone());
            }
            if let Some(time) = event.get("timestamp") {
                patch.insert("FSSSignalsTimestamp".into(), time.clone());
            }
        }
        "SAASignalsFound" => {
            let body_name = event_text(event, "BodyName").unwrap_or("");
            let mut observed = earlier.get("SAAObservations").and_then(Value::as_array).cloned().unwrap_or_default();
            // A body and each of its rings can emit separate SAA signals,
            // sometimes sharing BodyID. Keep them distinct by BodyName.
            observed.retain(|row| row.get("BodyName").and_then(Value::as_str) != Some(body_name));
            let mut entry = Map::new();
            entry.insert("BodyName".into(), Value::String(body_name.to_string()));
            for key in ["Signals", "Genuses", "timestamp"] {
                if let Some(value) = event.get(key) {
                    entry.insert(key.into(), value.clone());
                }
            }
            observed.push(Value::Object(entry));
            patch.insert("SAAObservations".into(), Value::Array(observed));
        }
        "SAAScanComplete" => {
            for (from, to) in [
                ("ProbesUsed", "MappingProbesUsed"),
                ("EfficiencyTarget", "MappingEfficiencyTarget"),
                ("timestamp", "MappingTimestamp"),
            ] {
                if let Some(value) = event.get(from) {
                    patch.insert(to.into(), value.clone());
                }
            }
            patch.insert("MappedByPlayer".into(), Value::Bool(true));
        }
        "ScanOrganic" => {
            let mut observed =
                earlier.get("OrganicObservations").and_then(Value::as_array).cloned().unwrap_or_default();
            // A repeat Log/Sample/Analyse of the same variant is not another
            // species. Keep the latest event for each variant and scan stage.
            let genus = event_text(event, "Genus").unwrap_or("");
            let species = event_text(event, "Species").unwrap_or("");
            let variant = event_text(event, "Variant").unwrap_or("");
            let stage = event_text(event, "ScanType").unwrap_or("");
            if species.is_empty() || stage.is_empty() {
                return Ok(());
            }
            observed.retain(|row| {
                !(row.get("Genus").and_then(Value::as_str).unwrap_or("") == genus
                    && row.get("Species").and_then(Value::as_str).unwrap_or("") == species
                    && row.get("Variant").and_then(Value::as_str).unwrap_or("") == variant
                    && row.get("ScanType").and_then(Value::as_str).unwrap_or("") == stage)
            });
            let mut entry = Map::new();
            for key in [
                "Genus",
                "Genus_Localised",
                "Species",
                "Species_Localised",
                "Variant",
                "Variant_Localised",
                "ScanType",
                "timestamp",
            ] {
                if let Some(value) = event.get(key) {
                    entry.insert(key.into(), value.clone());
                }
            }
            observed.push(Value::Object(entry));
            patch.insert("OrganicObservations".into(), Value::Array(observed));
        }
        _ => return Ok(()),
    }
    if !patch.is_empty() {
        upsert_body(
            tx,
            address,
            id,
            event_text(event, "BodyName").filter(|name| !name.ends_with(" Ring")).unwrap_or(""),
            "Unknown",
            &Value::Object(patch),
        )?;
    }
    Ok(())
}

/** Validate Elite's UTC journal timestamp and normalize it to fixed-width
 * nanoseconds so SQLite TEXT min/max are chronological even when some events
 * omit fractional seconds. Unsupported or malformed timestamps stay unknown.
 */
fn normalized_journal_utc(raw: &str) -> Option<String> {
    let (date, clock) = raw.split_once('T')?;
    let d = date.as_bytes();
    if d.len() != 10
        || d[4] != b'-'
        || d[7] != b'-'
        || !d.iter().enumerate().all(|(i, b)| i == 4 || i == 7 || b.is_ascii_digit())
    {
        return None;
    }
    let year = date[0..4].parse::<u32>().ok()?;
    let month = date[5..7].parse::<u32>().ok()?;
    let day = date[8..10].parse::<u32>().ok()?;
    if !(1900..=9999).contains(&year) || !(1..=12).contains(&month) {
        return None;
    }
    let days = match month {
        4 | 6 | 9 | 11 => 30,
        2 if year % 4 == 0 && (year % 100 != 0 || year % 400 == 0) => 29,
        2 => 28,
        _ => 31,
    };
    if day == 0 || day > days {
        return None;
    }
    let t = clock.strip_suffix('Z')?;
    let (seconds, fraction) = t.split_once('.').unwrap_or((t, ""));
    let b = seconds.as_bytes();
    if b.len() != 8
        || b[2] != b':'
        || b[5] != b':'
        || !b.iter().enumerate().all(|(i, c)| i == 2 || i == 5 || c.is_ascii_digit())
    {
        return None;
    }
    let h = seconds[0..2].parse::<u32>().ok()?;
    let m = seconds[3..5].parse::<u32>().ok()?;
    let sec = seconds[6..8].parse::<u32>().ok()?;
    if h > 23
        || m > 59
        || sec > 59
        || fraction.len() > 9
        || !fraction.bytes().all(|b| b.is_ascii_digit())
        || (t.contains('.') && fraction.is_empty())
    {
        return None;
    }
    Some(format!("{date}T{seconds}.{fraction:0<9}Z"))
}

/// Monotone per-system provenance; no changes to original journal metadata.
fn record_system_history(
    tx: &Transaction<'_>,
    address: &str,
    event_kind: &str,
    timestamp: &str,
) -> rusqlite::Result<()> {
    let Some(utc) = normalized_journal_utc(timestamp) else {
        return Ok(());
    };
    let (first, last) = match event_kind {
        "Scan" => (Some(utc.as_str()), None),
        "Location" | "FSDJump" => (None, Some(utc.as_str())),
        _ => return Ok(()),
    };
    tx.execute(
        "INSERT INTO system_history(system_address,first_scan_at,last_visited_at)
         VALUES(?1,?2,?3)
         ON CONFLICT(system_address) DO UPDATE SET
         first_scan_at=CASE
           WHEN excluded.first_scan_at IS NULL THEN system_history.first_scan_at
           WHEN system_history.first_scan_at IS NULL OR excluded.first_scan_at < system_history.first_scan_at
             THEN excluded.first_scan_at ELSE system_history.first_scan_at END,
         last_visited_at=CASE
           WHEN excluded.last_visited_at IS NULL THEN system_history.last_visited_at
           WHEN system_history.last_visited_at IS NULL OR excluded.last_visited_at > system_history.last_visited_at
             THEN excluded.last_visited_at ELSE system_history.last_visited_at END",
        params![address, first, last],
    )?;
    Ok(())
}

/// One-time streaming historical backfill, bounded to existing cursor bytes.
/// Unlike a full journal replay this cannot mutate merged scans, rewind
/// imported offsets or overwrite recorded physical measurements.
fn backfill_system_history(tx: &Transaction<'_>, files: &[PathBuf]) -> Result<(), CatalogError> {
    let version: Option<String> = tx
        .query_row("SELECT value FROM settings WHERE key='system_history_version'", [], |row| row.get(0))
        .optional()?;
    if version.as_deref() == Some("1") {
        return Ok(());
    }
    let mut active: Option<String> = None;
    for file in files {
        let path = file.to_string_lossy();
        let cursor: i64 = tx
            .query_row("SELECT byte_offset FROM cursors WHERE file_path=?1", [path.as_ref()], |row| row.get(0))
            .optional()?
            .unwrap_or(0);
        if cursor <= 0 {
            continue;
        }
        let limit = (cursor as u64).min(fs::metadata(file)?.len());
        let mut reader = BufReader::new(File::open(file)?);
        let mut consumed = 0u64;
        while consumed < limit {
            let mut line = Vec::new();
            let bytes = reader.read_until(b'\n', &mut line)?;
            if bytes == 0 || consumed + bytes as u64 > limit {
                break;
            }
            consumed += bytes as u64;
            if !line.ends_with(b"\n") {
                break;
            }
            let text = String::from_utf8_lossy(&line);
            let Ok(event) = serde_json::from_str::<Value>(text.trim().trim_start_matches('\u{feff}')) else {
                continue;
            };
            let kind = event_type(&event);
            match kind {
                "Location" | "FSDJump" => {
                    active = decimal_address(&event);
                    if let Some(address) = &active {
                        record_system_history(tx, address, kind, event_text(&event, "timestamp").unwrap_or(""))?;
                    }
                }
                "Scan" if journal_number(&event, "BodyID").is_some() => {
                    if let Some(address) = decimal_address(&event).or_else(|| active.clone()) {
                        // A historical Scan can omit SystemAddress; only
                        // explicit journal context may identify its system.
                        record_system_history(tx, &address, kind, event_text(&event, "timestamp").unwrap_or(""))?;
                    }
                }
                _ => {}
            }
        }
    }
    upsert_setting(tx, "system_history_version", "1")?;
    Ok(())
}

/// Progress uses explicit stages, not a fictional global percentage. A
/// determinate stage reports real counts; an unknown total is indeterminate.
pub struct CatalogProgress {
    pub phase: &'static str,
    pub completed: u64,
    pub total: Option<u64>,
    pub unit: &'static str,
    pub detail: &'static str,
}

// The non-reporting entry point remains for deterministic parser tests.
#[cfg(test)]
pub fn import_journals(path: &Path) -> Result<ImportReport, CatalogError> {
    import_journals_with_progress(path, &journal_directory(path)?, &mut |_| {})
}

/// Benchmark-only entry point: honours `ORRERY_JOURNAL_DIR` (see
/// `benchmark_journal_directory`). Never used by synthetic tests.
#[cfg(test)]
fn import_journals_for_benchmark(path: &Path) -> Result<ImportReport, CatalogError> {
    import_journals_with_progress(path, &benchmark_journal_directory(path)?, &mut |_| {})
}

pub fn import_journals_with_progress(
    path: &Path,
    dir: &Path,
    on_progress: &mut dyn FnMut(CatalogProgress),
) -> Result<ImportReport, CatalogError> {
    let reports = std::cell::Cell::new(0_u64);
    let mut report = |event: CatalogProgress| {
        reports.set(reports.get() + 1);
        on_progress(event);
    };
    if !dir.exists() {
        return Err(format!(
            "Journal directory not found: {}. Configure it in the application settings.",
            dir.display()
        )
        .into());
    }
    let mut filenames: Vec<PathBuf> = fs::read_dir(dir)?
        .filter_map(|entry| entry.ok().map(|entry| entry.path()))
        .filter(|path| {
            path.file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| name.starts_with("Journal.") && name.ends_with(".log"))
        })
        .collect();
    filenames.sort();
    let mut conn = open(path)?;
    let tx = conn.transaction()?;
    // An existing catalog has already advanced its cursors past these event
    // types. Re-read its journals once to populate observations historically.
    // The transaction ensures failed migrations do not advance the version.
    if tx
        .query_row("SELECT value FROM settings WHERE key='body_observation_version'", [], |row| row.get::<_, String>(0))
        .optional()?
        .as_deref()
        != Some("1")
    {
        tx.execute("UPDATE cursors SET byte_offset=0", [])?;
        upsert_setting(&tx, "body_observation_version", "1")?;
    }
    // Earlier caches may have merged MeanAnomaly from one Scan with the
    // timestamp from a later sparse Scan. Re-read original local journals
    // once to pair each anomaly with its true observation epoch. Like the
    // observation replay above, this is transactional and never rewrites
    // the original journal files.
    if tx
        .query_row("SELECT value FROM settings WHERE key='mean_anomaly_epoch_version'", [], |row| {
            row.get::<_, String>(0)
        })
        .optional()?
        .as_deref()
        != Some("1")
    {
        tx.execute("UPDATE cursors SET byte_offset=0", [])?;
        upsert_setting(&tx, "mean_anomaly_epoch_version", "1")?;
    }
    // Previously imported journals may require one-time archival recovery.
    // These passes have no inexpensive reliable byte denominator here,
    // so progress is explicitly indeterminate rather than invented.
    let archived_bytes: i64 =
        tx.query_row("SELECT COALESCE(SUM(byte_offset),0) FROM cursors WHERE byte_offset>0", [], |row| row.get(0))?;
    let history_version: Option<String> = tx
        .query_row("SELECT value FROM settings WHERE key='system_history_version'", [], |row| row.get(0))
        .optional()?;
    if archived_bytes > 0 && history_version.as_deref() != Some("1") {
        report(CatalogProgress {
            phase: "Recovering historical scan and visit dates",
            completed: 0,
            total: None,
            unit: "files",
            detail: "Reading previously indexed journal history",
        });
    }
    backfill_system_history(&tx, &filenames)?;
    // Re-index cached body Scans and their system-level summaries only when
    // the respective schema version changes; report exact row counts.
    crate::records::backfill_with_progress(&tx, &mut |completed, total| {
        report(CatalogProgress {
            phase: "Indexing body records",
            completed,
            total: Some(total),
            unit: "bodies",
            detail: "Rebuilding personal record categories",
        });
    })?;
    crate::system_records::backfill_with_progress(&tx, &mut |completed, total| {
        report(CatalogProgress {
            phase: "Indexing system records",
            completed,
            total: Some(total),
            unit: "systems",
            detail: "Summarizing journal-scanned systems",
        });
    })?;
    let coordinate_version: Option<String> = tx
        .query_row("SELECT value FROM settings WHERE key='galactic_coordinate_version'", [], |row| row.get(0))
        .optional()?;
    if archived_bytes > 0 && coordinate_version.as_deref() != Some(GALACTIC_COORDINATE_VERSION) {
        report(CatalogProgress {
            phase: "Recovering historical system positions",
            completed: 0,
            total: None,
            unit: "files",
            detail: "Checking archived FSDJump and Location events",
        });
    }
    let coordinate_backfill = backfill_coordinates(&tx, &filenames)?;
    let mut coordinate_updates = 0usize;
    let mut invalid_coordinates = 0usize;
    let mut active_address: Option<String> =
        tx.query_row("SELECT value FROM settings WHERE key='current_address'", [], |row| row.get(0)).optional()?;
    let mut active_name: Option<String> =
        tx.query_row("SELECT value FROM settings WHERE key='current_name'", [], |row| row.get(0)).optional()?;
    let mut processed = 0usize;
    let mut body_updates = 0usize;
    let mut record_changed_systems = BTreeSet::<String>::new();

    // Count the actual unimported bytes, after any versioned cursor reset.
    // Never report 100% for text still held as an incomplete journal line.
    let mut journal_bytes_total = 0_u64;
    for file in &filenames {
        let key = file.to_string_lossy();
        let cursor: u64 = tx
            .query_row("SELECT byte_offset FROM cursors WHERE file_path=?1", [key.as_ref()], |row| row.get::<_, i64>(0))
            .optional()?
            .unwrap_or(0)
            .max(0) as u64;
        let size = fs::metadata(file)?.len();
        journal_bytes_total += if size < cursor { size } else { size - cursor };
    }
    let mut journal_bytes_done = 0_u64;
    if journal_bytes_total > 0 {
        report(CatalogProgress {
            phase: "Reading Elite Dangerous journals",
            completed: 0,
            total: Some(journal_bytes_total),
            unit: "bytes",
            detail: "Importing new journal events",
        });
    }

    for file in filenames {
        let key = file.to_string_lossy().to_string();
        let journal_file = journal_file_name(&file);
        let mut offset: u64 = tx
            .query_row("SELECT byte_offset FROM cursors WHERE file_path=?1", [&key], |row| row.get::<_, i64>(0))
            .optional()?
            .unwrap_or(0)
            .max(0) as u64;
        let file_size = fs::metadata(&file)?.len();
        if file_size == offset {
            continue;
        } // No disk read needed for unchanged historical journals.
        if file_size < offset {
            offset = 0;
        }
        let starting_offset = offset;
        let mut next_report = offset.saturating_add(1024 * 1024);
        let input = File::open(&file)?;
        let mut reader = BufReader::new(input);
        reader.seek(SeekFrom::Start(offset))?;

        loop {
            let mut line = Vec::new();
            let bytes = reader.read_until(b'\n', &mut line)?;
            if bytes == 0 {
                break;
            }
            // Never advance past an incomplete line. It will be completed next poll.
            if line.last() != Some(&b'\n') {
                break;
            }
            offset = reader.stream_position()?;
            if journal_bytes_total > 0 && offset >= next_report {
                report(CatalogProgress {
                    phase: "Reading Elite Dangerous journals",
                    completed: journal_bytes_done + offset.saturating_sub(starting_offset),
                    total: Some(journal_bytes_total),
                    unit: "bytes",
                    detail: "Importing new journal events",
                });
                next_report = offset.saturating_add(1024 * 1024);
            }
            let trimmed = String::from_utf8_lossy(&line);
            let cleaned = trimmed.trim().trim_start_matches('\u{feff}');
            let event = match serde_json::from_str::<Value>(cleaned) {
                Ok(value) if value.is_object() => value,
                _ => continue,
            };
            processed += 1;
            let kind = event_type(&event);
            let event_time = event_text(&event, "timestamp").unwrap_or("");
            if kind == "FSDJump" || kind == "Location" {
                if let Some(address) = decimal_address(&event) {
                    active_address = Some(address.clone());
                    active_name = event_text(&event, "StarSystem").map(str::to_string);
                    upsert_system(&tx, &address, active_name.as_deref().unwrap_or("Unknown system"), event_time)?;
                    record_system_history(&tx, &address, kind, event_time)?;
                    upsert_setting(&tx, "current_address", &address)?;
                    if let Some(name) = &active_name {
                        upsert_setting(&tx, "current_name", name)?;
                    }
                    // Missing StarPos stays unknown; malformed StarPos is
                    // rejected and never overwrites a stored position.
                    match star_pos(&event) {
                        StarPosField::Valid(position) => {
                            record_coordinates(&tx, &address, position, kind, event_time, &journal_file)?;
                            coordinate_updates += 1;
                        }
                        StarPosField::Invalid => invalid_coordinates += 1,
                        StarPosField::Missing => {}
                    }
                }
            } else if kind == "Scan" || kind == "ScanBaryCentre" {
                if let (Some(address), Some(id)) =
                    (decimal_address(&event).or_else(|| active_address.clone()), journal_number(&event, "BodyID"))
                {
                    let system_name =
                        event_text(&event, "StarSystem").or(active_name.as_deref()).unwrap_or("Unknown system");
                    upsert_system(&tx, &address, system_name, event_time)?;
                    if kind == "Scan" {
                        record_system_history(&tx, &address, kind, event_time)?;
                    }
                    let body_kind = if kind == "ScanBaryCentre" {
                        "Barycentre"
                    } else if event.get("StarType").and_then(Value::as_str).is_some() {
                        "Star"
                    } else if event.get("PlanetClass").and_then(Value::as_str).is_some() {
                        "Planet"
                    } else {
                        "Unknown"
                    };
                    let body_name = event_text(&event, "BodyName").unwrap_or("");
                    upsert_body(&tx, &address, id, body_name, body_kind, &event)?;
                    record_changed_systems.insert(address);
                    body_updates += 1;
                }
            } else if matches!(kind, "FSSBodySignals" | "SAASignalsFound" | "SAAScanComplete" | "ScanOrganic") {
                let id = if kind == "ScanOrganic" {
                    journal_number(&event, "Body")
                } else {
                    journal_number(&event, "BodyID")
                };
                if let (Some(address), Some(id)) = (decimal_address(&event).or_else(|| active_address.clone()), id) {
                    let system_name = event_text(&event, "StarSystem").or(active_name.as_deref()).unwrap_or("");
                    upsert_system(&tx, &address, system_name, event_time)?;
                    upsert_body_observation(&tx, &address, id, &event)?;
                    record_changed_systems.insert(address);
                    body_updates += 1;
                }
            }
        }
        journal_bytes_done += offset.saturating_sub(starting_offset);
        if journal_bytes_total > 0 {
            report(CatalogProgress {
                phase: "Reading Elite Dangerous journals",
                completed: journal_bytes_done,
                total: Some(journal_bytes_total),
                unit: "bytes",
                detail: "Importing new journal events",
            });
        }
        // Cursor key: the path as listed from the journal folder (absolute when
        // the configured folder is). Changing the folder starts new cursors.
        tx.execute(
            "INSERT INTO cursors(file_path,byte_offset) VALUES(?1,?2)
             ON CONFLICT(file_path) DO UPDATE SET byte_offset=excluded.byte_offset",
            params![key, offset as i64],
        )?;
    }
    // Refresh one aggregate per affected system after every body Scan and
    // observation event has been merged, never per six-second idle poll/frame.
    let changed_system_count = record_changed_systems.len() as u64;
    if changed_system_count > 0 {
        report(CatalogProgress {
            phase: "Updating system summaries",
            completed: 0,
            total: Some(changed_system_count),
            unit: "systems",
            detail: "Applying new scans and observations",
        });
    }
    for (index, address) in record_changed_systems.into_iter().enumerate() {
        crate::system_records::refresh(&tx, &address)?;
        if changed_system_count > 0 && ((index + 1) % 32 == 0 || index as u64 + 1 == changed_system_count) {
            report(CatalogProgress {
                phase: "Updating system summaries",
                completed: index as u64 + 1,
                total: Some(changed_system_count),
                unit: "systems",
                detail: "Applying new scans and observations",
            });
        }
    }
    let system_count: i64 = tx.query_row("SELECT COUNT(*) FROM systems", [], |row| row.get(0))?;
    if reports.get() > 0 {
        report(CatalogProgress {
            phase: "Saving journal catalog",
            completed: 0,
            total: None,
            unit: "",
            detail: "Committing indexed records to SQLite",
        });
    }
    tx.commit()?;
    Ok(ImportReport {
        journal_directory: dir.to_string_lossy().into_owned(),
        processed_events: processed,
        body_updates,
        system_count,
        coordinate_updates,
        invalid_coordinates,
        coordinate_backfill,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_first_install_reports_real_progress_then_idle_poll_is_silent() {
        let id = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("orbitographer-progress-{}-{id}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("test.sqlite3");
        let journal = dir.join("Journal.201001010000.01.log");
        let address = "18446744073709551610";
        let events = [
            format!(r#"{{"timestamp":"2020-01-01T00:00:00Z","event":"Location","SystemAddress":{address},"StarSystem":"Progress"}}"#),
            format!(r#"{{"timestamp":"2020-01-01T00:01:00Z","event":"Scan","SystemAddress":{address},"BodyID":1,"BodyName":"Progress 1","PlanetClass":"Rocky body","Radius":123456.0,"Parents":[{{"Star":0}}]}}"#),
        ].join("\n") + "\n";
        std::fs::write(&journal, &events).unwrap();
        initialize(&db).unwrap();
        put_setting(&db, "journal_directory", &dir.to_string_lossy()).unwrap();

        let mut reports = Vec::<(String, u64, Option<u64>, String)>::new();
        let first = import_journals_with_progress(&db, &dir, &mut |step| {
            reports.push((step.phase.to_owned(), step.completed, step.total, step.unit.to_owned()));
        })
        .unwrap();
        assert_eq!(first.processed_events, 2);
        let length = events.len() as u64;
        assert!(reports.iter().any(|(phase, done, total, unit)| phase == "Reading Elite Dangerous journals"
            && *done == length
            && *total == Some(length)
            && unit == "bytes"));
        assert!(reports.iter().any(|(phase, _, _, _)| phase == "Updating system summaries"));
        assert_eq!(reports.last().unwrap().0, "Saving journal catalog");
        assert_eq!(get_system(&db, address).unwrap().bodies.len(), 1);

        let mut idle = Vec::<String>::new();
        let second = import_journals_with_progress(&db, &dir, &mut |step| idle.push(step.phase.to_owned())).unwrap();
        assert_eq!(second.processed_events, 0);
        assert!(idle.is_empty(), "unchanged journal polls must not update the Activity panel");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn journal_history_timestamps_are_strict_utc_and_lexically_ordered() {
        assert_eq!(normalized_journal_utc("2021-01-18T03:20:00Z").as_deref(), Some("2021-01-18T03:20:00.000000000Z"));
        assert_eq!(normalized_journal_utc("2021-01-18T03:20:00.9Z").as_deref(), Some("2021-01-18T03:20:00.900000000Z"));
        assert!(normalized_journal_utc("2021-01-18T03:20:00Z") < normalized_journal_utc("2021-01-18T03:20:00.9Z"));
        assert!(normalized_journal_utc("2020-02-29T23:59:59Z").is_some());
        for invalid in [
            "2021-02-29T23:59:59Z",
            "2021-13-01T00:00:00Z",
            "2021-01-18T24:00:00Z",
            "2021-01-18T03:60:00Z",
            "2021-01-18T03:20:00+01:00",
            "2021-01-18T03:20:00.Z",
            "2021-01-18",
            "2021-01-18T03:20:00.1234567890Z",
        ] {
            assert_eq!(normalized_journal_utc(invalid), None, "{invalid}");
        }
    }

    #[test]
    fn historical_scan_and_visit_backfill_preserves_cursors_and_cached_scans() {
        let unique = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("orbitographer-history-{}-{}", std::process::id(), unique));
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("catalog.sqlite3");
        let journal = dir.join("Journal.181120000000.01.log");
        initialize(&db).unwrap();
        let addr = "18446744073709551610";
        let lines = [
            format!(r#"{{"timestamp":"2018-11-20T00:00:00Z","event":"Location","SystemAddress":{addr},"StarSystem":"Historical"}}"#),
            r#"{"timestamp":"2018-11-20T00:05:00Z","event":"Scan","BodyID":2,"BodyName":"Historical 2","PlanetClass":"Rocky body"}"#.to_string(),
            r#"{"timestamp":"2018-11-21T12:00:00Z","event":"FSSDiscoveryScan","Bodies":30}"#.to_string(),
            format!(r#"{{"timestamp":"2018-11-22T15:00:00Z","event":"FSDJump","SystemAddress":{addr},"StarSystem":"Historical"}}"#),
            r#"{"timestamp":"2018-11-18T22:00:00.4Z","event":"Scan","BodyID":2,"BodyName":"Historical 2"}"#.to_string(),
            r#"{"timestamp":"no-date","event":"Location","SystemAddress":999,"StarSystem":"Invalid"}"#.to_string(),
        ];
        let imported = lines.join("\n") + "\n";
        std::fs::write(
            &journal,
            format!("{imported}{{\"timestamp\":\"2018-10-01T00:00:00Z\",\"event\":\"Scan\",\"BodyID\":1}}\n"),
        )
        .unwrap();
        let mut conn = open(&db).unwrap();
        {
            let tx = conn.transaction().unwrap();
            upsert_system(&tx, addr, "Historical", "").unwrap();
            upsert_setting(&tx, "system_history_version", "0").unwrap();
            tx.execute(
                "INSERT INTO cursors(file_path,byte_offset) VALUES(?1,?2)",
                params![journal.to_string_lossy().as_ref(), imported.len() as i64],
            )
            .unwrap();
            tx.execute("INSERT INTO bodies(system_address,body_id,name,kind,scan_json) VALUES(?1,2,'Historical 2','Planet','{\"Radius\":12345}')",
                params![addr]).unwrap();
            backfill_system_history(&tx, std::slice::from_ref(&journal)).unwrap();
            backfill_system_history(&tx, std::slice::from_ref(&journal)).unwrap();
            tx.commit().unwrap();
        }
        let snapshot = get_system(&db, addr).unwrap();
        assert_eq!(snapshot.first_scan_at.as_deref(), Some("2018-11-18T22:00:00.400000000Z"));
        assert_eq!(snapshot.last_visited_at.as_deref(), Some("2018-11-22T15:00:00.000000000Z"));
        assert_eq!(snapshot.bodies[0].scan["Radius"], 12345);
        let offset: i64 = conn.query_row("SELECT byte_offset FROM cursors", [], |row| row.get(0)).unwrap();
        assert_eq!(offset as usize, imported.len(), "historical replay never advances cursor");
        drop(conn);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn system_history_updates_are_monotone_and_ignore_non_visit_events() {
        let unique = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let db = std::env::temp_dir().join(format!("orbitographer-history-update-{}-{unique}.db", std::process::id()));
        initialize(&db).unwrap();
        let mut conn = open(&db).unwrap();
        let tx = conn.transaction().unwrap();
        let addr = "9007199254740993";
        upsert_system(&tx, addr, "Example", "").unwrap();
        record_system_history(&tx, addr, "Scan", "2026-11-20T18:00:00Z").unwrap();
        record_system_history(&tx, addr, "Scan", "2026-11-18T18:00:00Z").unwrap();
        record_system_history(&tx, addr, "ScanBaryCentre", "2026-11-10T00:00:00Z").unwrap();
        record_system_history(&tx, addr, "FSDJump", "2026-11-15T12:00:00Z").unwrap();
        record_system_history(&tx, addr, "Location", "2026-11-21T12:00:00Z").unwrap();
        record_system_history(&tx, addr, "FSSBodySignals", "2026-11-25T12:00:00Z").unwrap();
        record_system_history(&tx, addr, "Location", "2026-11-19T12:00:00Z").unwrap();
        tx.commit().unwrap();
        let snapshot = get_system(&db, addr).unwrap();
        assert_eq!(snapshot.first_scan_at.as_deref(), Some("2026-11-18T18:00:00.000000000Z"));
        assert_eq!(snapshot.last_visited_at.as_deref(), Some("2026-11-21T12:00:00.000000000Z"));
        drop(conn);
        let _ = std::fs::remove_file(db);
    }

    #[test]
    fn searches_and_paginates_entire_catalog_without_truncation() {
        let unique = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let file = std::env::temp_dir().join(format!("orbitographer-pagination-{}-{}.db", std::process::id(), unique));
        let _ = std::fs::remove_file(&file);
        initialize(&file).unwrap();
        let mut conn = open(&file).unwrap();
        {
            let tx = conn.transaction().unwrap();
            for i in 0..625 {
                let address = (9_007_199_254_740_993_u64 + i as u64).to_string();
                upsert_system(&tx, &address, &format!("Visited Sector {:03}", i), &format!("2026-11-12T{:05}", i))
                    .unwrap();
            }
            upsert_system(&tx, "77", "100% Real_Region", "2026-11-12T99999").unwrap();
            tx.commit().unwrap();
        }

        // More than 500 systems proves that the old hard cutoff is gone.
        let none = ContentsFilter::default();
        let mut addresses = std::collections::HashSet::new();
        let mut offset = Some(0);
        let mut pages = 0;
        while let Some(index) = offset {
            let page = search_systems(&file, "", index, 60, &none).unwrap();
            assert_eq!(page.total, 626);
            assert!(!page.items.is_empty() && page.items.len() <= 60);
            for item in &page.items {
                assert!(addresses.insert(item.address.clone()), "duplicate address");
            }
            pages += 1;
            offset = page.next_offset;
            assert!(pages < 20, "pagination must terminate");
        }
        assert!(pages > 10);
        assert_eq!(addresses.len(), 626);
        assert!(addresses.contains("9007199254740993"));

        let search = search_systems(&file, "SECTOR 012", 0, 60, &none).unwrap();
        assert_eq!(search.total, 1);
        assert_eq!(search.items[0].name, "Visited Sector 012");
        assert_eq!(search.next_offset, None);
        let by_address = search_systems(&file, "9007199254740993", 0, 60, &none).unwrap();
        assert_eq!(by_address.total, 1);
        assert_eq!(by_address.items[0].address, "9007199254740993");
        let wildcard = search_systems(&file, "% Real_", 0, 60, &none).unwrap();
        assert_eq!(wildcard.total, 1);
        assert_eq!(wildcard.items[0].address, "77");
        assert!(search_systems(&file, "never visited", 0, 60, &none).unwrap().items.is_empty());
        assert!(search_systems(&file, "", -1, 9999, &none).unwrap().items.len() <= 100);
        drop(conn);
        let _ = std::fs::remove_file(file);
    }

    #[test]
    fn preserves_high_64_bit_system_ids() {
        let val: Value = serde_json::from_str(r#"{"SystemAddress":18446744073709551610}"#).unwrap();
        assert_eq!(decimal_address(&val).unwrap(), "18446744073709551610");
    }
    #[test]
    fn source_merge_does_not_delete_older_fields() {
        let unique = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let file = std::env::temp_dir().join(format!("orbitographer-test-{}-{}.db", std::process::id(), unique));
        let _ = std::fs::remove_file(&file);
        initialize(&file).unwrap();
        let mut conn = open(&file).unwrap();
        {
            let tx = conn.transaction().unwrap();
            upsert_system(&tx, "9007199254740993", "Test", "2026-01-01").unwrap();
            let original = serde_json::json!({"PlanetClass":"Icy body","BodyID":1,
                "MassEM":0.1,"SystemAddress":9007199254740993_u64});
            upsert_body(&tx, "9007199254740993", 1, "A 1", "Planet", &original).unwrap();
            let update = serde_json::json!({"BodyID":1, "WasMapped":true});
            upsert_body(&tx, "9007199254740993", 1, "", "Unknown", &update).unwrap();
            tx.commit().unwrap();
        }
        let snap = get_system(&file, "9007199254740993").unwrap();
        assert_eq!(snap.bodies[0].scan["MassEM"], 0.1);
        assert_eq!(snap.bodies[0].scan["WasMapped"], true);
        assert_eq!(snap.bodies[0].scan["SystemAddress"], "9007199254740993");
        drop(conn);
        let _ = std::fs::remove_file(file);
    }
    #[test]
    fn sparse_rescan_keeps_the_epoch_of_the_original_mean_anomaly() {
        let unique = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let db = std::env::temp_dir().join(format!("orbitographer-anomaly-epoch-{}-{}.db", std::process::id(), unique));
        let _ = std::fs::remove_file(&db);
        initialize(&db).unwrap();
        {
            let mut conn = open(&db).unwrap();
            let tx = conn.transaction().unwrap();
            upsert_system(&tx, "123", "Epoch Test", "2026-11-13").unwrap();
            let first = serde_json::json!({
                "timestamp": "2026-01-01T01:02:03Z",
                "BodyID": 1,
                "PlanetClass": "Rocky body",
                "MeanAnomaly": 123.5
            });
            upsert_body(&tx, "123", 1, "Epoch Test 1", "Planet", &first).unwrap();
            let newer_sparse = serde_json::json!({
                "timestamp": "2026-11-13T01:02:03Z",
                "BodyID": 1,
                "WasMapped": true
            });
            upsert_body(&tx, "123", 1, "", "Unknown", &newer_sparse).unwrap();
            tx.commit().unwrap();
        }
        let snapshot = get_system(&db, "123").unwrap();
        let scan = &snapshot.bodies[0].scan;
        assert_eq!(scan["MeanAnomaly"], 123.5);
        assert_eq!(scan["MeanAnomalyTimestamp"], "2026-01-01T01:02:03Z");
        assert_eq!(scan["timestamp"], "2026-11-13T01:02:03Z");
        let _ = std::fs::remove_file(db);
    }
    #[test]
    fn imports_complete_lines_then_resumes_partial_journal_without_duplicates() {
        use std::io::Write;
        let unique = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let root = std::env::temp_dir().join(format!("orbitographer-import-{}-{}", std::process::id(), unique));
        let journal_dir = root.join("game-journals");
        std::fs::create_dir_all(&journal_dir).unwrap();
        let db = root.join("state.sqlite");
        initialize(&db).unwrap();
        put_setting(&db, "journal_directory", &journal_dir.to_string_lossy()).unwrap();
        let journal = journal_dir.join("Journal.2026-11-12T010000.01.log");
        let context = r#"{"timestamp":"2026-11-12T01:00:00Z","event":"Location","StarSystem":"Example","SystemAddress":9007199254740997}"#;
        let planet = r#"{"timestamp":"2026-11-12T01:01:00Z","event":"Scan","SystemAddress":9007199254740997,"BodyID":1,"BodyName":"Example 1","PlanetClass":"Icy body","Radius":1000000}"#;
        let partial = r#"{"timestamp":"2026-11-12T01:02:00Z","event":"Scan","SystemAddress":9007199254740997,"BodyID":2,"BodyName":"Example 2","PlanetClass":"Rocky body"}"#;
        std::fs::write(&journal, format!("{}\n{}\n{}", context, planet, partial)).unwrap();
        let first = import_journals(&db).unwrap();
        assert_eq!(first.processed_events, 2);
        assert_eq!(first.body_updates, 1);
        assert_eq!(get_setting(&db, "current_address").unwrap().unwrap(), "9007199254740997");
        assert_eq!(get_system(&db, "9007199254740997").unwrap().bodies.len(), 1);
        std::fs::OpenOptions::new().append(true).open(&journal).unwrap().write_all(b"\n").unwrap();
        let second = import_journals(&db).unwrap();
        assert_eq!(second.processed_events, 1);
        assert_eq!(get_system(&db, "9007199254740997").unwrap().bodies.len(), 2);
        let third = import_journals(&db).unwrap();
        assert_eq!(third.processed_events, 0);
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn migration_recovers_historical_signals_and_organic_events_without_scan_loss() {
        let unique = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let root = std::env::temp_dir().join(format!("orbitographer-observations-{}-{}", std::process::id(), unique));
        let journal_dir = root.join("game-journals");
        std::fs::create_dir_all(&journal_dir).unwrap();
        let db = root.join("state.sqlite");
        initialize(&db).unwrap();
        put_setting(&db, "journal_directory", &journal_dir.to_string_lossy()).unwrap();

        let address = "18446744073709551610";
        let journal = journal_dir.join("Journal.2026-11-12T090000.01.log");
        let events = [
            r#"{"timestamp":"2026-11-12T09:00:00Z","event":"Location","StarSystem":"Rich","SystemAddress":18446744073709551610}"#,
            r#"{"timestamp":"2026-11-12T09:01:00Z","event":"FSSBodySignals","SystemAddress":18446744073709551610,"BodyID":9,"BodyName":"Rich 9","Signals":[{"Type":"$SAA_SignalType_Biological;","Count":2}]}"#,
            r#"{"timestamp":"2026-11-12T09:02:00Z","event":"Scan","SystemAddress":18446744073709551610,"BodyID":9,"BodyName":"Rich 9","ScanType":"Detailed","PlanetClass":"Icy body","MassEM":0.1,"Radius":1000000}"#,
            r#"{"timestamp":"2026-11-12T09:03:00Z","event":"SAASignalsFound","SystemAddress":18446744073709551610,"BodyID":9,"BodyName":"Rich 9","Signals":[{"Type_Localised":"Geological","Count":3}],"Genuses":[{"Genus_Localised":"Bacterium"}]}"#,
            r#"{"timestamp":"2026-11-12T09:04:00Z","event":"SAASignalsFound","SystemAddress":18446744073709551610,"BodyID":9,"BodyName":"Rich 9 A Ring","Signals":[{"Type_Localised":"Low Temperature Diamonds","Count":1}]}"#,
            r#"{"timestamp":"2026-11-12T09:05:00Z","event":"SAAScanComplete","SystemAddress":18446744073709551610,"BodyID":9,"BodyName":"Rich 9","ProbesUsed":4,"EfficiencyTarget":6}"#,
            r#"{"timestamp":"2026-11-12T09:06:00Z","event":"ScanOrganic","SystemAddress":18446744073709551610,"Body":9,"Species":"Stratum","Variant":"Stratum-A","ScanType":"Log"}"#,
            r#"{"timestamp":"2026-11-12T09:07:00Z","event":"ScanOrganic","SystemAddress":18446744073709551610,"Body":9,"Species":"Stratum","Variant":"Stratum-A","ScanType":"Analyse"}"#,
        ];
        let content = events.join("\n") + "\n";
        std::fs::write(&journal, &content).unwrap();

        // Simulate an older successful import whose cursor was already at EOF
        // before support for FSS/SAA/organic observations existed.
        {
            let mut conn = open(&db).unwrap();
            let tx = conn.transaction().unwrap();
            upsert_system(&tx, address, "Rich", "2026-11-12T09:02:00Z").unwrap();
            let scan: Value = serde_json::from_str(events[2]).unwrap();
            upsert_body(&tx, address, 9, "Rich 9", "Planet", &scan).unwrap();
            tx.execute(
                "INSERT INTO cursors(file_path,byte_offset) VALUES(?1,?2)",
                params![journal.to_string_lossy(), content.len() as i64],
            )
            .unwrap();
            tx.commit().unwrap();
        }
        let first = import_journals(&db).unwrap();
        assert_eq!(first.processed_events, events.len());
        assert_eq!(get_setting(&db, "body_observation_version").unwrap().as_deref(), Some("1"));
        let system = get_system(&db, address).unwrap();
        assert_eq!(system.bodies.len(), 1);
        let body = &system.bodies[0];
        assert_eq!(body.kind, "Planet");
        assert_eq!(body.name, "Rich 9");
        assert_eq!(body.scan["SystemAddress"], address);
        assert_eq!(body.scan["MassEM"], 0.1);
        assert_eq!(body.scan["event"], "Scan");
        assert_eq!(body.scan["timestamp"], "2026-11-12T09:02:00Z");
        assert_eq!(body.scan["FSSSignals"][0]["Count"], 2);
        assert_eq!(body.scan["SAAObservations"].as_array().unwrap().len(), 2);
        assert_eq!(body.scan["MappedByPlayer"], true);
        assert_eq!(body.scan["MappingProbesUsed"], 4);
        assert_eq!(body.scan["OrganicObservations"].as_array().unwrap().len(), 2);
        let repeated = import_journals(&db).unwrap();
        assert_eq!(repeated.processed_events, 0);
        let reloaded = get_system(&db, address).unwrap();
        assert_eq!(reloaded.bodies[0].scan["SAAObservations"].as_array().unwrap().len(), 2);
        assert_eq!(reloaded.bodies[0].scan["OrganicObservations"].as_array().unwrap().len(), 2);
        let _ = std::fs::remove_dir_all(root);
    }

    fn temp_db(label: &str) -> PathBuf {
        let unique = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let file = std::env::temp_dir().join(format!("orbitographer-{label}-{}-{}.db", std::process::id(), unique));
        let _ = std::fs::remove_file(&file);
        file
    }
    fn facets_of(db: &Path, address: &str, id: i64) -> Vec<String> {
        let conn = open(db).unwrap();
        let mut stmt = conn
            .prepare("SELECT facet FROM body_facets WHERE system_address=?1 AND body_id=?2 ORDER BY facet")
            .unwrap();
        let rows = stmt.query_map(params![address, id], |row| row.get(0)).unwrap();
        rows.collect::<rusqlite::Result<Vec<String>>>().unwrap()
    }
    /// Insert one system and its bodies through the production upsert path.
    fn seed(db: &Path, address: &str, name: &str, time: &str, bodies: &[(i64, &str, &str, Value)]) {
        let mut conn = open(db).unwrap();
        let tx = conn.transaction().unwrap();
        upsert_system(&tx, address, name, time).unwrap();
        for (id, body_name, kind, scan) in bodies {
            upsert_body(&tx, address, *id, body_name, kind, scan).unwrap();
        }
        tx.commit().unwrap();
    }
    fn filter(groups: &[&[&str]], match_all: bool) -> ContentsFilter {
        ContentsFilter { groups: groups.iter().map(|g| g.iter().map(|v| v.to_string()).collect()).collect(), match_all }
    }
    fn addresses(page: &SystemSearchPage) -> Vec<String> {
        let mut found: Vec<String> = page.items.iter().map(|item| item.address.clone()).collect();
        found.sort();
        found
    }

    #[test]
    fn facets_are_exact_recorded_values_and_never_guesses() {
        let db = temp_db("facets-exact");
        initialize(&db).unwrap();
        seed(
            &db,
            "1",
            "Exact",
            "2026-11-19",
            &[
                (1, "Exact A", "Star", serde_json::json!({"StarType": "WO"})),
                (2, "Exact B", "Star", serde_json::json!({"StarType": " o "})),
                (3, "Exact C", "Star", serde_json::json!({"StarType": "DOV"})),
                (4, "Exact D", "Star", serde_json::json!({"StarType": "A_BlueWhiteSuperGiant"})),
                (
                    5,
                    "Exact 1",
                    "Planet",
                    serde_json::json!({"PlanetClass": "Earthlike body",
                "TerraformState": "Candidate for terraforming", "Landable": false}),
                ),
                (
                    6,
                    "Exact 2",
                    "Planet",
                    serde_json::json!({"PlanetClass": "High metal content body",
                "TerraformState": "Terraformable", "Landable": true}),
                ),
                (
                    7,
                    "Exact 3",
                    "Planet",
                    serde_json::json!({"PlanetClass": "Sudarsky class II gas giant",
                "TerraformState": "", "Landable": "true"}),
                ),
                // Missing classification data produces no facet at all (unknown).
                (8, "Exact 4", "Planet", serde_json::json!({"MassEM": 1.0})),
                (9, "Exact E", "Star", serde_json::json!({"StarType": ""})),
                (10, "Exact A Belt Cluster 1", "Unknown", serde_json::json!({"BodyID": 10})),
                (11, "Exact F", "Star", serde_json::json!({"StarType": 5})),
            ],
        );
        assert_eq!(facets_of(&db, "1", 1), ["star:WO"]);
        assert_eq!(facets_of(&db, "1", 2), ["star:O"]);
        assert_eq!(facets_of(&db, "1", 3), ["star:DOV"]);
        assert_eq!(facets_of(&db, "1", 4), ["star:A_BLUEWHITESUPERGIANT"]);
        assert_eq!(facets_of(&db, "1", 5), ["planet:earthlikebody", "terraform:terraformable"]);
        assert_eq!(facets_of(&db, "1", 6), ["landable:true", "planet:highmetalcontentbody", "terraform:terraformable"]);
        // A string "true" is not a recorded boolean Landable.
        assert_eq!(facets_of(&db, "1", 7), ["planet:sudarskyclassiigasgiant"]);
        for id in [8, 9, 10, 11] {
            assert!(facets_of(&db, "1", id).is_empty(), "body {id} must not gain a guessed facet");
        }
        let _ = std::fs::remove_file(db);
    }

    #[test]
    fn facets_follow_sparse_rescans_reclassification_and_observations() {
        let db = temp_db("facets-live");
        initialize(&db).unwrap();
        let address = "18446744073709551610";
        // An observation can arrive before the Scan: no classification yet.
        seed(&db, address, "Live", "2026-11-19T01", &[(3, "Live 3", "Unknown", serde_json::json!({"FSSSignals": []}))]);
        assert!(facets_of(&db, address, 3).is_empty());
        seed(
            &db,
            address,
            "Live",
            "2026-11-19T02",
            &[(
                3,
                "Live 3",
                "Planet",
                serde_json::json!({"PlanetClass": "Water world",
                "TerraformState": "Terraformable"}),
            )],
        );
        assert_eq!(facets_of(&db, address, 3), ["planet:waterworld", "terraform:terraformable"]);
        // A sparse later merge keeps the recorded class (upsert merges JSON).
        seed(&db, address, "Live", "2026-11-19T03", &[(3, "", "Unknown", serde_json::json!({"WasMapped": true}))]);
        assert_eq!(facets_of(&db, address, 3), ["planet:waterworld", "terraform:terraformable"]);
        // A corrected recorded value replaces the old facet rather than adding one.
        seed(
            &db,
            address,
            "Live",
            "2026-11-19T04",
            &[(
                3,
                "Live 3",
                "Planet",
                serde_json::json!({"PlanetClass": "Earthlike body",
                "TerraformState": "Terraformed"}),
            )],
        );
        assert_eq!(facets_of(&db, address, 3), ["planet:earthlikebody", "terraform:terraformed"]);
        open(&db).unwrap().execute("DELETE FROM bodies WHERE body_id=3", []).unwrap();
        assert!(facets_of(&db, address, 3).is_empty());
        let _ = std::fs::remove_file(db);
    }

    #[test]
    fn existing_catalog_is_backfilled_once_from_cached_scans() {
        let db = temp_db("facets-backfill");
        // A pre-facet catalog: original schema and rows only.
        {
            let conn = Connection::open(&db).unwrap();
            conn.execute_batch(
                r#"CREATE TABLE systems (address TEXT PRIMARY KEY, name TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT '');
                 CREATE TABLE bodies (system_address TEXT NOT NULL, body_id INTEGER NOT NULL, name TEXT NOT NULL,
                   kind TEXT NOT NULL, scan_json TEXT NOT NULL, PRIMARY KEY(system_address, body_id));
                 CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                 INSERT INTO systems VALUES('9007199254740993','Legacy','2026-01-01');
                 INSERT INTO bodies VALUES('9007199254740993',1,'Legacy A','Star','{"StarType":"WC"}');
                 INSERT INTO bodies VALUES('9007199254740993',2,'Legacy 1','Planet','{"PlanetClass":"Ammonia world"}');
                 INSERT INTO bodies VALUES('9007199254740993',3,'Legacy 2','Planet','not json');"#
            ).unwrap();
        }
        initialize(&db).unwrap();
        assert_eq!(get_setting(&db, "body_facet_version").unwrap().as_deref(), Some(BODY_FACET_VERSION));
        assert_eq!(facets_of(&db, "9007199254740993", 1), ["star:WC"]);
        assert_eq!(facets_of(&db, "9007199254740993", 2), ["planet:ammoniaworld"]);
        assert!(facets_of(&db, "9007199254740993", 3).is_empty(), "malformed JSON yields no facet");
        // Idempotent: a second start neither duplicates nor loses facets.
        initialize(&db).unwrap();
        let count: i64 =
            open(&db).unwrap().query_row("SELECT COUNT(*) FROM body_facets", [], |row| row.get(0)).unwrap();
        assert_eq!(count, 2);
        // A missing trigger (e.g. a damaged schema) is repaired on the next start.
        open(&db).unwrap().execute_batch("DROP TRIGGER bodies_facets_after_update;").unwrap();
        initialize(&db).unwrap();
        let triggers: i64 = open(&db)
            .unwrap()
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='trigger' AND name LIKE 'bodies_facets_%'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(triggers, 3);
        let _ = std::fs::remove_file(db);
    }

    #[test]
    fn contents_search_semantics_are_exact_and_combine_with_text_by_and() {
        let db = temp_db("facets-search");
        initialize(&db).unwrap();
        let star = |code: &str| serde_json::json!({"StarType": code});
        let planet = |class: &str| serde_json::json!({"PlanetClass": class});
        seed(&db, "100", "Alpha Wolf", "2026-11-19T01", &[(0, "Alpha Wolf A", "Star", star("WO"))]);
        seed(
            &db,
            "200",
            "Beta Ordinary",
            "2026-11-19T02",
            &[(0, "Beta Ordinary A", "Star", star("O")), (5, "Beta Ordinary 1", "Planet", planet("Earthlike body"))],
        );
        seed(&db, "300", "Gamma Dwarf", "2026-11-19T03", &[(0, "Gamma Dwarf A", "Star", star("DO"))]);
        seed(
            &db,
            "400",
            "Delta Wolf",
            "2026-11-19T04",
            &[(0, "Delta Wolf A", "Star", star("WN")), (4, "Delta Wolf 2", "Planet", planet("Earthlike body"))],
        );
        // Incomplete journal data: unknown star class must not match anything.
        seed(
            &db,
            "18446744073709551615",
            "Epsilon Unknown",
            "2026-11-19T05",
            &[(0, "Epsilon Unknown A", "Star", serde_json::json!({"Radius": 1.0}))],
        );
        let wolf_rayet: &[&str] = &["star:W", "star:WN", "star:WNC", "star:WC", "star:WO"];
        let earthlike: &[&str] = &["planet:earthlikebody", "planet:earthlikeworld"];

        let o_class = search_systems(&db, "", 0, 60, &filter(&[&["star:O"]], true)).unwrap();
        assert_eq!(addresses(&o_class), ["200"], "O must not match WO or DO");
        let wr = search_systems(&db, "", 0, 60, &filter(&[wolf_rayet], true)).unwrap();
        assert_eq!(addresses(&wr), ["100", "400"]);
        assert_eq!(wr.total, 2);
        let all = search_systems(&db, "", 0, 60, &filter(&[wolf_rayet, earthlike], true)).unwrap();
        assert_eq!(addresses(&all), ["400"], "ALL requires both a WR star and an ELW");
        let any = search_systems(&db, "", 0, 60, &filter(&[wolf_rayet, earthlike], false)).unwrap();
        assert_eq!(addresses(&any), ["100", "200", "400"]);
        let text_and = search_systems(&db, "wolf", 0, 60, &filter(&[earthlike], true)).unwrap();
        assert_eq!(addresses(&text_and), ["400"], "text AND contents");
        let nothing = search_systems(&db, "alpha", 0, 60, &filter(&[earthlike], true)).unwrap();
        assert_eq!(nothing.total, 0);
        assert!(nothing.items.is_empty() && nothing.next_offset.is_none());
        // Without a contents filter every system (including incomplete data) is listed.
        let unfiltered = search_systems(&db, "", 0, 60, &ContentsFilter::default()).unwrap();
        assert_eq!(unfiltered.total, 5);
        assert!(unfiltered.items.iter().all(|item| item.matches.is_empty() && item.match_count.is_none()));
        assert!(unfiltered.items.iter().any(|item| item.address == "18446744073709551615"));

        // Each result explains which recorded bodies matched.
        let delta = all.items.iter().find(|item| item.address == "400").unwrap();
        assert_eq!(delta.match_count, Some(2));
        let explained: Vec<(&str, &str)> =
            delta.matches.iter().map(|m| (m.body_name.as_str(), m.facet.as_str())).collect();
        assert_eq!(explained, [("Delta Wolf A", "star:WN"), ("Delta Wolf 2", "planet:earthlikebody")]);

        // Unsupported values are rejected, never widened into substring matches.
        for bad in [
            filter(&[&["star:%"]], true),
            filter(&[&["O"]], true),
            filter(&[&[]], true),
            filter(&[&["star:O' OR 1=1"]], true),
        ] {
            assert!(search_systems(&db, "", 0, 60, &bad).is_err(), "{bad:?}");
        }
        let _ = std::fs::remove_file(db);
    }

    #[test]
    fn contents_search_paginates_the_whole_filtered_catalog() {
        let db = temp_db("facets-pages");
        initialize(&db).unwrap();
        {
            let mut conn = open(&db).unwrap();
            let tx = conn.transaction().unwrap();
            for i in 0..400u64 {
                let address = (9_007_199_254_740_993_u64 + i).to_string();
                upsert_system(&tx, &address, &format!("Paged {i:03}"), &format!("2026-11-19T{i:05}")).unwrap();
                let class = if i % 3 == 0 { "Earthlike body" } else { "Icy body" };
                upsert_body(
                    &tx,
                    &address,
                    1,
                    &format!("Paged {i:03} 1"),
                    "Planet",
                    &serde_json::json!({"PlanetClass": class}),
                )
                .unwrap();
            }
            tx.commit().unwrap();
        }
        let earthlike = filter(&[&["planet:earthlikebody"]], true);
        let mut seen = std::collections::HashSet::new();
        let mut offset = Some(0);
        let mut pages = 0;
        while let Some(index) = offset {
            let page = search_systems(&db, "", index, 60, &earthlike).unwrap();
            assert_eq!(page.total, 134);
            for item in &page.items {
                assert!(seen.insert(item.address.clone()), "duplicate {}", item.address);
                assert_eq!(item.match_count, Some(1));
            }
            offset = page.next_offset;
            pages += 1;
            assert!(pages < 10);
        }
        assert_eq!(pages, 3);
        assert_eq!(seen.len(), 134);
        assert!(seen.contains("9007199254740993"), "exact decimal 64-bit IDs survive");
        let _ = std::fs::remove_file(db);
    }

    #[test]
    fn imported_journal_scans_are_searchable_immediately() {
        let unique = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let root = std::env::temp_dir().join(format!("orbitographer-facet-import-{}-{}", std::process::id(), unique));
        let journal_dir = root.join("game-journals");
        std::fs::create_dir_all(&journal_dir).unwrap();
        let db = root.join("state.sqlite");
        initialize(&db).unwrap();
        put_setting(&db, "journal_directory", &journal_dir.to_string_lossy()).unwrap();
        let journal = journal_dir.join("Journal.2026-11-19T010000.01.log");
        let lines = [
            r#"{"timestamp":"2026-11-19T01:00:00Z","event":"FSDJump","StarSystem":"Live Wolf","SystemAddress":18446744073709551610}"#,
            r#"{"timestamp":"2026-11-19T01:01:00Z","event":"Scan","SystemAddress":18446744073709551610,"BodyID":0,"BodyName":"Live Wolf A","StarType":"WC"}"#,
        ];
        std::fs::write(&journal, lines.join("\n") + "\n").unwrap();
        let wolf = filter(&[&["star:WC"]], true);
        assert_eq!(search_systems(&db, "", 0, 60, &wolf).unwrap().total, 0);
        import_journals(&db).unwrap();
        let found = search_systems(&db, "", 0, 60, &wolf).unwrap();
        assert_eq!(addresses(&found), ["18446744073709551610"]);
        assert_eq!(found.items[0].matches[0].body_name, "Live Wolf A");
        let _ = std::fs::remove_dir_all(root);
    }

    /// Owner-catalog benchmark (not run by default): copy the private SQLite
    /// catalog OUTSIDE source control and point ORBITOGRAPHER_BENCH_DB at it.
    #[test]
    #[ignore]
    fn benchmark_contents_search_on_catalog_copy() {
        let Ok(source) = std::env::var("ORBITOGRAPHER_BENCH_DB") else { return };
        let db = temp_db("facets-bench");
        std::fs::copy(&source, &db).unwrap();
        let started = std::time::Instant::now();
        initialize(&db).unwrap();
        println!("backfill/initialize: {:?}", started.elapsed());
        let started = std::time::Instant::now();
        initialize(&db).unwrap();
        println!("second initialize: {:?}", started.elapsed());
        let conn = open(&db).unwrap();
        let counts: (i64, i64, i64) = conn.query_row(
            "SELECT (SELECT COUNT(*) FROM systems),(SELECT COUNT(*) FROM bodies),(SELECT COUNT(*) FROM body_facets)",
            [], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?))).unwrap();
        println!("systems/bodies/facets: {counts:?}");
        let wr: &[&str] = &["star:W", "star:WN", "star:WNC", "star:WC", "star:WO"];
        for (label, query, contents) in [
            ("unfiltered", "", ContentsFilter::default()),
            ("O", "", filter(&[&["star:O"]], true)),
            ("Wolf-Rayet", "", filter(&[wr], true)),
            ("ELW", "", filter(&[&["planet:earthlikebody", "planet:earthlikeworld"]], true)),
            (
                "HMC+terraformable ALL",
                "",
                filter(&[&["planet:highmetalcontentbody"], &["terraform:terraformable"]], true),
            ),
            ("rocky ANY landable", "", filter(&[&["planet:rockybody"], &["landable:true"]], false)),
            ("text+ELW", "col", filter(&[&["planet:earthlikebody"]], true)),
        ] {
            let started = std::time::Instant::now();
            let page = search_systems(&db, query, 0, 60, &contents).unwrap();
            let first = started.elapsed();
            let started = std::time::Instant::now();
            let _ = search_systems(&db, query, 60, 60, &contents).unwrap();
            println!("{label}: total {} first page {:?} second page {:?}", page.total, first, started.elapsed());
        }
        drop(conn);
        let _ = std::fs::remove_file(db);
    }

    // ---- M3 Priority 9 Phase A: journal galactic coordinates ----

    fn temp_journal_root(label: &str) -> (PathBuf, PathBuf, PathBuf) {
        let unique = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let root = std::env::temp_dir().join(format!("orbitographer-{label}-{}-{}", std::process::id(), unique));
        let journal_dir = root.join("game-journals");
        std::fs::create_dir_all(&journal_dir).unwrap();
        let db = root.join("state.sqlite");
        (root, journal_dir, db)
    }
    fn position_of(db: &Path, address: &str) -> Option<GalacticPosition> {
        galactic_position(&open(db).unwrap(), address).unwrap()
    }
    fn xyz(position: &GalacticPosition) -> [f64; 3] {
        [position.x, position.y, position.z]
    }

    #[test]
    fn star_pos_is_parsed_strictly_and_never_partially() {
        let parse = |raw: &str| star_pos(&serde_json::from_str::<Value>(raw).unwrap());
        assert_eq!(
            parse(r#"{"StarPos":[25.21875,-20.90625,25899.96875]}"#),
            StarPosField::Valid([25.21875, -20.90625, 25899.96875])
        );
        // Integer JSON numbers are valid (Sol is written as [0.00000,...] or [0,0,0]).
        assert_eq!(parse(r#"{"StarPos":[0,0,0]}"#), StarPosField::Valid([0.0, 0.0, 0.0]));
        assert_eq!(parse(r#"{"event":"FSDJump"}"#), StarPosField::Missing);
        assert_eq!(parse(r#"{"StarPos":null}"#), StarPosField::Missing);
        for invalid in [
            r#"{"StarPos":[1.0,2.0]}"#,
            r#"{"StarPos":[1.0,2.0,3.0,4.0]}"#,
            r#"{"StarPos":["1.0",2.0,3.0]}"#,
            r#"{"StarPos":[1.0,null,3.0]}"#,
            r#"{"StarPos":{"x":1,"y":2,"z":3}}"#,
            r#"{"StarPos":"1,2,3"}"#,
            r#"{"StarPos":[1.0,2.0,1e300]}"#,
            r#"{"StarPos":[-100000.5,0,0]}"#,
            r#"{"StarPos":[]}"#,
        ] {
            assert_eq!(parse(invalid), StarPosField::Invalid, "{invalid}");
        }
    }

    #[test]
    fn fresh_import_records_positions_provenance_and_keeps_unknowns_unknown() {
        let (root, journal_dir, db) = temp_journal_root("coords-fresh");
        initialize(&db).unwrap();
        put_setting(&db, "journal_directory", &journal_dir.to_string_lossy()).unwrap();
        let journal = journal_dir.join("Journal.2026-11-19T010000.01.log");
        let events = [
            r#"{"timestamp":"2026-11-19T01:00:00Z","event":"Location","StarSystem":"Sol","SystemAddress":10477373803,"StarPos":[0.00000,0.00000,0.00000]}"#,
            r#"{"timestamp":"2026-11-19T01:10:00Z","event":"FSDJump","StarSystem":"Colonia","SystemAddress":3238296097059,"StarPos":[-9530.50000,-910.28125,19808.12500]}"#,
            // Malformed and missing StarPos for systems with no position yet.
            r#"{"timestamp":"2026-11-19T01:20:00Z","event":"FSDJump","StarSystem":"Broken","SystemAddress":18446744073709551610,"StarPos":["1",2,3]}"#,
            r#"{"timestamp":"2026-11-19T01:30:00Z","event":"FSDJump","StarSystem":"Missing","SystemAddress":9007199254740993}"#,
            // A later malformed observation of a KNOWN system must not overwrite it.
            r#"{"timestamp":"2026-11-19T01:40:00Z","event":"FSDJump","StarSystem":"Colonia","SystemAddress":3238296097059,"StarPos":[1,2]}"#,
            // Scan-only system: present in the catalog, position unknown.
            r#"{"timestamp":"2026-11-19T01:50:00Z","event":"Scan","StarSystem":"Scan Only","SystemAddress":77,"BodyID":1,"BodyName":"Scan Only 1","PlanetClass":"Icy body"}"#,
        ];
        std::fs::write(&journal, events.join("\n") + "\n").unwrap();
        let report = import_journals(&db).unwrap();
        assert_eq!(report.processed_events, events.len());
        assert_eq!(report.coordinate_updates, 2);
        assert_eq!(report.invalid_coordinates, 2);
        // Fresh catalog: the backfill ran once over zero imported files.
        let backfill = report.coordinate_backfill.as_ref().unwrap();
        assert_eq!((backfill.files_scanned, backfill.valid_positions), (0, 0));
        assert_eq!(
            get_setting(&db, "galactic_coordinate_version").unwrap().as_deref(),
            Some(GALACTIC_COORDINATE_VERSION)
        );

        let sol = position_of(&db, "10477373803").unwrap();
        assert_eq!(xyz(&sol), [0.0, 0.0, 0.0]);
        assert_eq!(sol.source_event, "Location");
        let colonia = position_of(&db, "3238296097059").unwrap();
        assert_eq!(xyz(&colonia), [-9530.5, -910.28125, 19808.125]);
        assert_eq!(colonia.source_event, "FSDJump");
        assert_eq!(colonia.observed_at, "2026-11-19T01:10:00Z");
        assert_eq!(colonia.journal_file, "Journal.2026-11-19T010000.01.log");
        assert!(!colonia.conflict_detected);
        assert_eq!(position_of(&db, "18446744073709551610"), None);
        assert_eq!(position_of(&db, "9007199254740993"), None);
        assert_eq!(position_of(&db, "77"), None);
        // The travel events still identify the systems and the current system.
        assert_eq!(get_system(&db, "18446744073709551610").unwrap().name, "Broken");
        // (The malformed Colonia jump was still the latest travel event.)
        assert_eq!(get_setting(&db, "current_address").unwrap().as_deref(), Some("3238296097059"));

        // IPC shape: camelCase, exact decimal address, explicit null when unknown.
        let known = serde_json::to_value(get_system(&db, "3238296097059").unwrap()).unwrap();
        assert_eq!(known["address"], "3238296097059");
        assert_eq!(known["galacticPosition"]["z"], 19808.125);
        assert_eq!(known["galacticPosition"]["sourceEvent"], "FSDJump");
        assert_eq!(known["galacticPosition"]["conflictDetected"], false);
        let unknown = serde_json::to_value(get_system(&db, "77").unwrap()).unwrap();
        assert!(unknown.get("galacticPosition").is_some_and(Value::is_null));
        let report_json = serde_json::to_value(&report).unwrap();
        assert_eq!(report_json["coordinateUpdates"], 2);

        // Unchanged journals: no events, no backfill, no coordinate writes.
        let again = import_journals(&db).unwrap();
        assert_eq!((again.processed_events, again.coordinate_updates), (0, 0));
        assert!(again.coordinate_backfill.is_none());
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn live_journal_append_updates_position_and_current_system() {
        use std::io::Write;
        let (root, journal_dir, db) = temp_journal_root("coords-live");
        initialize(&db).unwrap();
        put_setting(&db, "journal_directory", &journal_dir.to_string_lossy()).unwrap();
        let journal = journal_dir.join("Journal.2026-11-19T020000.01.log");
        std::fs::write(&journal, concat!(
            r#"{"timestamp":"2026-11-19T02:00:00Z","event":"Location","StarSystem":"Sol","SystemAddress":10477373803,"StarPos":[0,0,0]}"#, "\n"
        )).unwrap();
        import_journals(&db).unwrap();
        assert_eq!(position_of(&db, "81973396946"), None);
        // The game appends a jump while the app is running; first only a
        // partial line (never consumed), then its completion.
        let jump = r#"{"timestamp":"2026-11-19T02:05:00Z","event":"FSDJump","StarSystem":"Beagle Point","SystemAddress":81973396946,"StarPos":[-1111.56250,-134.21875,65269.75000]}"#;
        let (head, tail) = jump.split_at(60);
        std::fs::OpenOptions::new().append(true).open(&journal).unwrap().write_all(head.as_bytes()).unwrap();
        let partial = import_journals(&db).unwrap();
        assert_eq!((partial.processed_events, partial.coordinate_updates), (0, 0));
        assert_eq!(position_of(&db, "81973396946"), None);
        std::fs::OpenOptions::new()
            .append(true)
            .open(&journal)
            .unwrap()
            .write_all(format!("{tail}\n").as_bytes())
            .unwrap();
        let live = import_journals(&db).unwrap();
        assert_eq!((live.processed_events, live.coordinate_updates), (1, 1));
        assert!(live.coordinate_backfill.is_none());
        let beagle = position_of(&db, "81973396946").unwrap();
        assert_eq!(xyz(&beagle), [-1111.5625, -134.21875, 65269.75]);
        assert_eq!(get_setting(&db, "current_address").unwrap().as_deref(), Some("81973396946"));
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn populated_pre_coordinate_catalog_is_backfilled_once_without_touching_bodies() {
        use std::io::Write;
        let (root, journal_dir, db) = temp_journal_root("coords-migrate");
        let journal = journal_dir.join("Journal.2026-11-10T090000.01.log");
        let events = [
            r#"{"timestamp":"2026-11-10T09:00:00Z","event":"Location","StarSystem":"Sol","SystemAddress":10477373803,"StarPos":[0,0,0]}"#,
            r#"{"timestamp":"2026-11-10T09:05:00Z","event":"FSDJump","StarSystem":"HIP 58832","SystemAddress":10461677819,"StarPos":[-111.68750,5319.21875,-1115.37500]}"#,
            r#"{"timestamp":"2026-11-10T09:06:00Z","event":"Scan","SystemAddress":10461677819,"BodyID":0,"BodyName":"HIP 58832","StarType":"K","Radius":500000000}"#,
            r#"{"timestamp":"2026-11-10T09:10:00Z","event":"FSDJump","StarSystem":"No Pos","SystemAddress":555}"#,
            r#"{"timestamp":"2026-11-10T09:11:00Z","event":"FSDJump","StarSystem":"Bad Pos","SystemAddress":556,"StarPos":[1,2,"x"]}"#,
        ];
        let content = events.join("\n") + "\n";
        std::fs::write(&journal, &content).unwrap();
        // Build the catalog exactly as a pre-Phase-A build left it: the old
        // schema (no system_coordinates table), all migrations current, and
        // the cursor already at EOF.
        {
            let conn = Connection::open(&db).unwrap();
            conn.execute_batch(
                "CREATE TABLE systems (address TEXT PRIMARY KEY, name TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT '');
                 CREATE TABLE bodies (system_address TEXT NOT NULL, body_id INTEGER NOT NULL, name TEXT NOT NULL,
                   kind TEXT NOT NULL, scan_json TEXT NOT NULL, PRIMARY KEY(system_address, body_id));
                 CREATE TABLE cursors (file_path TEXT PRIMARY KEY, byte_offset INTEGER NOT NULL);
                 CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                 INSERT INTO settings VALUES('body_observation_version','1'),('mean_anomaly_epoch_version','1'),
                   ('current_address','556'),('current_name','Bad Pos');
                 INSERT INTO systems VALUES('10477373803','Sol','2026-11-10T09:00:00Z'),
                   ('10461677819','HIP 58832 (owner renamed?)','2026-11-10T09:06:00Z'),
                   ('555','No Pos','2026-11-10T09:10:00Z'),('556','Bad Pos','2026-11-10T09:11:00Z');"
            ).unwrap();
            conn.execute(
                "INSERT INTO bodies VALUES('10461677819',0,'HIP 58832','Star',?1)",
                [r#"{"StarType":"K","Radius":500000000,"SystemAddress":"10461677819"}"#],
            )
            .unwrap();
            conn.execute("INSERT INTO cursors VALUES(?1,?2)", params![journal.to_string_lossy(), content.len() as i64])
                .unwrap();
            conn.execute("INSERT INTO settings VALUES('journal_directory',?1)", [journal_dir.to_string_lossy()])
                .unwrap();
        }
        let body_before: String =
            Connection::open(&db).unwrap().query_row("SELECT scan_json FROM bodies", [], |row| row.get(0)).unwrap();
        initialize(&db).unwrap();
        // New journal data written after the old build's last import.
        std::fs::OpenOptions::new().append(true).open(&journal).unwrap().write_all(concat!(
            r#"{"timestamp":"2026-11-10T09:20:00Z","event":"FSDJump","StarSystem":"Explorer's Anchorage","SystemAddress":259804475954059,"StarPos":[28.68750,-19.78125,25899.68750]}"#, "\n"
        ).as_bytes()).unwrap();

        let first = import_journals(&db).unwrap();
        let backfill = first.coordinate_backfill.clone().unwrap();
        assert_eq!(backfill.files_scanned, 1);
        assert_eq!(backfill.bytes_scanned, content.len() as u64);
        assert_eq!((backfill.travel_events, backfill.valid_positions), (4, 2));
        assert_eq!((backfill.invalid_positions, backfill.missing_positions), (1, 1));
        // Only the appended event was imported incrementally (no full replay).
        assert_eq!((first.processed_events, first.coordinate_updates), (1, 1));
        assert_eq!(xyz(&position_of(&db, "10461677819").unwrap()), [-111.6875, 5319.21875, -1115.375]);
        assert_eq!(position_of(&db, "10461677819").unwrap().journal_file, "Journal.2026-11-10T090000.01.log");
        assert_eq!(xyz(&position_of(&db, "259804475954059").unwrap()), [28.6875, -19.78125, 25899.6875]);
        assert_eq!(position_of(&db, "555"), None);
        assert_eq!(position_of(&db, "556"), None);
        // The backfill touched nothing but coordinates.
        let conn = open(&db).unwrap();
        let body_after: String = conn.query_row("SELECT scan_json FROM bodies", [], |row| row.get(0)).unwrap();
        assert_eq!(body_before, body_after);
        let renamed: String =
            conn.query_row("SELECT name FROM systems WHERE address='10461677819'", [], |row| row.get(0)).unwrap();
        assert_eq!(renamed, "HIP 58832 (owner renamed?)");
        assert_eq!(get_setting(&db, "current_address").unwrap().as_deref(), Some("259804475954059"));
        drop(conn);
        // Versioned: the backfill never repeats.
        let second = import_journals(&db).unwrap();
        assert!(second.coordinate_backfill.is_none());
        assert_eq!(second.processed_events, 0);
        // An older build may re-open the catalog; re-initializing is harmless.
        initialize(&db).unwrap();
        assert!(import_journals(&db).unwrap().coordinate_backfill.is_none());
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn newest_observation_wins_and_conflicts_are_flagged_idempotently() {
        let db = temp_db("coords-precedence");
        initialize(&db).unwrap();
        let mut conn = open(&db).unwrap();
        let write = |conn: &mut Connection, pos: [f64; 3], time: &str, file: &str| {
            let tx = conn.transaction().unwrap();
            record_coordinates(&tx, "42", pos, "FSDJump", time, file).unwrap();
            tx.commit().unwrap();
        };
        write(&mut conn, [1.0, 2.0, 3.0], "2026-11-02T00:00:00Z", "b.log");
        // Same value replayed or seen again earlier: no change, no conflict.
        write(&mut conn, [1.0, 2.0, 3.0], "2026-11-02T00:00:00Z", "b.log");
        write(&mut conn, [1.0, 2.0, 3.0], "2026-11-01T00:00:00Z", "a.log");
        let stored = galactic_position(&conn, "42").unwrap().unwrap();
        assert_eq!((stored.observed_at.as_str(), stored.journal_file.as_str()), ("2026-11-02T00:00:00Z", "b.log"));
        assert!(!stored.conflict_detected);
        // An OLDER, different observation never replaces the newer one.
        write(&mut conn, [9.0, 9.0, 9.0], "2026-10-01T00:00:00Z", "old.log");
        let stored = galactic_position(&conn, "42").unwrap().unwrap();
        assert_eq!(xyz(&stored), [1.0, 2.0, 3.0]);
        assert!(stored.conflict_detected);
        // A newer, different observation wins; the flag stays set on replay.
        write(&mut conn, [4.0, 5.0, 6.0], "2026-11-03T00:00:00Z", "c.log");
        write(&mut conn, [1.0, 2.0, 3.0], "2026-11-02T00:00:00Z", "b.log");
        let stored = galactic_position(&conn, "42").unwrap().unwrap();
        assert_eq!(xyz(&stored), [4.0, 5.0, 6.0]);
        assert_eq!(stored.journal_file, "c.log");
        assert!(stored.conflict_detected);
        drop(conn);
        let _ = std::fs::remove_file(db);
    }

    /// Owner-catalog coordinate benchmark (not run by default). Copies the
    /// private SQLite catalog named by ORBITOGRAPHER_BENCH_DB to a temp file;
    /// journals are read (never written) from ORRERY_JOURNAL_DIR or the copy's
    /// stored journal directory.
    #[test]
    #[ignore]
    fn benchmark_coordinate_backfill_on_catalog_copy() {
        let Ok(source) = std::env::var("ORBITOGRAPHER_BENCH_DB") else { return };
        let db = temp_db("coords-bench");
        std::fs::copy(&source, &db).unwrap();
        let size = |path: &Path| std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
        let checkpoint = |path: &Path| {
            open(path).unwrap().execute_batch("PRAGMA wal_checkpoint(TRUNCATE);").unwrap();
        };
        println!("catalog bytes before: {}", size(&db));
        let started = std::time::Instant::now();
        initialize(&db).unwrap();
        println!("initialize: {:?}", started.elapsed());
        let started = std::time::Instant::now();
        let first = import_journals_for_benchmark(&db).unwrap();
        println!("first import (backfill + incremental): {:?}", started.elapsed());
        println!("backfill: {:?}", first.coordinate_backfill);
        println!(
            "incremental: events {} coordinate updates {} invalid {}",
            first.processed_events, first.coordinate_updates, first.invalid_coordinates
        );
        for run in 0..3 {
            let started = std::time::Instant::now();
            let next = import_journals_for_benchmark(&db).unwrap();
            println!(
                "steady import {run}: {:?} events {} backfill {}",
                started.elapsed(),
                next.processed_events,
                next.coordinate_backfill.is_some()
            );
        }
        checkpoint(&db);
        println!("catalog bytes after: {}", size(&db));
        let conn = open(&db).unwrap();
        let (systems, located, conflicts): (i64, i64, i64) = conn
            .query_row(
                "SELECT (SELECT COUNT(*) FROM systems),(SELECT COUNT(*) FROM system_coordinates),
                    (SELECT COUNT(*) FROM system_coordinates WHERE conflict_detected<>0)",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        println!("systems {systems} with coordinates {located} conflicts {conflicts}");
        let address: Option<String> = get_setting(&db, "current_address").unwrap();
        if let Some(address) = address {
            let started = std::time::Instant::now();
            let snapshot = get_system(&db, &address).unwrap();
            println!("get_system(current) {:?} position {:?}", started.elapsed(), snapshot.galactic_position);
        }
        // Fresh import of the same journals into an EMPTY catalog must yield
        // exactly the coordinates the backfill recovered (row for row).
        if std::env::var("ORBITOGRAPHER_BENCH_FRESH").is_ok() {
            let fresh = temp_db("coords-bench-fresh");
            initialize(&fresh).unwrap();
            let journals = benchmark_journal_directory(&db).unwrap();
            put_setting(&fresh, "journal_directory", &journals.to_string_lossy()).unwrap();
            let started = std::time::Instant::now();
            let report = import_journals_for_benchmark(&fresh).unwrap();
            println!(
                "fresh full import: {:?} events {} coordinate updates {} invalid {}",
                started.elapsed(),
                report.processed_events,
                report.coordinate_updates,
                report.invalid_coordinates
            );
            conn.execute("ATTACH DATABASE ?1 AS fresh", [fresh.to_string_lossy()]).unwrap();
            let columns = "system_address,x,y,z,source_event,observed_at,journal_file,conflict_detected";
            let (fresh_rows, differing): (i64, i64) = conn
                .query_row(
                    &format!(
                        "SELECT (SELECT COUNT(*) FROM fresh.system_coordinates),
                        (SELECT COUNT(*) FROM (SELECT {columns} FROM main.system_coordinates
                                               EXCEPT SELECT {columns} FROM fresh.system_coordinates))
                      + (SELECT COUNT(*) FROM (SELECT {columns} FROM fresh.system_coordinates
                                               EXCEPT SELECT {columns} FROM main.system_coordinates))"
                    ),
                    [],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .unwrap();
            println!("fresh rows {fresh_rows}; rows differing from backfill {differing}");
            conn.execute("DETACH DATABASE fresh", []).unwrap();
            assert_eq!(differing, 0);
            let _ = std::fs::remove_file(&fresh);
        }
        drop(conn);
        let _ = std::fs::remove_file(&db);
        let _ = std::fs::remove_file(db.with_extension("db-wal"));
        let _ = std::fs::remove_file(db.with_extension("db-shm"));
    }

    // ---- Issue #83: journal-import tests are hermetic ----

    /// Marker the parent regression test sets so the child run can prove it
    /// really executed under a conflicting `ORRERY_JOURNAL_DIR`.
    const EXPECT_OVERRIDE: &str = "ORBITOGRAPHER_TEST_EXPECT_JOURNAL_OVERRIDE";

    /// Every synthetic test that imports journals through `import_journals`.
    const SYNTHETIC_IMPORT_TESTS: [&str; 8] = [
        "catalog::tests::fresh_import_records_positions_provenance_and_keeps_unknowns_unknown",
        "catalog::tests::imported_journal_scans_are_searchable_immediately",
        "catalog::tests::imports_complete_lines_then_resumes_partial_journal_without_duplicates",
        "catalog::tests::live_journal_append_updates_position_and_current_system",
        "catalog::tests::migration_recovers_historical_signals_and_organic_events_without_scan_loss",
        "catalog::tests::populated_pre_coordinate_catalog_is_backfilled_once_without_touching_bodies",
        "catalog::tests::journal_resolver_uses_only_the_stored_fixture_directory",
        "catalog::tests::journal_resolver_refuses_to_fall_back_to_real_journals",
    ];

    #[test]
    fn journal_resolver_uses_only_the_stored_fixture_directory() {
        let root = temp_db("resolver-fixture").with_extension("dir");
        std::fs::create_dir_all(&root).unwrap();
        let db = root.join("state.sqlite");
        initialize(&db).unwrap();
        let fixture = root.join("fixture-journals");
        put_setting(&db, "journal_directory", &fixture.to_string_lossy()).unwrap();
        // Holds with or without an inherited ORRERY_JOURNAL_DIR (see the
        // subprocess test below); the environment is never mutated here.
        assert_eq!(journal_directory(&db).unwrap(), fixture);
        if std::env::var_os(EXPECT_OVERRIDE).is_some() {
            let inherited = std::env::var("ORRERY_JOURNAL_DIR").unwrap_or_default();
            assert!(!inherited.trim().is_empty(), "the child run must inherit a nonempty override");
            assert_ne!(PathBuf::from(inherited), fixture);
        }
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn journal_resolver_refuses_to_fall_back_to_real_journals() {
        let root = temp_db("resolver-missing").with_extension("dir");
        std::fs::create_dir_all(&root).unwrap();
        let db = root.join("state.sqlite");
        initialize(&db).unwrap();
        assert!(journal_directory(&db).is_err(), "no stored fixture must be an error, not the Elite default");
        assert!(import_journals(&db).is_err());
        let _ = std::fs::remove_dir_all(root);
    }

    /// Re-runs every synthetic journal-import test in a CHILD process whose
    /// environment holds a nonempty ORRERY_JOURNAL_DIR pointing at a decoy
    /// folder with a valid-looking journal. The tests must still pass (they
    /// assert exact event counts, so reading the decoy would fail them) and the
    /// decoy must stay byte-for-byte untouched. A subprocess keeps the
    /// override out of this process, where tests run in parallel.
    #[test]
    fn synthetic_import_tests_ignore_a_conflicting_journal_override() {
        let unique = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let decoy =
            std::env::temp_dir().join(format!("orbitographer-decoy-journals-{}-{}", std::process::id(), unique));
        std::fs::create_dir_all(&decoy).unwrap();
        let journal = decoy.join("Journal.2026-11-01T000000.01.log");
        let lines = [
            r#"{"timestamp":"2026-11-01T00:00:00Z","event":"Location","StarSystem":"Decoy Real Journal","SystemAddress":4611686018427387905,"StarPos":[1.0,2.0,3.0]}"#,
            r#"{"timestamp":"2026-11-01T00:01:00Z","event":"Scan","SystemAddress":4611686018427387905,"BodyID":1,"BodyName":"Decoy Real Journal 1","PlanetClass":"Rocky body"}"#,
        ];
        std::fs::write(&journal, lines.join("\n") + "\n").unwrap();
        let before = std::fs::read(&journal).unwrap();

        let mut command = std::process::Command::new(std::env::current_exe().unwrap());
        command.arg("--exact").arg("--test-threads=4").arg("--nocapture");
        for name in SYNTHETIC_IMPORT_TESTS {
            command.arg(name);
        }
        command.env("ORRERY_JOURNAL_DIR", &decoy).env(EXPECT_OVERRIDE, "1");
        let output = command.output().unwrap();
        let stdout = String::from_utf8_lossy(&output.stdout);
        let stderr = String::from_utf8_lossy(&output.stderr);
        assert!(output.status.success(), "child run failed:\n{stdout}\n{stderr}");
        assert!(
            stdout.contains(&format!("{} passed", SYNTHETIC_IMPORT_TESTS.len())),
            "every synthetic test must have run in the child:\n{stdout}"
        );
        assert_eq!(std::fs::read(&journal).unwrap(), before, "decoy journal must not be modified");
        assert_eq!(std::fs::read_dir(&decoy).unwrap().count(), 1, "no files may be created beside the decoy journal");
        let _ = std::fs::remove_dir_all(decoy);
    }
}
