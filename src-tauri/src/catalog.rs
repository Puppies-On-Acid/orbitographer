//! Local, offline-first journal importer and SQLite catalog.
//! All 64-bit SystemAddress IDs are kept as decimal TEXT across the JS boundary.
use crate::discovery_criteria::Overrides;
use rusqlite::{params, params_from_iter, Connection, OpenFlags, OptionalExtension, Transaction, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
#[cfg(test)]
mod contention_tests;
#[path = "catalog/journal_input.rs"]
mod journal;
use journal::{bounded_line, Checkpoint, FileStamp};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fs::{self, File};
use std::io::{self, BufReader, Read, Seek, SeekFrom};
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
    #[serde(skip_serializing_if = "Vec::is_empty")]
    evidence: Vec<crate::discovery::DiscoveryEvidence>,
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
    pub same_body: bool,
    pub discovery_thresholds: Overrides,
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
    pub(crate) id: i64,
    pub(crate) name: String,
    pub(crate) kind: String,
    pub(crate) scan: Value,
    /// Which fields community data filled or disputed. Present
    /// only while community data is enabled and it changed this body.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) community: Option<crate::external_data::snapshot::BodyCommunity>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemSnapshot {
    address: String,
    name: String,
    pub(crate) bodies: Vec<BodyRecord>,
    discovery_matches: Vec<BodyMatch>,
    /// Journal-recorded Elite galactic position, or `null` when no valid
    /// `StarPos` has been observed for this system (unknown, never guessed).
    galactic_position: Option<GalacticPosition>,
    /// Earliest valid UTC body Scan in the owner's available local journals.
    first_scan_at: Option<String>,
    /// Most recent valid Location/FSDJump event, not the last Scan.
    last_visited_at: Option<String>,
    /// Local, editable user observations of giants in this
    /// system (never journal facts).
    gas_observations: Vec<crate::discovery::green_gas_giant::GasObservation>,
    /// EDGGG catalogue entries matched by name to bodies of this
    /// system (`confirmed` or `conflict`), resolved against local journals.
    gas_catalogue: Vec<crate::discovery::ggg_catalogue::GasCatalogueMatch>,
    /// Stars and planets in the system per the newest journal
    /// `FSSDiscoveryScan`/`FSSAllBodiesFound`; absent when never recorded.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) recorded_body_count: Option<u32>,
    /// Community-data status for this system; present only while
    /// community data is enabled. Never part of journal records.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) community: Option<crate::external_data::snapshot::SystemCommunity>,
    /// Bodies known only from community data, in journal Scan
    /// shape with `community.communityOnly`. Kept apart from `bodies` so every
    /// journal consumer (records, highlights, counts) never sees them; only
    /// the drawn hierarchy opts in. Empty (omitted) while community data is off.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(crate) community_bodies: Vec<BodyRecord>,
}

impl SystemSnapshot {
    pub(crate) fn address(&self) -> &str {
        &self.address
    }

    /// A system the journals never recorded, opened from stored
    /// community data. No journal bodies, history, discoveries or
    /// observations; the caller adds `community_bodies` and `community`.
    pub(crate) fn community_only(address: String, name: String, galactic_position: Option<GalacticPosition>) -> Self {
        Self {
            address,
            name,
            bodies: Vec::new(),
            discovery_matches: Vec::new(),
            galactic_position,
            first_scan_at: None,
            last_visited_at: None,
            gas_observations: Vec::new(),
            gas_catalogue: Vec::new(),
            recorded_body_count: None,
            community: None,
            community_bodies: Vec::new(),
        }
    }
}

#[cfg(test)]
impl SystemSnapshot {
    pub(crate) fn for_tests(address: String, name: String, bodies: Vec<BodyRecord>, count: Option<u32>) -> Self {
        Self {
            address,
            name,
            bodies,
            discovery_matches: Vec::new(),
            galactic_position: None,
            first_scan_at: None,
            last_visited_at: None,
            gas_observations: Vec::new(),
            gas_catalogue: Vec::new(),
            recorded_body_count: count,
            community: None,
            community_bodies: Vec::new(),
        }
    }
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
    /// Skipped records and deferred/restarted sources, without private content.
    skipped_journal_records: usize,
    pub(crate) deferred_journal_files: usize,
    restarted_journal_files: usize,
    discovery_index_rebuilt: bool,
    /// Versioned catalog work can change records with no new journal events.
    catalog_migration_changed: bool,
    /// Present only when this import ran the one-time historical backfill.
    #[serde(skip_serializing_if = "Option::is_none")]
    coordinate_backfill: Option<CoordinateBackfillReport>,
    /// The last eligible planet/moon `Scan`, or FIRST completed
    /// surface mapping (`SAAScanComplete`), this import read from appended
    /// journal lines, in ingestion order. Never set by a re-read
    /// (restarted) file, a versioned full replay or a rolled-back file. The
    /// body is committed when the report is returned. The frontend decides
    /// whether it is live player activity (it ignores its startup catch-up).
    #[serde(skip_serializing_if = "Option::is_none")]
    latest_planet_scan: Option<LiveBodyScan>,
    /// Newest committed live Scan introducing a physical star or world.
    #[serde(skip_serializing_if = "Option::is_none")]
    latest_discovery_scan: Option<LiveBodyScan>,
}

/// Exact identity of a scanned body: the 64-bit address as decimal text.
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LiveBodyScan {
    system_address: String,
    body_id: i64,
    /// The event's journal `timestamp` text as recorded (UTC; empty if absent).
    timestamp: String,
    /// `Scan` or `SAAScanComplete` (a completed surface mapping).
    event: String,
}

/// A `Scan` of a planet or moon (a non-empty `PlanetClass`, no
/// `StarType`) that names its own exact `SystemAddress` and `BodyID`. Stars,
/// belt clusters and barycentres are not eligible, and a Scan whose system
/// comes only from surrounding journal context is not treated as identified
/// player activity. The caller also requires that it changed the stored body.
fn eligible_planet_scan(event: &Value, resolved_address: &str, body_id: i64) -> Option<LiveBodyScan> {
    let explicit = decimal_address(event)?;
    let planet_class = event.get("PlanetClass").and_then(Value::as_str).is_some_and(|class| !class.trim().is_empty());
    (explicit == resolved_address && planet_class && event.get("StarType").is_none() && body_id >= 0).then(|| {
        LiveBodyScan {
            system_address: explicit,
            body_id,
            timestamp: event_text(event, "timestamp").unwrap_or("").to_owned(),
            event: "Scan".into(),
        }
    })
}

/// A completed surface mapping (`SAAScanComplete`) that names its
/// own exact `SystemAddress` and `BodyID`. The caller also requires that it
/// changed the stored body and that the body is a stored planet or moon.
fn eligible_mapping(event: &Value, resolved_address: &str, body_id: i64) -> Option<LiveBodyScan> {
    let explicit = decimal_address(event)?;
    (explicit == resolved_address && body_id >= 0).then(|| LiveBodyScan {
        system_address: explicit,
        body_id,
        timestamp: event_text(event, "timestamp").unwrap_or("").to_owned(),
        event: "SAAScanComplete".into(),
    })
}

/// A snapshot of the current startup operation, not overall upgrade progress.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartupProgress {
    pub phase: &'static str,
    pub upgrading: bool,
    pub completed: Option<u64>,
    pub total: Option<u64>,
}
impl StartupProgress {
    pub fn stage(phase: &'static str, upgrading: bool) -> Self {
        Self { phase, upgrading, completed: None, total: None }
    }
    pub fn systems(completed: u64, total: u64) -> Self {
        Self {
            phase: "Updating system discoveries and measurements",
            upgrading: true,
            completed: Some(completed),
            total: Some(total),
        }
    }
}

#[cfg(test)]
pub fn initialize(path: &Path) -> rusqlite::Result<()> {
    initialize_connection(Connection::open(path)?, &mut |_| {})
}

/// Initialize a reserved file or upgrade a recognized catalog before its
/// connection is exposed to commands. Opening without CREATE fails closed.
pub fn initialize_existing(path: &Path) -> rusqlite::Result<()> {
    initialize_existing_with_progress(path, &mut |_| {})
}

pub fn initialize_existing_with_progress(path: &Path, report: &mut dyn FnMut(StartupProgress)) -> rusqlite::Result<()> {
    report(StartupProgress::stage("Preparing database structure and indexes", false));
    initialize_connection(open(path)?, report)
}

fn initialize_connection(mut conn: Connection, report: &mut dyn FnMut(StartupProgress)) -> rusqlite::Result<()> {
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
         CREATE TABLE IF NOT EXISTS body_scan_order (
           system_address TEXT NOT NULL,
           body_id INTEGER NOT NULL,
           ordering_json TEXT NOT NULL,
           PRIMARY KEY(system_address, body_id)
         ) WITHOUT ROWID;
         CREATE TABLE IF NOT EXISTS system_name_order (
           system_address TEXT PRIMARY KEY,
           observed_at TEXT
         ) WITHOUT ROWID;
         CREATE TABLE IF NOT EXISTS cursors (
           file_path TEXT PRIMARY KEY,
           byte_offset INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS journal_checkpoints (
           file_path TEXT PRIMARY KEY,
           byte_offset INTEGER NOT NULL,
           stamp TEXT NOT NULL,
           prefix_hash BLOB NOT NULL,
           system_address TEXT,
           system_name TEXT,
           discarding INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS journal_replays (
           migration TEXT NOT NULL,
           file_path TEXT NOT NULL,
           PRIMARY KEY(migration, file_path)
         ) WITHOUT ROWID;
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
         ) WITHOUT ROWID;
         CREATE TABLE IF NOT EXISTS system_body_counts (
           system_address TEXT PRIMARY KEY,
           body_count INTEGER NOT NULL,
           all_found INTEGER NOT NULL DEFAULT 0,
           observed_at TEXT NOT NULL
         ) WITHOUT ROWID;",
    )?;
    crate::records::initialize_tables(&conn)?;
    ensure_body_facets(&mut conn, report)
}

/// Version of the derived body-facet definitions in `facet_select`. Bump it
/// whenever a facet expression changes: `ensure_body_facets` then recreates
/// the triggers and re-derives every facet from the CACHED Scan JSON. It never
/// replays journals and never modifies `bodies`.
const BODY_FACET_VERSION: &str = "3";
const FACET_TRIGGERS: [&str; 3] =
    ["bodies_facets_after_insert", "bodies_facets_after_update", "bodies_facets_after_delete"];

/// Searchable journal facts ("facets") derived from one cached body row.
///
/// `source` must yield `system_address, body_id, kind, scan_json`. Facets are
/// exact recorded values and explicit discovery thresholds; nothing is inferred from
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
    let src = facet_source(source);
    let direct = direct_evidence()
        .into_iter()
        .map(|(facet, expression)| {
            let predicate = crate::discovery_criteria::default_direct_predicate(facet, &expression);
            format!("CASE WHEN {predicate} THEN '{facet}' END")
        })
        .collect::<Vec<_>>()
        .join(",\n");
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
           FROM {src} WHERE kind='Planet' AND json_type(j,'$.Landable')='true'
         UNION ALL
         SELECT system_address, body_id, discovery.value
           FROM {src} CROSS JOIN json_each(json_array(
             {direct},
             CASE WHEN kind='Planet' AND json_type(j,'$.Landable')='true' AND EXISTS (SELECT 1 FROM (SELECT CASE WHEN band.type='object' THEN band.value ELSE '{{}}' END AS b FROM json_each(CASE WHEN json_type(j,'$.Rings')='array' THEN json_extract(j,'$.Rings') ELSE '[]' END) AS band) WHERE json_type(b,'$.Name')='text' AND (lower(trim(replace(replace(replace(json_extract(b,'$.Name'),char(9),' '),char(10),' '),char(13),' ')))='ring' OR lower(trim(replace(replace(replace(json_extract(b,'$.Name'),char(9),' '),char(10),' '),char(13),' '))) LIKE '% ring')) THEN 'discovery:ringed_landable' END,
             CASE WHEN kind='Star' AND EXISTS (SELECT 1 FROM (SELECT CASE WHEN band.type='object' THEN band.value ELSE '{{}}' END AS b FROM json_each(CASE WHEN json_type(j,'$.Rings')='array' THEN json_extract(j,'$.Rings') ELSE '[]' END) AS band) WHERE json_type(b,'$.Name')='text' AND (lower(trim(replace(replace(replace(json_extract(b,'$.Name'),char(9),' '),char(10),' '),char(13),' ')))='ring' OR lower(trim(replace(replace(replace(json_extract(b,'$.Name'),char(9),' '),char(10),' '),char(13),' '))) LIKE '% ring')) THEN 'discovery:ringed_star' END,
             CASE WHEN (json_type(j,'$.OrbitalInclination') IN ('integer','real') AND abs(CAST(json_extract(j,'$.OrbitalInclination') AS REAL)) > 90 AND abs(CAST(json_extract(j,'$.OrbitalInclination') AS REAL)) <= 180) THEN 'discovery:retrograde' END,
             CASE WHEN kind='Planet' AND {compact_class} IN ('earthlikebody','earthlikeworld') AND EXISTS (SELECT 1 FROM (SELECT CASE WHEN band.type='object' THEN band.value ELSE '{{}}' END AS b FROM json_each(CASE WHEN json_type(j,'$.Rings')='array' THEN json_extract(j,'$.Rings') ELSE '[]' END) AS band) WHERE json_type(b,'$.Name')='text' AND (lower(trim(replace(replace(replace(json_extract(b,'$.Name'),char(9),' '),char(10),' '),char(13),' ')))='ring' OR lower(trim(replace(replace(replace(json_extract(b,'$.Name'),char(9),' '),char(10),' '),char(13),' '))) LIKE '% ring')) THEN 'discovery:ringed_earth' END,
             CASE WHEN kind='Planet' AND {compact_class}='waterworld' AND EXISTS (SELECT 1 FROM (SELECT CASE WHEN band.type='object' THEN band.value ELSE '{{}}' END AS b FROM json_each(CASE WHEN json_type(j,'$.Rings')='array' THEN json_extract(j,'$.Rings') ELSE '[]' END) AS band) WHERE json_type(b,'$.Name')='text' AND (lower(trim(replace(replace(replace(json_extract(b,'$.Name'),char(9),' '),char(10),' '),char(13),' ')))='ring' OR lower(trim(replace(replace(replace(json_extract(b,'$.Name'),char(9),' '),char(10),' '),char(13),' '))) LIKE '% ring')) THEN 'discovery:ringed_water' END
           )) AS discovery
           WHERE kind IN ('Star','Planet') AND json_extract(j,'$.event')='Scan'
             AND discovery.type='text'"
    )
}

fn facet_source(source: &str) -> String {
    format!(
        "(SELECT system_address,body_id,kind,CASE WHEN json_valid(scan_json) THEN jsonb(scan_json) END AS j FROM {source})"
    )
}

/// Direct eligibility shared by default facets and the configurable numeric index.
fn direct_evidence() -> Vec<(&'static str, String)> {
    let numeric = |key: &str| {
        format!(
            "CASE WHEN json_type(j,'$.{key}') IN ('integer','real') THEN CAST(json_extract(j,'$.{key}') AS REAL) END"
        )
    };
    let when = |measure: &str, eligible: &str| format!("CASE WHEN {eligible} THEN {measure} END");
    let radius = numeric("Radius");
    let temperature = numeric("SurfaceTemperature");
    let eccentricity = numeric("Eccentricity");
    let gravity = numeric("SurfaceGravity");
    let rotation = format!("abs({})", numeric("RotationPeriod"));
    let orbit = numeric("OrbitalPeriod");
    let tilt = format!("abs({})", numeric("AxialTilt"));
    let landable = "kind='Planet' AND json_type(j,'$.Landable')='true'";
    let ring_ratio = |aggregate| {
        format!(
        "CASE WHEN ({radius}) > 0 AND ({radius}) <= 1e100 THEN (
           SELECT {aggregate}((json_extract(b,'$.OuterRad')-json_extract(b,'$.InnerRad'))/({radius}))
           FROM (SELECT CASE WHEN band.type='object' THEN band.value ELSE '{{}}' END AS b
                 FROM json_each(CASE WHEN json_type(j,'$.Rings')='array' THEN json_extract(j,'$.Rings') ELSE '[]' END) AS band)
           WHERE json_type(b,'$.Name')='text'
             AND (lower(trim(replace(replace(replace(json_extract(b,'$.Name'),char(9),' '),char(10),' '),char(13),' '))) = 'ring'
               OR lower(trim(replace(replace(replace(json_extract(b,'$.Name'),char(9),' '),char(10),' '),char(13),' '))) LIKE '% ring')
             AND json_type(b,'$.InnerRad') IN ('integer','real') AND json_type(b,'$.OuterRad') IN ('integer','real')
             AND json_extract(b,'$.InnerRad') > 0 AND json_extract(b,'$.OuterRad') > json_extract(b,'$.InnerRad')
             AND json_extract(b,'$.OuterRad') <= 1e100
         ) END"
    )
    };
    vec![
        ("discovery:wide_ring", ring_ratio("MAX")),
        ("discovery:cold", when(&temperature, &format!("kind='Planet' AND ({temperature}) > 0"))),
        ("discovery:eccentric", when(&eccentricity, &format!("({eccentricity}) >= 0 AND ({eccentricity}) < 1"))),
        ("discovery:large_landable", when(&radius, &format!("{landable} AND ({radius}) > 0 AND ({radius}) <= 1e100"))),
        (
            "discovery:high_g_landable",
            when(&gravity, &format!("{landable} AND ({gravity}) > 0 AND ({gravity}) <= 1e100")),
        ),
        (
            "discovery:eccentric_landable",
            when(&eccentricity, &format!("{landable} AND ({eccentricity}) >= 0 AND ({eccentricity}) < 1")),
        ),
        (
            "discovery:rapid_rotation",
            when(
                &rotation,
                &format!("json_type(j,'$.TidalLock')='false' AND ({rotation}) > 0 AND ({rotation}) <= 1e100"),
            ),
        ),
        ("discovery:tiny", when(&radius, &format!("kind='Planet' AND ({radius}) > 0 AND ({radius}) <= 1e100"))),
        ("discovery:taylor_ring", ring_ratio("MIN")),
        ("discovery:fast_orbit", when(&orbit, &format!("({orbit}) > 0 AND ({orbit}) <= 1e100"))),
        ("discovery:extreme_tilt", when(&tilt, &format!("({tilt}) <= {}", std::f64::consts::PI))),
    ]
}

pub(crate) fn insert_direct_discovery_measurements(conn: &Connection, first: &str, last: &str) -> rusqlite::Result<()> {
    static INSERT: std::sync::LazyLock<String> = std::sync::LazyLock::new(|| {
        let src = facet_source("(SELECT * FROM bodies WHERE system_address BETWEEN ?1 AND ?2)");
        let measures = direct_evidence()
            .into_iter()
            .map(|(facet, expression)| {
                format!("SELECT system_address,body_id,'{facet}' AS facet,{expression} AS value1 FROM scans")
            })
            .collect::<Vec<_>>()
            .join(" UNION ALL ");
        format!(
            "WITH scans AS MATERIALIZED (
                 SELECT * FROM {src} WHERE kind IN ('Star','Planet') AND json_extract(j,'$.event')='Scan'
             )
             INSERT INTO discovery_measurements(system_address,body_id,facet,value1)
                 SELECT system_address,body_id,facet,value1 FROM ({measures})
                 WHERE value1 IS NOT NULL AND value1 <= 1e300"
        )
    });
    conn.prepare_cached(&INSERT)?.execute([first, last])?;
    Ok(())
}

/// Create/refresh the trigger-maintained facet index. Triggers (rather than
/// Rust-side bookkeeping) keep facets exact for every writer of `bodies`,
/// including live journal imports and older application builds.
fn ensure_body_facets(conn: &mut Connection, report: &mut dyn FnMut(StartupProgress)) -> rusqlite::Result<()> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let version: Option<String> =
        tx.query_row("SELECT value FROM settings WHERE key='body_facet_version'", [], |row| row.get(0)).optional()?;
    let triggers: i64 = tx.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type='trigger' AND name IN (?1,?2,?3)",
        params![FACET_TRIGGERS[0], FACET_TRIGGERS[1], FACET_TRIGGERS[2]],
        |row| row.get(0),
    )?;
    if version.as_deref() == Some(BODY_FACET_VERSION) && triggers == FACET_TRIGGERS.len() as i64 {
        crate::discovery::ensure(&tx, false, report)?;
        report(StartupProgress::stage("Finalizing catalog preparation", false));
        return tx.commit();
    }
    report(StartupProgress::stage("Updating discovery classifications", true));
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
         END;",
        insert = FACET_TRIGGERS[0],
        update = FACET_TRIGGERS[1],
        delete = FACET_TRIGGERS[2],
    ))?;
    // Package E preserves v2 defaults. Replace the triggers without
    // rebuilding their contents unless the previous index needs repair.
    let rebuild = version.as_deref() != Some("2") || triggers != FACET_TRIGGERS.len() as i64;
    if rebuild {
        report(StartupProgress::stage("Rebuilding body classifications", true));
        tx.execute_batch(&format!(
            "DELETE FROM body_facets;
             INSERT OR IGNORE INTO body_facets(system_address,body_id,facet) {};",
            facet_select("bodies")
        ))?;
    }
    upsert_setting(&tx, "body_facet_version", BODY_FACET_VERSION)?;
    crate::discovery::ensure(&tx, rebuild, report)?;
    report(StartupProgress::stage("Finalizing catalog preparation", true));
    tx.commit()
}
/// How long a catalog connection waits for another writer before SQLite
/// reports the database as busy.
const CATALOG_BUSY_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(10);
fn open(path: &Path) -> rusqlite::Result<Connection> {
    open_with_timeout(path, CATALOG_BUSY_TIMEOUT)
}
fn open_with_timeout(path: &Path, busy_timeout: std::time::Duration) -> rusqlite::Result<Connection> {
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    conn.busy_timeout(busy_timeout)?;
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
/// Every one-time migration records completion in a `*_version` setting.
fn migration_versions(conn: &Connection) -> rusqlite::Result<Vec<(String, String)>> {
    let mut stmt =
        conn.prepare(r"SELECT key,value FROM settings WHERE key LIKE '%\_version' ESCAPE '\' ORDER BY key")?;
    let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

fn upsert_setting(conn: &Connection, key: &str, value: &str) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO settings(key,value) VALUES(?1,?2)
         ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        params![key, value],
    )?;
    Ok(())
}
/// Hermetic journal-directory resolver for the synthetic tests.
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
const MAX_FILTER_GROUPS: usize = 128;
const MAX_FILTER_VALUES: usize = 256;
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

/// Seed from the smallest indexed group and probe later groups by exact
/// body identity. Alternatives within each group retain their OR semantics.
fn same_body_rows(
    groups: &[Vec<String>],
    overrides: &Overrides,
    address_filter: &str,
    values: &mut Vec<rusqlite::types::Value>,
) -> String {
    let seed = overrides.rows_sql(Some(&groups[0]), address_filter, values);
    let body_filter = " AND system_address=seed.system_address AND body_id=seed.body_id";
    let probes = groups[1..]
        .iter()
        .map(|group| {
            let matches = overrides.rows_sql(Some(group), body_filter, values);
            format!(" AND EXISTS (SELECT 1 FROM ({matches}))")
        })
        .collect::<Vec<_>>()
        .join("");
    format!("SELECT DISTINCT seed.system_address,seed.body_id FROM ({seed}) seed WHERE 1 {probes}")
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
    let mut conn = open(path)?;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Deferred)?;
    let query = query.trim();
    let offset = offset.max(0);
    let limit = limit.clamp(1, 100);
    let mut groups = normalized_groups(contents)?;
    let overrides = &contents.discovery_thresholds;
    overrides.validate()?;
    if contents.same_body {
        for group in &mut groups {
            // This facet's stored body is a contributor used as an anchor.
            group.retain(|facet| facet != crate::discovery::FSD_SYSTEM_FACET);
        }
        if groups.iter().any(Vec::is_empty) {
            return Ok(SystemSearchPage { items: Vec::new(), total: 0, next_offset: None });
        }
    }
    let requested: Vec<_> = groups.iter().flatten().cloned().collect();
    let custom = overrides.affects(Some(&requested));
    if custom {
        require_discovery_measurements(&tx)?;
    }

    // ?1 is the text query; facet values follow from ?2.
    let mut values: Vec<rusqlite::types::Value> = vec![query.to_string().into()];
    let mut contents_clause = String::new();
    let same_body = contents.same_body && groups.len() > 1;
    if same_body {
        let mut cardinalities = Vec::with_capacity(groups.len());
        for group in groups {
            let mut bounds = Vec::new();
            let rows = overrides.rows_sql(Some(&group), "", &mut bounds);
            let count: i64 =
                tx.query_row(&format!("SELECT COUNT(*) FROM ({rows})"), params_from_iter(bounds.iter()), |row| {
                    row.get(0)
                })?;
            if count == 0 {
                return Ok(SystemSearchPage { items: Vec::new(), total: 0, next_offset: None });
            }
            cardinalities.push((count, group));
        }
        cardinalities.sort_by_key(|(count, _)| *count);
        groups = cardinalities.into_iter().map(|(_, group)| group).collect();
        let matches = same_body_rows(&groups, overrides, "", &mut values);
        contents_clause.push_str(&format!(" AND s.address IN (SELECT system_address FROM ({matches}))"));
    } else {
        let group_sets = if contents.match_all || groups.len() <= 1 {
            groups.clone()
        } else {
            // ANY: one combined alternative set, still a single indexed lookup.
            vec![groups.iter().flatten().cloned().collect::<BTreeSet<_>>().into_iter().collect()]
        };
        for set in &group_sets {
            let matches = overrides.rows_sql(Some(set), "", &mut values);
            contents_clause.push_str(&format!(" AND s.address IN (SELECT system_address FROM ({matches}))"));
        }
    }
    // instr() treats %, _ and other characters literally (unlike LIKE).
    let where_clause =
        format!("WHERE (?1 = '' OR instr(lower(s.name), lower(?1)) > 0 OR instr(s.address, ?1) > 0){contents_clause}");
    let count = || {
        tx.query_row(
            &format!("SELECT COUNT(*) FROM systems s {where_clause}"),
            params_from_iter(values.iter()),
            |row| row.get::<_, i64>(0),
        )
    };
    // Custom ranges can be broad. Read the matching system set once for a
    // populated page, while retaining the established cached-facet plan.
    let combined_count = custom || same_body;
    let (count_column, total_column) =
        if combined_count { (", COUNT(*) OVER () AS total", ", s.total") } else { ("", "") };
    // Keep sorting stable across pages and prefer exact/prefix name matches.
    let limit_index = values.len() + 1;
    let sort = "ORDER BY
           CASE WHEN lower(s.name) = lower(?1) THEN 0
                WHEN substr(lower(s.name), 1, length(?1)) = lower(?1) THEN 1
                ELSE 2 END,
           s.updated_at DESC, s.name COLLATE NOCASE ASC, s.address ASC";
    let mut stmt = tx.prepare(&format!(
        "SELECT s.address, s.name, s.updated_at,
                (SELECT COUNT(*) FROM bodies b WHERE b.system_address=s.address){total_column}
         FROM (SELECT s.address, s.name, s.updated_at{count_column}
               FROM systems s {where_clause} {sort} LIMIT ?{limit_index} OFFSET ?{}) s
         {sort}",
        limit_index + 1
    ))?;
    let mut page_values = values.clone();
    page_values.push(limit.into());
    page_values.push(offset.into());
    let mut total = if combined_count { None } else { Some(count()?) };
    let mut rows = stmt.query(params_from_iter(page_values.iter()))?;
    let mut items = Vec::new();
    while let Some(row) = rows.next()? {
        if total.is_none() {
            total = Some(row.get(4)?);
        }
        items.push(SystemSummary {
            address: row.get(0)?,
            name: row.get(1)?,
            updated_at: row.get(2)?,
            body_count: row.get(3)?,
            matches: Vec::new(),
            match_count: None,
        });
    }
    let total = match total {
        Some(total) => total,
        None if offset == 0 => 0,
        None => count()?,
    };
    if !groups.is_empty() && !items.is_empty() {
        attach_matches(&tx, &mut items, &groups, overrides, same_body)?;
    }
    let consumed = offset.saturating_add(items.len() as i64);
    let next_offset = if consumed < total && !items.is_empty() { Some(consumed) } else { None };
    Ok(SystemSearchPage { items, total, next_offset })
}

/// Explain each returned system: which recorded bodies satisfied the filter.
fn attach_matches(
    conn: &Connection,
    items: &mut [SystemSummary],
    groups: &[Vec<String>],
    overrides: &Overrides,
    same_body: bool,
) -> rusqlite::Result<()> {
    let facets: Vec<String> = groups.iter().flatten().cloned().collect::<BTreeSet<_>>().into_iter().collect();
    let mut values: Vec<rusqlite::types::Value> = items.iter().map(|item| item.address.clone().into()).collect();
    let address_slots = placeholders(1, values.len());
    let addresses = format!(" AND system_address IN ({address_slots})");
    let matches = overrides.rows_sql(Some(&facets), &addresses, &mut values);
    let same_body_clause = if same_body {
        let eligible = same_body_rows(groups, overrides, &addresses, &mut values);
        format!("WHERE (f.system_address,f.body_id) IN ({eligible})")
    } else {
        String::new()
    };
    let mut stmt = conn.prepare(&format!(
        "SELECT f.system_address, b.body_id, b.name, f.facet
         FROM ({matches}) f JOIN bodies b
           ON b.system_address=f.system_address AND b.body_id=f.body_id
         {same_body_clause}
         ORDER BY f.system_address, b.body_id, f.facet"
    ))?;
    let mut found: HashMap<String, (Vec<BodyMatch>, i64)> = HashMap::new();
    let mut rows = stmt.query(params_from_iter(values.iter()))?;
    while let Some(row) = rows.next()? {
        let entry = found.entry(row.get(0)?).or_default();
        entry.1 += 1;
        if entry.0.len() < MAX_MATCHES_PER_SYSTEM {
            entry.0.push(BodyMatch {
                body_id: row.get(1)?,
                body_name: row.get(2)?,
                facet: row.get(3)?,
                evidence: Vec::new(),
            });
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
    let mut connection = open(path)?;
    let tx = connection.transaction_with_behavior(TransactionBehavior::Deferred)?;
    let conn = &tx;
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
            Ok(BodyRecord { id: row.get(0)?, name: row.get(1)?, kind: row.get(2)?, scan, community: None })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let galactic_position = galactic_position(conn, address)?;
    let (first_scan_at, last_visited_at): (Option<String>, Option<String>) = conn
        .query_row(
            "SELECT first_scan_at,last_visited_at FROM system_history WHERE system_address=?1",
            [address],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?
        .unwrap_or((None, None));
    let discovery_matches = system_discoveries(conn, address, &Overrides::default())?;
    let gas_observations = crate::discovery::green_gas_giant::observations(conn, address)?;
    let gas_catalogue = crate::discovery::ggg_catalogue::matches(conn, address)?;
    let recorded_body_count = recorded_body_count(conn, address)?;
    Ok(SystemSnapshot {
        address: address.into(),
        name,
        bodies,
        discovery_matches,
        galactic_position,
        first_scan_at,
        last_visited_at,
        gas_observations,
        gas_catalogue,
        recorded_body_count,
        community: None,
        community_bodies: Vec::new(),
    })
}

/// Record (`Some(kind)`) or retract (`None`) the user's own Green
/// Gas Giant observation of one exact body, refreshing that system's
/// discovery facets in the same write transaction. Returns the system's
/// observations after the change.
pub fn edit_gas_observation(
    path: &Path,
    address: &str,
    body_id: i64,
    observation: Option<&str>,
    note: Option<&str>,
) -> Result<Vec<crate::discovery::green_gas_giant::GasObservation>, CatalogError> {
    use crate::discovery::green_gas_giant as ggg;
    let mut conn = open(path)?;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    match observation {
        Some(kind) => ggg::set(&tx, address, body_id, kind, note)?,
        None => ggg::clear(&tx, address, body_id)?,
    }
    let result = ggg::observations(&tx, address)?;
    tx.commit()?;
    Ok(result)
}

fn require_discovery_measurements(conn: &Connection) -> Result<(), CatalogError> {
    if !crate::discovery::measurements_ready(conn)? {
        return Err("Discovery measurements are still being indexed. See Activity for progress.".into());
    }
    Ok(())
}

pub fn get_system_discoveries(
    path: &Path,
    address: &str,
    overrides: &Overrides,
) -> Result<Vec<BodyMatch>, CatalogError> {
    overrides.validate()?;
    let mut conn = open(path)?;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Deferred)?;
    if overrides.affects(None) {
        require_discovery_measurements(&tx)?;
    }
    let mut matches = system_discoveries(&tx, address, overrides)?;
    let mut evidence =
        crate::discovery::details(&tx, address, matches.iter().map(|hit| (hit.body_id, hit.facet.as_str())))?;
    for hit in &mut matches {
        hit.evidence = evidence.take(hit.body_id, &hit.facet);
    }
    Ok(matches)
}

fn system_discoveries(conn: &Connection, address: &str, overrides: &Overrides) -> rusqlite::Result<Vec<BodyMatch>> {
    let mut values = vec![address.to_owned().into()];
    let matches = overrides.rows_sql(None, " AND system_address=?1", &mut values);
    let mut stmt = conn.prepare(&format!(
        "SELECT f.body_id,b.name,f.facet FROM ({matches}) f
         JOIN bodies b ON b.system_address=f.system_address AND b.body_id=f.body_id
         ORDER BY f.body_id,f.facet"
    ))?;
    let rows = stmt.query_map(params_from_iter(values.iter()), |row| {
        Ok(BodyMatch { body_id: row.get(0)?, body_name: row.get(1)?, facet: row.get(2)?, evidence: Vec::new() })
    })?;
    rows.collect()
}

impl GalacticPosition {
    /// Spansh coordinates for a
    /// system the journals never recorded, labelled `sourceEvent: "Spansh"`
    /// and never written to `system_coordinates`. `observed_at` is Spansh's
    /// date for the system, or when it was retrieved.
    pub(crate) fn community(coords: [f64; 3], observed_at: String) -> Self {
        Self {
            x: coords[0],
            y: coords[1],
            z: coords[2],
            source_event: "Spansh".into(),
            observed_at,
            journal_file: String::new(),
            conflict_detected: false,
        }
    }
}

/// Which of these decimal addresses the journal catalogue knows.
pub fn known_addresses(path: &Path, addresses: &[String]) -> rusqlite::Result<HashSet<String>> {
    let conn = open(path)?;
    let mut statement = conn.prepare("SELECT 1 FROM systems WHERE address=?1")?;
    let mut known = HashSet::new();
    for address in addresses {
        if statement.exists([address])? {
            known.insert(address.clone());
        }
    }
    Ok(known)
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
/// The Elite galaxy spans roughly x ÃƒÆ’Ã†â€™Ãƒâ€ Ã¢â‚¬â„¢ÃƒÆ’Ã¢â‚¬Â ÃƒÂ¢Ã¢â€šÂ¬Ã¢â€žÂ¢ÃƒÆ’Ã†â€™ÃƒÂ¢Ã¢â€šÂ¬Ã‚Â ÃƒÆ’Ã‚Â¢ÃƒÂ¢Ã¢â‚¬Å¡Ã‚Â¬ÃƒÂ¢Ã¢â‚¬Å¾Ã‚Â¢ÃƒÆ’Ã†â€™Ãƒâ€ Ã¢â‚¬â„¢ÃƒÆ’Ã¢â‚¬Å¡Ãƒâ€šÃ‚Â¢ÃƒÆ’Ã†â€™Ãƒâ€šÃ‚Â¢ÃƒÆ’Ã‚Â¢ÃƒÂ¢Ã¢â‚¬Å¡Ã‚Â¬Ãƒâ€¦Ã‚Â¡ÃƒÆ’Ã¢â‚¬Å¡Ãƒâ€šÃ‚Â¬ÃƒÆ’Ã†â€™ÃƒÂ¢Ã¢â€šÂ¬Ã‚Â¦ÃƒÆ’Ã¢â‚¬Å¡Ãƒâ€šÃ‚Â¡ÃƒÆ’Ã†â€™Ãƒâ€ Ã¢â‚¬â„¢ÃƒÆ’Ã¢â‚¬Â ÃƒÂ¢Ã¢â€šÂ¬Ã¢â€žÂ¢ÃƒÆ’Ã†â€™Ãƒâ€šÃ‚Â¢ÃƒÆ’Ã‚Â¢ÃƒÂ¢Ã¢â€šÂ¬Ã…Â¡Ãƒâ€šÃ‚Â¬ÃƒÆ’Ã¢â‚¬Â¦Ãƒâ€šÃ‚Â¡ÃƒÆ’Ã†â€™Ãƒâ€ Ã¢â‚¬â„¢ÃƒÆ’Ã‚Â¢ÃƒÂ¢Ã¢â‚¬Å¡Ã‚Â¬Ãƒâ€¦Ã‚Â¡ÃƒÆ’Ã†â€™ÃƒÂ¢Ã¢â€šÂ¬Ã…Â¡ÃƒÆ’Ã¢â‚¬Å¡Ãƒâ€šÃ‚Â±45,000, y ÃƒÆ’Ã†â€™Ãƒâ€ Ã¢â‚¬â„¢ÃƒÆ’Ã¢â‚¬Â ÃƒÂ¢Ã¢â€šÂ¬Ã¢â€žÂ¢ÃƒÆ’Ã†â€™ÃƒÂ¢Ã¢â€šÂ¬Ã‚Â ÃƒÆ’Ã‚Â¢ÃƒÂ¢Ã¢â‚¬Å¡Ã‚Â¬ÃƒÂ¢Ã¢â‚¬Å¾Ã‚Â¢ÃƒÆ’Ã†â€™Ãƒâ€ Ã¢â‚¬â„¢ÃƒÆ’Ã¢â‚¬Å¡Ãƒâ€šÃ‚Â¢ÃƒÆ’Ã†â€™Ãƒâ€šÃ‚Â¢ÃƒÆ’Ã‚Â¢ÃƒÂ¢Ã¢â‚¬Å¡Ã‚Â¬Ãƒâ€¦Ã‚Â¡ÃƒÆ’Ã¢â‚¬Å¡Ãƒâ€šÃ‚Â¬ÃƒÆ’Ã†â€™ÃƒÂ¢Ã¢â€šÂ¬Ã‚Â¦ÃƒÆ’Ã¢â‚¬Å¡Ãƒâ€šÃ‚Â¡ÃƒÆ’Ã†â€™Ãƒâ€ Ã¢â‚¬â„¢ÃƒÆ’Ã¢â‚¬Â ÃƒÂ¢Ã¢â€šÂ¬Ã¢â€žÂ¢ÃƒÆ’Ã†â€™Ãƒâ€šÃ‚Â¢ÃƒÆ’Ã‚Â¢ÃƒÂ¢Ã¢â€šÂ¬Ã…Â¡Ãƒâ€šÃ‚Â¬ÃƒÆ’Ã¢â‚¬Â¦Ãƒâ€šÃ‚Â¡ÃƒÆ’Ã†â€™Ãƒâ€ Ã¢â‚¬â„¢ÃƒÆ’Ã‚Â¢ÃƒÂ¢Ã¢â‚¬Å¡Ã‚Â¬Ãƒâ€¦Ã‚Â¡ÃƒÆ’Ã†â€™ÃƒÂ¢Ã¢â€šÂ¬Ã…Â¡ÃƒÆ’Ã¢â‚¬Å¡Ãƒâ€šÃ‚Â±7,000, z -25,000..+70,000 ly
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
    let prior: Option<String> = tx
        .prepare_cached("SELECT observed_at FROM system_coordinates WHERE system_address=?1")?
        .query_row([address], |row| row.get(0))
        .optional()?;
    let newer = normalized_journal_utc(observed_at) > prior.as_deref().and_then(normalized_journal_utc);
    tx.execute(
        "INSERT INTO system_coordinates
           (system_address,x,y,z,source_event,observed_at,journal_file,conflict_detected)
         VALUES(?1,?2,?3,?4,?5,?6,?7,0)
         ON CONFLICT(system_address) DO UPDATE SET
           conflict_detected = CASE WHEN system_coordinates.conflict_detected<>0
               OR abs(excluded.x-system_coordinates.x)>?8
               OR abs(excluded.y-system_coordinates.y)>?8
               OR abs(excluded.z-system_coordinates.z)>?8 THEN 1 ELSE 0 END,
           x = CASE WHEN ?9
               THEN excluded.x ELSE system_coordinates.x END,
           y = CASE WHEN ?9
               THEN excluded.y ELSE system_coordinates.y END,
           z = CASE WHEN ?9
               THEN excluded.z ELSE system_coordinates.z END,
           source_event = CASE WHEN ?9
               THEN excluded.source_event ELSE system_coordinates.source_event END,
           journal_file = CASE WHEN ?9
               THEN excluded.journal_file ELSE system_coordinates.journal_file END,
           observed_at = CASE WHEN ?9
               THEN excluded.observed_at ELSE system_coordinates.observed_at END",
        params![
            address,
            position[0],
            position[1],
            position[2],
            source_event,
            observed_at,
            journal_file,
            STAR_POS_CONFLICT_TOLERANCE_LY,
            newer
        ],
    )?;
    Ok(())
}

fn journal_file_name(path: &Path) -> String {
    path.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default()
}

fn replayed(tx: &Transaction<'_>, migration: &str, file: &Path) -> rusqlite::Result<bool> {
    tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM journal_replays WHERE migration=?1 AND file_path=?2)",
        params![migration, file.to_string_lossy()],
        |row| row.get(0),
    )
}

fn mark_replayed(tx: &Transaction<'_>, migration: &str, file: &Path) -> rusqlite::Result<()> {
    tx.execute(
        "INSERT INTO journal_replays(migration,file_path) VALUES(?1,?2)",
        params![migration, file.to_string_lossy()],
    )?;
    Ok(())
}

/// Backfill a single imported prefix under a savepoint. A transient journal
/// I/O failure can retry without preventing live imports from other files.
fn replay_journal_prefix<T>(
    tx: &Transaction<'_>,
    file: &Path,
    offset: u64,
    replay: impl FnOnce(&mut std::io::Take<BufReader<File>>) -> Result<T, CatalogError>,
) -> Result<Option<T>, CatalogError> {
    tx.execute_batch("SAVEPOINT replay_journal")?;
    let result = (|| {
        let input = File::open(file)?;
        let stamp = FileStamp::of(input.metadata()?)?;
        let mut reader = BufReader::new(input).take(stamp.len.min(offset));
        let result = replay(&mut reader)?;
        if FileStamp::of(reader.get_ref().get_ref().metadata()?)?.key != stamp.key {
            return Err(io::Error::other("Journal changed during historical replay").into());
        }
        Ok::<_, CatalogError>(result)
    })();
    match result {
        Ok(result) => {
            tx.execute_batch("RELEASE replay_journal")?;
            Ok(Some(result))
        }
        Err(error) if error.downcast_ref::<io::Error>().is_some() => {
            tx.execute_batch("ROLLBACK TO replay_journal; RELEASE replay_journal")?;
            Ok(None)
        }
        Err(error) => Err(error),
    }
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
    let mut complete = true;
    for file in journals {
        let key = file.to_string_lossy().to_string();
        let cursor: u64 = tx
            .query_row("SELECT byte_offset FROM cursors WHERE file_path=?1", [&key], |row| row.get::<_, i64>(0))
            .optional()?
            .unwrap_or(0)
            .max(0) as u64;
        if cursor == 0 || replayed(tx, "coordinates-v1", file)? {
            continue;
        }
        let journal_file = journal_file_name(file);
        let Some(part) = replay_journal_prefix(tx, file, cursor, |reader| {
            let mut part = CoordinateBackfillReport::default();
            let mut line = Vec::new();
            loop {
                let record = bounded_line(reader, &mut line, false)?;
                if !record.complete {
                    break;
                }
                part.bytes_scanned += record.bytes;
                if record.oversized {
                    continue;
                }
                // Cheap byte prefilter: only travel events can carry StarPos here.
                let has = |needle: &[u8]| line.windows(needle.len()).any(|w| w == needle);
                if !has(b"FSDJump") && !has(b"Location") {
                    continue;
                }
                let Some(event) = journal::parse_event(&line) else { continue };
                let kind = event_type(&event);
                if kind != "FSDJump" && kind != "Location" {
                    continue;
                }
                let Some(address) = decimal_address(&event) else { continue };
                part.travel_events += 1;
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
                        part.valid_positions += 1;
                    }
                    StarPosField::Invalid => part.invalid_positions += 1,
                    StarPosField::Missing => part.missing_positions += 1,
                }
            }
            Ok(part)
        })?
        else {
            complete = false;
            continue;
        };
        mark_replayed(tx, "coordinates-v1", file)?;
        report.files_scanned += 1;
        report.bytes_scanned += part.bytes_scanned;
        report.travel_events += part.travel_events;
        report.valid_positions += part.valid_positions;
        report.invalid_positions += part.invalid_positions;
        report.missing_positions += part.missing_positions;
    }
    if complete {
        upsert_setting(tx, "galactic_coordinate_version", GALACTIC_COORDINATE_VERSION)?;
    }
    report.elapsed_ms = started.elapsed().as_millis() as u64;
    Ok(Some(report))
}

/// Bump to re-read already-imported journal bytes for body counts.
const BODY_COUNT_VERSION: &str = "1";
/// Larger values are not a real Elite system; such a record is ignored.
const MAX_BODY_COUNT: u64 = 10_000;

/// `(stars and planets, all found)` from `FSSDiscoveryScan.BodyCount` or
/// `FSSAllBodiesFound.Count`; `None` for every other event or a bad count.
fn body_count_event(event: &Value) -> Option<(u32, bool)> {
    let (field, all_found) = match event_type(event) {
        "FSSDiscoveryScan" => ("BodyCount", false),
        "FSSAllBodiesFound" => ("Count", true),
        _ => return None,
    };
    let count = event.get(field)?.as_u64().filter(|n| *n <= MAX_BODY_COUNT)?;
    Some((count as u32, all_found))
}

/// Newest observation wins (a replay is a no-op); `all_found` is sticky.
fn record_body_count(
    tx: &Transaction<'_>,
    address: &str,
    count: u32,
    all_found: bool,
    observed_at: &str,
) -> rusqlite::Result<()> {
    let Some(time) = normalized_journal_utc(observed_at) else { return Ok(()) };
    tx.execute(
        "INSERT INTO system_body_counts(system_address,body_count,all_found,observed_at) VALUES(?1,?2,?3,?4)
         ON CONFLICT(system_address) DO UPDATE SET
           body_count = CASE WHEN excluded.observed_at > system_body_counts.observed_at
               THEN excluded.body_count ELSE system_body_counts.body_count END,
           all_found = max(system_body_counts.all_found, excluded.all_found),
           observed_at = max(system_body_counts.observed_at, excluded.observed_at)",
        params![address, count, all_found, time],
    )?;
    Ok(())
}

pub(crate) fn recorded_body_count(conn: &Connection, address: &str) -> rusqlite::Result<Option<u32>> {
    conn.query_row("SELECT body_count FROM system_body_counts WHERE system_address=?1", [address], |row| row.get(0))
        .optional()
}

/// One-time, versioned body-count backfill for journals imported before
/// Mirroring `backfill_coordinates`: only bytes before each
/// file's stored cursor, read-only, inside the import transaction.
fn backfill_body_counts(tx: &Transaction<'_>, journals: &[PathBuf]) -> Result<(), CatalogError> {
    let version: Option<String> =
        tx.query_row("SELECT value FROM settings WHERE key='body_count_version'", [], |row| row.get(0)).optional()?;
    if version.as_deref() == Some(BODY_COUNT_VERSION) {
        return Ok(());
    }
    let mut complete = true;
    for file in journals {
        let key = file.to_string_lossy().to_string();
        let cursor: u64 = tx
            .query_row("SELECT byte_offset FROM cursors WHERE file_path=?1", [&key], |row| row.get::<_, i64>(0))
            .optional()?
            .unwrap_or(0)
            .max(0) as u64;
        if cursor == 0 || replayed(tx, "body-counts-v1", file)? {
            continue;
        }
        let done = replay_journal_prefix(tx, file, cursor, |reader| {
            let mut line = Vec::new();
            loop {
                let record = bounded_line(reader, &mut line, false)?;
                if !record.complete {
                    break;
                }
                if record.oversized {
                    continue;
                }
                let has = |needle: &[u8]| line.windows(needle.len()).any(|w| w == needle);
                if !has(b"FSSDiscoveryScan") && !has(b"FSSAllBodiesFound") {
                    continue;
                }
                let Some(event) = journal::parse_event(&line) else { continue };
                // Both events carry SystemAddress; no session context is inferred here.
                let (Some((count, all_found)), Some(address)) = (body_count_event(&event), decimal_address(&event))
                else {
                    continue;
                };
                record_body_count(tx, &address, count, all_found, event_text(&event, "timestamp").unwrap_or(""))?;
            }
            Ok(())
        })?;
        if done.is_none() {
            complete = false;
            continue;
        }
        mark_replayed(tx, "body-counts-v1", file)?;
    }
    if complete {
        upsert_setting(tx, "body_count_version", BODY_COUNT_VERSION)?;
    }
    Ok(())
}

enum SystemAddress {
    Missing,
    Invalid,
    Explicit(String),
}

fn system_address(event: &Value) -> SystemAddress {
    let Some(value) = event.get("SystemAddress") else { return SystemAddress::Missing };
    let parsed = value.as_u64().or_else(|| {
        value.as_str().filter(|raw| !raw.is_empty() && raw.bytes().all(|byte| byte.is_ascii_digit()))?.parse().ok()
    });
    match parsed {
        Some(address) => SystemAddress::Explicit(address.to_string()),
        None => SystemAddress::Invalid,
    }
}

fn decimal_address(event: &Value) -> Option<String> {
    match system_address(event) {
        SystemAddress::Explicit(address) => Some(address),
        _ => None,
    }
}

/// Only a valid travel event in the same file/session can supply missing
/// identity. A context is never seeded from the global current-system setting.
#[derive(Clone, Default)]
struct JournalContext {
    address: Option<String>,
    name: Option<String>,
}

impl JournalContext {
    fn observe(&mut self, event: &Value) -> bool {
        match event_type(event) {
            "Location" | "FSDJump" => {
                self.address = decimal_address(event);
                self.name = self
                    .address
                    .as_ref()
                    .and(event_text(event, "StarSystem"))
                    .filter(|name| !name.is_empty())
                    .map(str::to_string);
                return true;
            }
            "Fileheader" | "LoadGame" | "Shutdown" | "CarrierJump" => *self = Self::default(),
            "StartJump" if event_text(event, "JumpType") == Some("Hyperspace") => *self = Self::default(),
            _ => {}
        }
        false
    }

    fn resolve(&self, event: &Value) -> Option<(String, String)> {
        let supplied = event_text(event, "StarSystem").map(str::trim).filter(|name| !name.is_empty());
        match system_address(event) {
            SystemAddress::Missing => {
                let address = self.address.clone()?;
                if supplied.is_some_and(|name| {
                    !self.name.as_deref().is_some_and(|known| name.eq_ignore_ascii_case(known.trim()))
                }) {
                    return None;
                }
                // The travel event already recorded the name. An inferred address
                // must not turn its context name into a newer explicit observation.
                Some((address, String::new()))
            }
            SystemAddress::Invalid => None,
            SystemAddress::Explicit(address) => Some((address, supplied.unwrap_or("").to_owned())),
        }
    }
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
fn observed_time(value: &Value, field: &str) -> Option<String> {
    event_text(value, field).and_then(normalized_journal_utc)
}

/// Dated evidence outranks undated observations. Resolve equal evidence
/// deterministically by the canonical value, without implying a time order.
fn newer_evidence<T: Ord>(incoming_time: Option<&str>, incoming: T, previous_time: Option<&str>, previous: T) -> bool {
    (incoming_time, incoming) > (previous_time, previous)
}

fn wins_value_tie(next: &Value, prior: &Value) -> bool {
    if next == prior {
        return false;
    }
    // Value has deterministic map ordering and can always serialize to memory.
    let bytes = |value: &Value| serde_json::to_vec(value).expect("JSON value serializes to memory");
    bytes(next) > bytes(prior)
}

fn upsert_system(tx: &Transaction<'_>, address: &str, name: &str, time: &str) -> rusqlite::Result<()> {
    let incoming = normalized_journal_utc(time);
    let previous: Option<(String, String, bool, Option<String>)> = tx
        .prepare_cached(
            "SELECT s.name,s.updated_at,n.system_address IS NOT NULL,n.observed_at
         FROM systems s LEFT JOIN system_name_order n ON n.system_address=s.address WHERE s.address=?1",
        )?
        .query_row([address], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)))
        .optional()?;
    let (old_name, old_update, has_name_time, name_time) = previous
        .as_ref()
        .map(|(name, update, has, time)| (name.as_str(), update.as_str(), *has, time.as_deref()))
        .unwrap_or(("", "", false, None));
    let old_time = normalized_journal_utc(old_update);
    let update_name = !name.is_empty()
        && (old_name.is_empty()
            || old_name == "Unknown system"
            || if has_name_time {
                newer_evidence(incoming.as_deref(), name, name_time, old_name)
            } else {
                old_time.as_deref().is_some_and(|limit| incoming.as_deref().is_some_and(|next| next > limit))
            });
    let effective_name = if update_name {
        name
    } else if old_name.is_empty() {
        "Unknown system"
    } else {
        old_name
    };
    let updated =
        if newer_evidence(incoming.as_deref(), time, old_time.as_deref(), old_update) { time } else { old_update };
    if previous.is_none() || effective_name != old_name || updated != old_update {
        tx.prepare_cached(
            "INSERT INTO systems(address,name,updated_at) VALUES(?1,?2,?3)
             ON CONFLICT(address) DO UPDATE SET name=excluded.name, updated_at=excluded.updated_at",
        )?
        .execute(params![address, effective_name, updated])?;
    }
    if update_name {
        tx.prepare_cached(
            "INSERT INTO system_name_order VALUES(?1,?2)
             ON CONFLICT(system_address) DO UPDATE SET observed_at=excluded.observed_at",
        )?
        .execute(params![address, incoming])?;
    }
    Ok(())
}

#[derive(Default, Deserialize, Serialize)]
struct ScanOrder {
    // Conservative cutoff for the original merged fields, not their observation
    // dates. Keep it fixed across later sparse scans.
    legacy_cutoff: Option<String>,
    fields: BTreeMap<String, Option<String>>,
}

impl ScanOrder {
    fn accepts(
        &mut self,
        key: &str,
        candidate: &Value,
        previous: Option<&Value>,
        time: Option<&str>,
        paired_epoch: Option<&str>,
    ) -> bool {
        let accept = previous.filter(|value| !value.is_null()).is_none_or(|old| {
            if let Some(epoch) = paired_epoch {
                match time {
                    Some(next) if next != epoch => next > epoch,
                    Some(_) => wins_value_tie(candidate, old),
                    None => false,
                }
            } else if let Some(old_time) = self.fields.get(key) {
                match (time, old_time.as_deref()) {
                    (Some(next), Some(prior)) if next != prior => next > prior,
                    (Some(_), None) => true,
                    (None, Some(_)) => false,
                    _ => wins_value_tie(candidate, old),
                }
            } else {
                self.legacy_cutoff.as_deref().is_some_and(|cutoff| time.is_some_and(|next| next > cutoff))
            }
        });
        if accept {
            self.fields.insert(key.into(), time.map(str::to_owned));
        }
        accept
    }
}

fn store_body(
    tx: &Transaction<'_>,
    address: &str,
    id: i64,
    name: &str,
    kind: &str,
    scan: &Value,
) -> Result<(), CatalogError> {
    tx.prepare_cached(
        "INSERT INTO bodies(system_address,body_id,name,kind,scan_json) VALUES(?1,?2,?3,?4,?5)
         ON CONFLICT(system_address,body_id) DO UPDATE SET
           name=excluded.name, kind=excluded.kind, scan_json=excluded.scan_json",
    )?
    .execute(params![address, id, name, kind, serde_json::to_string(scan)?])?;
    crate::records::update_body(tx, address, id, kind, scan)?;
    Ok(())
}

fn upsert_body(
    tx: &Transaction<'_>,
    address: &str,
    id: i64,
    name: &str,
    kind: &str,
    event: &Value,
) -> Result<bool, CatalogError> {
    let previous: Option<(String, String, String, Option<String>)> = tx
        .prepare_cached(
            "SELECT b.name,b.kind,b.scan_json,o.ordering_json FROM bodies b
         LEFT JOIN body_scan_order o ON o.system_address=b.system_address AND o.body_id=b.body_id
         WHERE b.system_address=?1 AND b.body_id=?2",
        )?
        .query_row(params![address, id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)))
        .optional()?;
    let (prior_name, prior_kind, mut combined, saved_order) = match previous {
        Some((name, kind, json, order)) => (name, kind, serde_json::from_str::<Map<String, Value>>(&json)?, order),
        None => ("Unknown body".into(), "Unknown".into(), Map::new(), None),
    };
    // A physical Scan always has priority over a coincident barycentre placeholder.
    if kind == "Barycentre" && matches!(prior_kind.as_str(), "Star" | "Planet") {
        return Ok(false);
    }
    let physical_scan_replaces_placeholder = prior_kind == "Barycentre" && matches!(kind, "Star" | "Planet");
    let mut order = match saved_order {
        Some(ref json) => serde_json::from_str::<ScanOrder>(json)?,
        None => ScanOrder {
            legacy_cutoff: combined.get("timestamp").and_then(Value::as_str).and_then(normalized_journal_utc),
            fields: BTreeMap::new(),
        },
    };
    let time = observed_time(event, "timestamp");
    let time = time.as_deref();
    let mut changed = false;
    let mut effective_kind = prior_kind.as_str();
    if kind != "Unknown" {
        let old =
            (prior_kind != "Unknown" && !physical_scan_replaces_placeholder).then(|| Value::String(prior_kind.clone()));
        if order.accepts("@kind", &Value::String(kind.into()), old.as_ref(), time, None) {
            effective_kind = kind;
            changed = true;
        }
    }
    let mut effective_name = prior_name.as_str();
    if !name.is_empty() && !(prior_kind != "Unknown" && kind != "Unknown" && kind != effective_kind) {
        let observation_only = prior_kind == "Unknown" && !combined.contains_key("event") && saved_order.is_none();
        let old = (prior_name != "Unknown body" && !observation_only && !physical_scan_replaces_placeholder)
            .then(|| Value::String(prior_name.clone()));
        if order.accepts("@name", &Value::String(name.into()), old.as_ref(), time, None) {
            effective_name = name;
            changed = true;
        }
    }

    let legacy_phase_date = (combined.contains_key("MeanAnomaly") && !combined.contains_key("MeanAnomalyTimestamp"))
        .then(|| combined.get("timestamp").cloned());
    if let Some(object) = event.as_object() {
        for (key, value) in object {
            if value.is_null()
                || key.starts_with('@')
                || matches!(
                    key.as_str(),
                    "SystemAddress"
                        | "BodyID"
                        | "MeanAnomalyTimestamp"
                        | "FSSSignals"
                        | "FSSSignalsTimestamp"
                        | "SAAObservations"
                        | "OrganicObservations"
                        | "MappedByPlayer"
                        | "MappingProbesUsed"
                        | "MappingEfficiencyTarget"
                        | "MappingTimestamp"
                )
            {
                continue;
            }
            if (key == "StarType" && effective_kind == "Planet") || (key == "PlanetClass" && effective_kind == "Star") {
                continue;
            }
            if key == "MeanAnomaly" && value.as_f64().is_none() {
                continue;
            }
            let epoch = (key == "MeanAnomaly")
                .then(|| combined.get("MeanAnomalyTimestamp").and_then(Value::as_str).and_then(normalized_journal_utc))
                .flatten();
            // A retained event with a valid epoch can substantiate the same
            // legacy phase value even when its original field date is unknown.
            let corroborated_phase =
                key == "MeanAnomaly" && epoch.is_none() && time.is_some() && combined.get(key) == Some(value);
            let previous_value =
                if physical_scan_replaces_placeholder && key == "event" { None } else { combined.get(key) };
            if order.accepts(key, value, previous_value, time, epoch.as_deref()) || corroborated_phase {
                if corroborated_phase {
                    order.fields.insert(key.clone(), time.map(str::to_owned));
                }
                combined.insert(key.clone(), value.clone());
                changed = true;
                if key == "MeanAnomaly" {
                    combined.insert(
                        "MeanAnomalyTimestamp".into(),
                        if time.is_some() { object["timestamp"].clone() } else { Value::Null },
                    );
                }
            }
        }
    }
    if let Some(prior_time) = legacy_phase_date {
        if !combined.contains_key("MeanAnomalyTimestamp") && combined.get("timestamp") != prior_time.as_ref() {
            // A sparse Scan can move the row timestamp. Without a separately
            // corroborated epoch, the older phase must not inherit that date.
            combined.insert("MeanAnomalyTimestamp".into(), Value::Null);
        }
    }
    if effective_kind != prior_kind {
        let incompatible = match effective_kind {
            "Star" => Some("PlanetClass"),
            "Planet" => Some("StarType"),
            _ => None,
        };
        if let Some(field) = incompatible {
            combined.remove(field);
            order.fields.remove(field);
        }
    }
    if let Some(body_id) = event.get("BodyID").filter(|value| value.as_i64() == Some(id)) {
        if !combined.contains_key("BodyID") {
            combined.insert("BodyID".into(), body_id.clone());
            changed = true;
        }
    }
    if changed || !combined.contains_key("SystemAddress") {
        // Preserve exact 64-bit decimal text across storage and IPC.
        combined.insert("SystemAddress".into(), Value::String(address.into()));
        store_body(tx, address, id, effective_name, effective_kind, &Value::Object(combined))?;
        tx.prepare_cached(
            "INSERT INTO body_scan_order VALUES(?1,?2,?3)
             ON CONFLICT(system_address,body_id) DO UPDATE SET ordering_json=excluded.ordering_json",
        )?
        .execute(params![address, id, serde_json::to_string(&order)?])?;
    }
    // Whether this event changed the stored body.
    Ok(changed)
}

/// A discovery payload and its observation timestamp travel together.
fn replaces_observation(next: &Value, prior: &Value) -> bool {
    let time = observed_time(next, "timestamp");
    let old_time = observed_time(prior, "timestamp");
    match time.cmp(&old_time) {
        std::cmp::Ordering::Equal => wins_value_tie(next, prior),
        ordering => ordering.is_gt(),
    }
}

fn update_observation_list(scan: &mut Map<String, Value>, field: &str, entry: Value, identity: &[&str]) -> bool {
    let key =
        |row: &Value| identity.iter().map(|field| event_text(row, field).unwrap_or("").to_owned()).collect::<Vec<_>>();
    let key_for_entry = key(&entry);
    let mut rows = scan.get(field).and_then(Value::as_array).cloned().unwrap_or_default();
    if let Some(prior) = rows.iter_mut().find(|row| key(row) == key_for_entry) {
        if !replaces_observation(&entry, prior) {
            return false;
        }
        *prior = entry;
    } else {
        rows.push(entry);
    }
    rows.sort_by_cached_key(key);
    scan.insert(field.into(), Value::Array(rows));
    true
}

fn project_fields(event: &Value, fields: &[(&str, &str)]) -> Value {
    Value::Object(
        fields
            .iter()
            .filter_map(|&(from, to)| {
                event.get(from).filter(|value| !value.is_null()).map(|value| (to.into(), value.clone()))
            })
            .collect(),
    )
}

fn update_flat_observation(scan: &mut Map<String, Value>, event: &Value, fields: &[(&str, &str)]) -> bool {
    let candidate = Value::Object(
        fields
            .iter()
            .filter_map(|&(from, _)| {
                event.get(from).filter(|value| !value.is_null()).map(|value| (from.into(), value.clone()))
            })
            .collect(),
    );
    let prior = Value::Object(
        fields
            .iter()
            .filter_map(|&(from, to)| {
                scan.get(to).filter(|value| !value.is_null()).map(|value| (from.into(), value.clone()))
            })
            .collect(),
    );
    if candidate.as_object().is_some_and(Map::is_empty)
        || (prior.as_object().is_some_and(|row| !row.is_empty()) && !replaces_observation(&candidate, &prior))
    {
        return false;
    }
    for &(from, to) in fields {
        if let Some(value) = candidate.get(from) {
            scan.insert(to.into(), value.clone());
        } else {
            scan.remove(to);
        }
    }
    true
}

/// Discoveries never borrow the latest Scan timestamp or change physical fields.
/// Returns whether the observation changed the stored body, the body's stored
/// kind and whether this is the body's FIRST completed surface mapping
/// (only a first mapping of a planet or moon is live activity).
fn upsert_body_observation(
    tx: &Transaction<'_>,
    address: &str,
    id: i64,
    event: &Value,
) -> Result<(bool, String, bool), CatalogError> {
    let previous: Option<(String, String, String)> = tx
        .prepare_cached("SELECT name,kind,scan_json FROM bodies WHERE system_address=?1 AND body_id=?2")?
        .query_row(params![address, id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
        .optional()?;
    let (name, kind, mut scan) = match previous {
        Some((name, kind, json)) => (name, kind, serde_json::from_str::<Map<String, Value>>(&json)?),
        None => ("Unknown body".into(), "Unknown".into(), Map::new()),
    };
    let mut first_mapping = false;
    let changed = match event_type(event) {
        "FSSBodySignals" => {
            event.get("Signals").is_some_and(Value::is_array)
                && update_flat_observation(
                    &mut scan,
                    event,
                    &[("Signals", "FSSSignals"), ("timestamp", "FSSSignalsTimestamp")],
                )
        }
        "SAASignalsFound" => {
            if !["Signals", "Genuses"].iter().any(|key| event.get(key).is_some_and(Value::is_array)) {
                return Ok((false, kind, false));
            }
            let mut entry =
                project_fields(event, &[("Signals", "Signals"), ("Genuses", "Genuses"), ("timestamp", "timestamp")]);
            entry["BodyName"] = Value::String(event_text(event, "BodyName").unwrap_or("").into());
            update_observation_list(&mut scan, "SAAObservations", entry, &["BodyName"])
        }
        "SAAScanComplete" => {
            // Only the FIRST completed mapping is
            // new player activity; a repeat (even with a newer timestamp) is not.
            first_mapping = scan.get("MappedByPlayer") != Some(&Value::Bool(true));
            let updated = update_flat_observation(
                &mut scan,
                event,
                &[
                    ("ProbesUsed", "MappingProbesUsed"),
                    ("EfficiencyTarget", "MappingEfficiencyTarget"),
                    ("timestamp", "MappingTimestamp"),
                ],
            );
            if updated || scan.get("MappedByPlayer") != Some(&Value::Bool(true)) {
                scan.insert("MappedByPlayer".into(), Value::Bool(true));
                true
            } else {
                false
            }
        }
        "ScanOrganic" => {
            if event_text(event, "Species").unwrap_or("").is_empty()
                || event_text(event, "ScanType").unwrap_or("").is_empty()
            {
                return Ok((false, kind, false));
            }
            let entry = Value::Object(
                [
                    "Genus",
                    "Genus_Localised",
                    "Species",
                    "Species_Localised",
                    "Variant",
                    "Variant_Localised",
                    "ScanType",
                    "timestamp",
                ]
                .into_iter()
                .filter_map(|key| {
                    event.get(key).filter(|value| !value.is_null()).map(|value| (key.into(), value.clone()))
                })
                .collect(),
            );
            update_observation_list(
                &mut scan,
                "OrganicObservations",
                entry,
                &["Genus", "Species", "Variant", "ScanType"],
            )
        }
        _ => false,
    };
    if changed {
        let name = if name == "Unknown body" {
            event_text(event, "BodyName").filter(|name| !name.is_empty() && !name.ends_with(" Ring")).unwrap_or(&name)
        } else {
            &name
        };
        scan.insert("SystemAddress".into(), Value::String(address.into()));
        store_body(tx, address, id, name, &kind, &Value::Object(scan))?;
    }
    Ok((changed, kind, first_mapping))
}

/** Validate Elite's UTC journal timestamp and normalize it to fixed-width
 * nanoseconds so SQLite TEXT min/max are chronological even when some events
 * omit fractional seconds. Unsupported or malformed timestamps stay unknown.
 */
pub(crate) fn normalized_journal_utc(raw: &str) -> Option<String> {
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
    let mut complete = true;
    for file in files {
        let mut context = JournalContext::default();
        let path = file.to_string_lossy();
        let cursor: i64 = tx
            .query_row("SELECT byte_offset FROM cursors WHERE file_path=?1", [path.as_ref()], |row| row.get(0))
            .optional()?
            .unwrap_or(0);
        if cursor <= 0 || replayed(tx, "history-v1", file)? {
            continue;
        }
        if replay_journal_prefix(tx, file, cursor as u64, |reader| {
            let mut line = Vec::new();
            loop {
                let record = bounded_line(reader, &mut line, false)?;
                if !record.complete {
                    break;
                }
                if record.oversized {
                    context = JournalContext::default();
                    continue;
                }
                let Some(event) = journal::parse_event(&line) else {
                    context = JournalContext::default();
                    continue;
                };
                let kind = event_type(&event);
                context.observe(&event);
                match kind {
                    "Location" | "FSDJump" => {
                        if let Some(address) = &context.address {
                            record_system_history(tx, address, kind, event_text(&event, "timestamp").unwrap_or(""))?;
                        }
                    }
                    "Scan" if journal_number(&event, "BodyID").is_some() => {
                        if let Some((address, _)) = context.resolve(&event) {
                            // A historical Scan can omit SystemAddress; only
                            // explicit journal context may identify its system.
                            record_system_history(tx, &address, kind, event_text(&event, "timestamp").unwrap_or(""))?;
                        }
                    }
                    _ => {}
                }
            }
            Ok(())
        })?
        .is_none()
        {
            complete = false;
        } else {
            mark_replayed(tx, "history-v1", file)?;
        }
    }
    if complete {
        upsert_setting(tx, "system_history_version", "1")?;
    }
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
    import_journals_within(path, dir, CATALOG_BUSY_TIMEOUT, on_progress)
}

/// The import with an explicit busy timeout (tests use a short one).
fn import_journals_within(
    path: &Path,
    dir: &Path,
    busy_timeout: std::time::Duration,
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
    let mut conn = open_with_timeout(path, busy_timeout)?;
    // Take the write lock when the transaction begins (Package C-R). SQLite
    // never waits when a deferred read transaction is promoted to a writer:
    // promotion fails at once with SQLITE_BUSY while another connection
    // writes, or with SQLITE_BUSY_SNAPSHOT after a competing commit. BEGIN
    // IMMEDIATE waits up to the busy timeout, and the snapshot it reads can
    // no longer be invalidated. Readers are unaffected in WAL mode. A lock held
    // beyond the timeout ends this attempt before anything is read or written;
    // the next journal poll retries in a fresh transaction.
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(|err| {
        if err.sqlite_error_code() == Some(rusqlite::ErrorCode::DatabaseBusy) {
            CatalogError::from(format!(
                "The catalog database stayed locked by another connection for {:.1} s; journal indexing will retry \
                 on the next check ({err}).",
                busy_timeout.as_secs_f32()
            ))
        } else {
            err.into()
        }
    })?;
    // Leaderboard inputs change when events are processed,
    // files are re-read or a versioned migration runs. Snapshot the migration
    // markers now; the record generation is bumped before commit if anything
    // changed, in this same transaction, so readers see both or neither.
    let discovery_index_rebuilt = crate::discovery::backfill_measurements(&tx, &mut |progress| {
        report(match progress {
            Some((completed, total)) => CatalogProgress {
                phase: "Indexing exploration discoveries",
                completed,
                total: Some(total),
                unit: "systems",
                detail: "Building searchable discovery measurements",
            },
            None => CatalogProgress {
                phase: "Indexing discovery measurement ranges",
                completed: 0,
                total: None,
                unit: "",
                detail: "Preparing indexed threshold lookups",
            },
        });
    })?;
    let versions_before = migration_versions(&tx)?;
    // A versioned replay re-reads every journal from the start;
    // nothing it reads is new player activity.
    let mut full_replay = false;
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
        full_replay = true;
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
        full_replay = true;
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
    // Filtered Galactic Records pages use dedicated rank indexes,
    // built once here (never at startup) with an indeterminate progress stage.
    crate::records::ensure_rank_indexes(&tx, &mut || {
        report(CatalogProgress {
            phase: "Indexing record rankings",
            completed: 0,
            total: None,
            unit: "rows",
            detail: "Building filtered leaderboard indexes",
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
    backfill_body_counts(&tx, &filenames)?;
    let mut coordinate_updates = 0usize;
    let mut invalid_coordinates = 0usize;
    let mut current_location_time: Option<String> = tx.query_row(
        "SELECT COALESCE(
            (SELECT value FROM settings WHERE key='current_location_time'),
            (SELECT last_visited_at FROM system_history
             WHERE system_address=(SELECT value FROM settings WHERE key='current_address')))",
        [],
        |row| row.get(0),
    )?;
    let mut processed = 0usize;
    let mut body_updates = 0usize;
    let mut record_changed_systems = BTreeSet::<String>::new();

    let mut skipped_journal_records = 0usize;
    let mut deferred_journal_files = 0usize;
    let mut restarted_journal_files = 0usize;
    let mut latest_planet_scan: Option<LiveBodyScan> = None;
    let mut latest_discovery_scan: Option<LiveBodyScan> = None;
    let mut pending = Vec::new();
    let mut journal_bytes_total = 0u64;
    for file in filenames {
        let key = file.to_string_lossy().into_owned();
        let offset = journal::cursor(&tx, &key)?;
        let checkpoint = Checkpoint::load(&tx, &key)?.filter(|saved| saved.offset == offset);
        let stamp = match fs::metadata(&file).and_then(FileStamp::of) {
            Ok(stamp) => stamp,
            Err(_) => {
                deferred_journal_files += 1;
                continue;
            }
        };
        if checkpoint.as_ref().is_some_and(|saved| saved.stamp == stamp.key) {
            continue;
        }
        journal_bytes_total =
            journal_bytes_total.saturating_add(if stamp.len < offset { stamp.len } else { stamp.len - offset });
        pending.push((file, key, stamp, offset, checkpoint));
    }

    let mut journal_bytes_done = 0u64;
    if journal_bytes_total > 0 {
        report(CatalogProgress {
            phase: "Reading Elite Dangerous journals",
            completed: 0,
            total: Some(journal_bytes_total),
            unit: "bytes",
            detail: "Validating continuity and importing new journal events",
        });
    }
    for (file, key, planned_stamp, mut offset, checkpoint) in pending {
        let journal_file = journal_file_name(&file);
        tx.execute_batch("SAVEPOINT import_journal")?;
        let import = (|| -> Result<_, CatalogError> {
            let mut input = File::open(&file)?;
            let stamp = FileStamp::of(input.metadata()?)?;
            if stamp.key != planned_stamp.key {
                return Err(io::Error::other("Journal changed before opening").into());
            }
            let mut digest = Sha256::new();
            let mut restarted = offset > stamp.len;
            if !restarted {
                journal::hash_range(&mut input, 0, offset, &mut digest)?;
                if let Some(saved) = &checkpoint {
                    restarted = digest.clone().finalize().as_slice() != saved.hash;
                }
            }
            let mut context = JournalContext::default();
            let mut discarding = false;
            if restarted {
                // The replacement is new evidence. Preserve old catalogue rows
                // because their source measurements may no longer be available.
                offset = 0;
                digest = Sha256::new();
            } else if let Some(saved) = checkpoint {
                context = saved.context;
                discarding = saved.discarding;
            } else if offset > 0 {
                context = journal::recover_context(&mut input, offset)?;
            }

            let starting_offset = offset;
            let mut next_report = offset.saturating_add(1024 * 1024);
            input.seek(SeekFrom::Start(offset))?;
            let mut reader = BufReader::new(&mut input).take(stamp.len - offset);
            let mut line = Vec::new();
            let mut processed = 0usize;
            let mut body_updates = 0usize;
            let mut skipped_identity = 0usize;
            let mut coordinate_updates = 0usize;
            let mut invalid_coordinates = 0usize;
            let mut record_changed_systems = BTreeSet::<String>::new();
            let mut current_location_time = current_location_time.clone();
            let mut latest_scan: Option<LiveBodyScan> = None;
            let mut latest_discovery: Option<LiveBodyScan> = None;
            loop {
                let record = bounded_line(&mut reader, &mut line, discarding)?;
                if record.bytes == 0 || (!record.complete && !record.oversized) {
                    break;
                }
                offset += record.bytes;
                if journal_bytes_total > 0 && offset >= next_report {
                    report(CatalogProgress {
                        phase: "Reading Elite Dangerous journals",
                        completed: journal_bytes_done + offset.saturating_sub(starting_offset),
                        total: if restarted { None } else { Some(journal_bytes_total) },
                        unit: "bytes",
                        detail: "Importing journal events",
                    });
                    next_report = offset.saturating_add(1024 * 1024);
                }
                if record.oversized {
                    if !discarding {
                        skipped_identity += 1;
                    }
                    discarding = !record.complete;
                    context = JournalContext::default();
                    continue;
                }
                let event = match journal::parse_event(&line) {
                    Some(event) => event,
                    None => {
                        // An unreadable event may have established a new context.
                        skipped_identity += 1;
                        context = JournalContext::default();
                        continue;
                    }
                };
                processed += 1;
                let kind = event_type(&event);
                let event_time = event_text(&event, "timestamp").unwrap_or("");
                if context.observe(&event) {
                    if let Some(address) = &context.address {
                        upsert_system(&tx, address, context.name.as_deref().unwrap_or(""), event_time)?;
                        record_system_history(&tx, address, kind, event_time)?;
                        let time = normalized_journal_utc(event_time);
                        if current_location_time
                            .as_deref()
                            .is_none_or(|prior| time.as_deref().is_some_and(|next| next >= prior))
                        {
                            upsert_setting(&tx, "current_address", address)?;
                            upsert_setting(&tx, "current_name", context.name.as_deref().unwrap_or(""))?;
                            if let Some(time) = time {
                                upsert_setting(&tx, "current_location_time", &time)?;
                                current_location_time = Some(time);
                            }
                        }
                        // Missing StarPos stays unknown; malformed StarPos is
                        // rejected and never overwrites a stored position.
                        match star_pos(&event) {
                            StarPosField::Valid(position) => {
                                record_coordinates(&tx, address, position, kind, event_time, &journal_file)?;
                                coordinate_updates += 1;
                            }
                            StarPosField::Invalid => invalid_coordinates += 1,
                            StarPosField::Missing => {}
                        }
                    } else {
                        skipped_identity += 1;
                    }
                } else if kind == "Scan" || kind == "ScanBaryCentre" {
                    if let (Some((address, system_name)), Some(id)) =
                        (context.resolve(&event), journal_number(&event, "BodyID"))
                    {
                        upsert_system(&tx, &address, &system_name, event_time)?;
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
                        // Report newly catalogued physical bodies, not mapping or re-scans.
                        let discovery = if kind == "Scan" && !restarted && !full_replay {
                            let candidate = if body_kind == "Planet" {
                                eligible_planet_scan(&event, &address, id)
                            } else if body_kind == "Star"
                                && event.get("StarType").and_then(Value::as_str).is_some_and(|s| !s.trim().is_empty())
                                && event.get("PlanetClass").is_none()
                            {
                                eligible_mapping(&event, &address, id).map(|mut scan| {
                                    scan.event = "Scan".into();
                                    scan
                                })
                            } else {
                                None
                            };
                            if candidate.is_some() {
                                let previous: Option<String> = tx
                                    .prepare_cached("SELECT kind FROM bodies WHERE system_address=?1 AND body_id=?2")?
                                    .query_row(params![address, id], |row| row.get(0))
                                    .optional()?;
                                if previous.as_deref().is_some_and(|k| matches!(k, "Star" | "Planet")) {
                                    None
                                } else {
                                    candidate
                                }
                            } else {
                                None
                            }
                        } else {
                            None
                        };
                        let stored_change = upsert_body(&tx, &address, id, body_name, body_kind, &event)?;
                        if stored_change && discovery.is_some() {
                            latest_discovery = discovery;
                        }
                        // A duplicate or older Scan that changed nothing is not new activity.
                        if kind == "Scan" && body_kind == "Planet" && stored_change && !restarted && !full_replay {
                            if let Some(scan) = eligible_planet_scan(&event, &address, id) {
                                latest_scan = Some(scan);
                            }
                        }
                        record_changed_systems.insert(address);
                        body_updates += 1;
                    } else {
                        skipped_identity += 1;
                    }
                } else if let Some((count, all_found)) = body_count_event(&event) {
                    // The honk's body count tells whether the
                    // journal knows every star and planet of the system.
                    if let Some((address, _)) = context.resolve(&event) {
                        record_body_count(&tx, &address, count, all_found, event_time)?;
                    } else {
                        skipped_identity += 1;
                    }
                } else if matches!(kind, "FSSBodySignals" | "SAASignalsFound" | "SAAScanComplete" | "ScanOrganic") {
                    let id = if kind == "ScanOrganic" {
                        journal_number(&event, "Body")
                    } else {
                        journal_number(&event, "BodyID")
                    };
                    if let (Some((address, system_name)), Some(id)) = (context.resolve(&event), id) {
                        upsert_system(&tx, &address, &system_name, event_time)?;
                        let (stored_change, stored_kind, first_mapping) =
                            upsert_body_observation(&tx, &address, id, &event)?;
                        // A completed surface mapping of a stored planet or
                        // moon is live activity like its Scan (same safeguards).
                        if kind == "SAAScanComplete"
                            && stored_change
                            && first_mapping
                            && stored_kind == "Planet"
                            && !restarted
                            && !full_replay
                        {
                            if let Some(mapped) = eligible_mapping(&event, &address, id) {
                                latest_scan = Some(mapped);
                            }
                        }
                        record_changed_systems.insert(address);
                        body_updates += 1;
                    } else {
                        skipped_identity += 1;
                    }
                }
            }
            journal::hash_range(&mut input, starting_offset, offset, &mut digest)?;
            let hash = digest.finalize().to_vec();
            let after = FileStamp::of(input.metadata()?)?;
            if after.key != stamp.key {
                return Err(io::Error::other("Journal changed while reading").into());
            }
            Checkpoint { offset, stamp: stamp.key, hash, context, discarding }.store(&tx, &key)?;
            Ok((
                processed,
                body_updates,
                skipped_identity,
                coordinate_updates,
                invalid_coordinates,
                record_changed_systems,
                current_location_time,
                offset - starting_offset,
                restarted,
                latest_scan,
                latest_discovery,
            ))
        })();
        match import {
            Ok((events, bodies, skipped, positions, invalid, changed, time, bytes, restarted, scan, discovery)) => {
                tx.execute_batch("RELEASE import_journal")?;
                // Files are imported in journal order, so the last committed
                // file's last eligible Scan is the latest one.
                if scan.is_some() {
                    latest_planet_scan = scan;
                }
                if discovery.is_some() {
                    latest_discovery_scan = discovery;
                }
                processed += events;
                body_updates += bodies;
                skipped_journal_records += skipped;
                restarted_journal_files += usize::from(restarted);
                coordinate_updates += positions;
                invalid_coordinates += invalid;
                record_changed_systems.extend(changed);
                current_location_time = time;
                journal_bytes_done += bytes;
                if journal_bytes_total > 0 {
                    report(CatalogProgress {
                        phase: "Reading Elite Dangerous journals",
                        completed: journal_bytes_done,
                        total: (restarted_journal_files == 0).then_some(journal_bytes_total),
                        unit: "bytes",
                        detail: "Applying new journal records",
                    });
                }
            }
            Err(error) if error.downcast_ref::<io::Error>().is_some() => {
                tx.execute_batch("ROLLBACK TO import_journal; RELEASE import_journal")?;
                deferred_journal_files += 1;
            }
            Err(error) => return Err(error),
        }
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
    crate::discovery::refresh_dirty(&tx, &mut |completed, total| {
        report(CatalogProgress {
            phase: "Indexing exploration discoveries",
            completed,
            total: Some(total),
            unit: "systems",
            detail: "Updating discovery evidence from changed observations",
        });
    })?;
    let system_count: i64 = tx.query_row("SELECT COUNT(*) FROM systems", [], |row| row.get(0))?;
    let catalog_migration_changed = migration_versions(&tx)? != versions_before;
    if processed > 0 || restarted_journal_files > 0 || catalog_migration_changed {
        crate::records::bump_record_generation(&tx)?;
    }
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
        skipped_journal_records,
        deferred_journal_files,
        restarted_journal_files,
        discovery_index_rebuilt,
        catalog_migration_changed,
        coordinate_backfill,
        latest_planet_scan,
        latest_discovery_scan,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn synthetic_import(db: &Path, dir: &Path) -> ImportReport {
        import_journals_with_progress(db, dir, &mut |_| {}).unwrap()
    }

    #[test]
    fn catalog_ipc_snapshot_matches_the_shared_serialized_fixture() {
        let root = tempfile::tempdir().unwrap();
        let db = root.path().join("synthetic.sqlite3");
        initialize(&db).unwrap();
        fs::write(root.path().join("Journal.01.log"), concat!(
            "{\"event\":\"Location\",\"SystemAddress\":18446744073709551615,\"StarSystem\":\"Synthetic IPC\"}\n",
            "{\"event\":\"Scan\",\"SystemAddress\":18446744073709551615,\"BodyID\":42,\"BodyName\":\"Synthetic IPC 42\",\"PlanetClass\":\"Rocky body\",\"Radius\":2000}\n"
        )).unwrap();
        synthetic_import(&db, root.path());
        let actual = serde_json::to_value(get_system(&db, "18446744073709551615").unwrap()).unwrap();
        let fixture: Value = serde_json::from_str(include_str!("../../tests/fixtures/catalog-ipc.json")).unwrap();
        assert_eq!(actual, fixture);
    }

    fn write_review_journal(path: &Path, events: &[Value]) {
        let mut lines = events.iter().map(Value::to_string).collect::<Vec<_>>().join("\n");
        lines.push('\n');
        fs::write(path, lines).unwrap();
    }

    #[test]
    fn review_missing_address_requires_compatible_system_name() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        let db = dir.join("synthetic.sqlite3");
        initialize(&db).unwrap();
        write_review_journal(
            &dir.join("Journal.review.log"),
            &[
                serde_json::json!({"event":"Location","SystemAddress":9007199254740995_u64,"StarSystem":"Other"}),
                serde_json::json!({"event":"Location","SystemAddress":9007199254740993_u64,"StarSystem":"Active"}),
                serde_json::json!({"event":"Scan","StarSystem":"Active","BodyID":7,"Radius":2000,"timestamp":"2026-01-03T00:00:00Z"}),
                serde_json::json!({"event":"Scan","BodyID":7,"MassEM":0.5}),
                serde_json::json!({"event":"Scan","StarSystem":"Other","BodyID":7,"Radius":1000,"timestamp":"2026-01-01T00:00:00Z"}),
                serde_json::json!({"event":"FSSBodySignals","StarSystem":"Other","BodyID":7,"Signals":[]}),
                serde_json::json!({"event":"Scan","SystemAddress":9007199254740995_u64,"StarSystem":"Other","BodyID":7,"Radius":4000}),
            ],
        );
        synthetic_import(&db, dir);
        let active = get_system(&db, "9007199254740993").unwrap();
        assert_eq!(active.bodies[0].scan["Radius"], 2000);
        assert_eq!(active.bodies[0].scan["MassEM"], 0.5);
        assert!(active.bodies[0].scan.get("FSSSignals").is_none());
        assert_eq!(active.name, "Active");
        let first_scan = normalized_journal_utc("2026-01-03T00:00:00Z");
        assert_eq!(active.first_scan_at, first_scan);
        open(&db)
            .unwrap()
            .execute_batch("DELETE FROM system_history; DELETE FROM settings WHERE key='system_history_version';")
            .unwrap();
        synthetic_import(&db, dir);
        assert_eq!(get_system(&db, "9007199254740993").unwrap().first_scan_at, first_scan);
        let other = get_system(&db, "9007199254740995").unwrap();
        assert_eq!(other.name, "Other");
        assert_eq!(other.bodies[0].scan["Radius"], 4000);
    }

    #[test]
    fn review_deferred_and_replaced_journals_cannot_overwrite_newer_measurements() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        let db = dir.join("synthetic.sqlite3");
        initialize(&db).unwrap();
        let old = dir.join("Journal.01.log");
        fs::create_dir(&old).unwrap();
        let address = 18446744073709551615_u64;
        write_review_journal(
            &dir.join("Journal.02.log"),
            &[
                serde_json::json!({"event":"Location","SystemAddress":address,"StarSystem":"New Name","timestamp":"2026-01-02T00:00:00Z"}),
                serde_json::json!({"event":"Scan","SystemAddress":address,"BodyID":42,"BodyName":"New Body","PlanetClass":"Rocky body","Parents":[{"Star":0}],"Radius":2000,"MeanAnomaly":25,"timestamp":"2026-01-02T00:01:00.2Z"}),
                serde_json::json!({"event":"FSSBodySignals","SystemAddress":address,"BodyID":42,"Signals":[{"Count":5}],"timestamp":"2026-01-02T00:02:00Z"}),
                serde_json::json!({"event":"SAAScanComplete","SystemAddress":address,"BodyID":42,"ProbesUsed":8,"timestamp":"2026-01-02T00:03:00Z"}),
                serde_json::json!({"event":"SAASignalsFound","SystemAddress":address,"BodyID":42,"BodyName":"New Body","Signals":[{"Count":4}],"timestamp":"2026-01-02T00:04:00Z"}),
                serde_json::json!({"event":"ScanOrganic","SystemAddress":address,"Body":42,"Species":"Example","ScanType":"Log","Species_Localised":"New organism","timestamp":"2026-01-02T00:05:00Z"}),
                serde_json::json!({"event":"ScanBaryCentre","SystemAddress":address,"BodyID":43,"BodyName":"Placeholder","timestamp":"2026-01-02T00:06:00Z"}),
            ],
        );
        assert_eq!(synthetic_import(&db, dir).deferred_journal_files, 1);
        fs::remove_dir(&old).unwrap();
        let archived = |radius, mass| {
            [
                serde_json::json!({"event":"Location","SystemAddress":address,"StarSystem":"Old Name","timestamp":"2026-01-01T00:00:00Z"}),
                serde_json::json!({"event":"Scan","SystemAddress":address,"BodyID":42,"BodyName":"Old Body","PlanetClass":"Icy body","Radius":radius,"MassEM":mass,"MeanAnomaly":10,"timestamp":"2026-01-01T00:01:00Z"}),
                serde_json::json!({"event":"FSSBodySignals","SystemAddress":address,"BodyID":42,"Signals":[{"Count":1}],"timestamp":"2026-01-01T00:02:00Z"}),
                serde_json::json!({"event":"SAAScanComplete","SystemAddress":address,"BodyID":42,"ProbesUsed":1,"timestamp":"2026-01-01T00:03:00Z"}),
                serde_json::json!({"event":"SAASignalsFound","SystemAddress":address,"BodyID":42,"BodyName":"New Body","Signals":[{"Count":2}],"timestamp":"2026-01-01T00:04:00Z"}),
                serde_json::json!({"event":"ScanOrganic","SystemAddress":address,"Body":42,"Species":"Example","ScanType":"Log","Species_Localised":"Old organism","timestamp":"2026-01-01T00:05:00Z"}),
                serde_json::json!({"event":"Scan","SystemAddress":address,"BodyID":43,"BodyName":"Physical Body","PlanetClass":"Rocky body","Parents":[{"Star":0}],"Radius":9000,"timestamp":"2026-01-01T00:06:00Z"}),
            ]
        };
        write_review_journal(&old, &archived(1000, 0.5));
        synthetic_import(&db, dir);
        let check = || {
            let snapshot = get_system(&db, &address.to_string()).unwrap();
            let body = &snapshot.bodies[0];
            assert_eq!(body.scan["Radius"], 2000);
            assert_eq!(body.scan["MassEM"], 0.5);
            assert_eq!(body.scan["MeanAnomaly"], 25);
            assert_eq!(body.scan["MeanAnomalyTimestamp"], "2026-01-02T00:01:00.2Z");
            assert_eq!(body.scan["FSSSignals"][0]["Count"], 5);
            assert_eq!(body.scan["MappingProbesUsed"], 8);
            assert_eq!(body.scan["SAAObservations"][0]["Signals"][0]["Count"], 4);
            assert_eq!(body.scan["OrganicObservations"][0]["Species_Localised"], "New organism");
            assert_eq!(body.name, "New Body");
            let physical = snapshot.bodies.iter().find(|body| body.id == 43).unwrap();
            assert_eq!(physical.kind, "Planet");
            assert_eq!(physical.name, "Physical Body");
            assert_eq!(physical.scan["event"], "Scan");
            assert_eq!(snapshot.name, "New Name");
            assert_eq!(
                crate::records::leaderboard_page(&db, "world_radius", "planet", None, false, 0, 5)
                    .unwrap()
                    .entries
                    .iter()
                    .find(|entry| entry.body_id == Some(42))
                    .unwrap()
                    .value,
                2000.0
            );
        };
        check();
        write_review_journal(&old, &archived(200, 0.125));
        assert_eq!(synthetic_import(&db, dir).restarted_journal_files, 1);
        check();
    }

    #[test]
    fn review_sparse_and_fractional_evidence_converges_in_both_import_orders() {
        let event = |time, radius, mass, phase| {
            serde_json::json!({
                "event":"Scan","SystemAddress":37,"BodyID":8,"PlanetClass":"Rocky body",
                "Radius":radius,"MassEM":mass,"MeanAnomaly":phase,"timestamp":time
            })
        };
        let observations = [
            event("2026-01-01T00:00:00Z", Some(1000), Some(3), Some(15)),
            event("2026-01-01T00:00:00.1Z", Some(2000), Some(4), Some(30)),
            event("2026-01-01T00:00:00.2Z", None, Some(5), None),
            event("malformed", Some(5000), Some(9), Some(45)),
            // Same time/evidence: deterministic conflict handling, not file order.
            event("2026-01-01T00:00:00.100000000Z", Some(3000), None, None),
        ];
        let mut results = Vec::new();
        for reverse in [false, true] {
            let root = tempfile::tempdir().unwrap();
            let dir = root.path();
            let db = dir.join("catalog.sqlite3");
            initialize(&db).unwrap();
            for index in if reverse { vec![4, 3, 2, 1, 0] } else { vec![0, 1, 2, 3, 4] } {
                write_review_journal(&dir.join(format!("Journal.{index}.log")), &[observations[index].clone()]);
                synthetic_import(&db, dir);
            }
            let scan = get_system(&db, "37").unwrap().bodies.remove(0).scan;
            assert_eq!(scan["Radius"], 3000);
            assert_eq!(scan["MassEM"], 5);
            assert_eq!(scan["MeanAnomaly"], 30);
            assert_eq!(scan["MeanAnomalyTimestamp"], "2026-01-01T00:00:00.1Z");
            assert_eq!(scan["timestamp"], "2026-01-01T00:00:00.2Z");
            results.push(scan);
        }
        assert_eq!(results[0], results[1]);
    }

    #[test]
    fn review_legacy_adoption_and_undated_phase_keep_provenance_honest() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        let db = dir.join("catalog.sqlite3");
        initialize(&db).unwrap();
        let conn = open(&db).unwrap();
        conn.execute_batch(
            "DROP TABLE body_scan_order; DROP TABLE system_name_order;
             INSERT INTO systems VALUES('55','Legacy Name','2026-01-03T00:00:00Z');
             INSERT INTO systems VALUES('56','Legacy Undated','');
             INSERT INTO systems VALUES('57','Legacy Unpaired','2026-01-03T00:00:00Z');",
        )
        .unwrap();
        conn.execute(
            "INSERT INTO bodies VALUES('55',8,'Legacy Body','Planet',?1)",
            [r#"{"SystemAddress":"55","BodyID":8,"Radius":3000,"timestamp":"2026-01-03T00:00:00Z","MeanAnomaly":30}"#],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO bodies VALUES('56',8,'Undated Body','Planet',?1)",
            [r#"{"SystemAddress":"56","BodyID":8,"Radius":4000}"#],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO bodies VALUES('57',8,'Unpaired Body','Planet',?1)",
            [r#"{"SystemAddress":"57","BodyID":8,"MeanAnomaly":50,"timestamp":"2026-01-03T00:00:00Z"}"#],
        )
        .unwrap();
        drop(conn);
        initialize_existing(&db).unwrap();
        write_review_journal(
            &dir.join("Journal.01.log"),
            &[
                serde_json::json!({"event":"Location","SystemAddress":55,"StarSystem":"Old Name","timestamp":"2026-01-01T00:00:00Z"}),
                serde_json::json!({"event":"Scan","SystemAddress":55,"BodyID":8,"BodyName":"Old Body","Radius":1000,"MassEM":3,"MeanAnomaly":30,"timestamp":"2026-01-01T00:01:00Z"}),
                serde_json::json!({"event":"Scan","SystemAddress":55,"BodyID":8,"timestamp":"2026-01-05T00:00:00Z","SurfaceTemperature":280}),
                serde_json::json!({"event":"Scan","SystemAddress":56,"BodyID":8,"Radius":5000,"MeanAnomaly":40}),
                serde_json::json!({"event":"Scan","SystemAddress":56,"BodyID":8,"Radius":6000,"timestamp":"2026-01-05T00:00:00Z","MassEM":5}),
                serde_json::json!({"event":"Scan","SystemAddress":57,"BodyID":8,"Radius":5000,"timestamp":"2026-01-05T00:00:00Z"}),
            ],
        );
        synthetic_import(&db, dir);
        let legacy = get_system(&db, "55").unwrap();
        assert_eq!(legacy.name, "Legacy Name");
        assert_eq!(legacy.bodies[0].name, "Legacy Body");
        assert_eq!(legacy.bodies[0].scan["Radius"], 3000);
        assert_eq!(legacy.bodies[0].scan["MassEM"], 3);
        assert_eq!(legacy.bodies[0].scan["MeanAnomalyTimestamp"], "2026-01-01T00:01:00Z");
        let undated = get_system(&db, "56").unwrap();
        assert_eq!(undated.bodies[0].scan["Radius"], 4000);
        assert_eq!(undated.bodies[0].scan["MassEM"], 5);
        assert_eq!(undated.bodies[0].scan.get("MeanAnomalyTimestamp"), Some(&Value::Null));
        let unpaired = get_system(&db, "57").unwrap().bodies.remove(0).scan;
        assert_eq!(unpaired["MeanAnomaly"], 50);
        assert_eq!(unpaired.get("MeanAnomalyTimestamp"), Some(&Value::Null));
        initialize_existing(&db).unwrap();
        write_review_journal(
            &dir.join("Journal.02.log"),
            &[
                // Newer than the legacy aggregate, earlier than a later sparse Scan.
                serde_json::json!({"event":"Scan","SystemAddress":55,"BodyID":8,"Radius":4500,"timestamp":"2026-01-04T00:00:00Z"}),
            ],
        );
        synthetic_import(&db, dir);
        let scan = get_system(&db, "55").unwrap().bodies.remove(0).scan;
        assert_eq!(scan["Radius"], 4500);
        assert_eq!(scan["SurfaceTemperature"], 280);
    }

    #[test]
    fn journal_identity_never_crosses_explicit_addresses_or_sessions() {
        let root = tempfile::tempdir().unwrap();
        let journals = root.path();
        let db = journals.join("synthetic.sqlite3");
        initialize(&db).unwrap();
        let first = journals.join("Journal.01.log");
        fs::write(&first, concat!(
            "{\"event\":\"Location\",\"SystemAddress\":9007199254740995,\"StarSystem\":\"Other\",\"timestamp\":\"2026-01-01T00:00:00Z\"}\n",
            "{\"event\":\"FSDJump\",\"SystemAddress\":9007199254740993,\"StarSystem\":\"Active\",\"timestamp\":\"2026-01-01T00:01:00Z\"}\n",
            "{\"event\":\"Scan\",\"SystemAddress\":9007199254740993,\"BodyID\":99,\"PlanetClass\":\"Rocky body\",\"Radius\":2000}\n"
        )).unwrap();
        assert_eq!(synthetic_import(&db, journals).processed_events, 3);
        let mut file = fs::OpenOptions::new().append(true).open(&first).unwrap();
        use std::io::Write;
        file.write_all(
            concat!(
            "{\"event\":\"ScanBaryCentre\",\"SystemAddress\":\"9007199254740995\",\"BodyID\":42}\n",
            "{\"event\":\"Scan\",\"SystemAddress\":\"invalid\",\"BodyID\":99,\"Radius\":1000}\n",
            "{\"event\":\"FSSBodySignals\",\"SystemAddress\":null,\"BodyID\":99,\"Signals\":[{\"Type\":\"wrong\"}]}\n",
            "{\"event\":\"Scan\",\"BodyID\":100,\"PlanetClass\":\"Rocky body\",\"Radius\":5}\n",
            "{\"event\":\"FSDJump\",\"SystemAddress\":-1}\n",
            "{\"event\":\"Scan\",\"BodyID\":101,\"Radius\":8}\n"
        )
            .as_bytes(),
        )
        .unwrap();
        drop(file);
        fs::write(journals.join("Journal.02.log"), b"{\"event\":\"Scan\",\"BodyID\":102,\"Radius\":5}\n").unwrap();
        let result = synthetic_import(&db, journals);
        assert_eq!(result.skipped_journal_records, 5);
        let active = get_system(&db, "9007199254740993").unwrap();
        assert_eq!(active.bodies.iter().map(|body| body.id).collect::<Vec<_>>(), vec![99, 100]);
        assert_eq!(active.bodies[0].scan["Radius"], 2000);
        assert_eq!(active.bodies[0].scan["SystemAddress"], "9007199254740993");
        assert!(active.bodies[0].scan.get("FSSSignals").is_none());
        assert_eq!(get_system(&db, "9007199254740995").unwrap().name, "Other");
    }

    #[test]
    fn replacement_detection_preserves_previous_evidence_and_ingests_new_records() {
        let root = tempfile::tempdir().unwrap();
        let journals = root.path();
        let db = journals.join("synthetic.sqlite3");
        initialize(&db).unwrap();
        let file = journals.join("Journal.01.log");
        let line = |id| format!("{{\"event\":\"Scan\",\"SystemAddress\":17,\"BodyID\":{id},\"Radius\":25}}\n");
        fs::write(&file, line(1)).unwrap();
        assert_eq!(synthetic_import(&db, journals).processed_events, 1);
        // Match length while changing already consumed bytes.
        fs::write(&file, line(2)).unwrap();
        assert_eq!(synthetic_import(&db, journals).restarted_journal_files, 1);
        fs::write(&file, line(3) + &line(4)).unwrap();
        assert_eq!(synthetic_import(&db, journals).restarted_journal_files, 1);
        fs::write(&file, line(5)).unwrap();
        assert_eq!(synthetic_import(&db, journals).restarted_journal_files, 1);
        use std::io::Write;
        fs::OpenOptions::new().append(true).open(&file).unwrap().write_all(line(6).as_bytes()).unwrap();
        let appended = synthetic_import(&db, journals);
        assert_eq!(appended.processed_events, 1);
        assert_eq!(appended.restarted_journal_files, 0);
        assert_eq!(synthetic_import(&db, journals).processed_events, 0);
        assert_eq!(get_system(&db, "17").unwrap().bodies.len(), 6);
    }

    #[test]
    fn oversized_and_malformed_lines_resume_without_blocking_other_files() {
        let root = tempfile::tempdir().unwrap();
        let journals = root.path();
        let db = journals.join("synthetic.sqlite3");
        initialize(&db).unwrap();
        let oversized = journals.join("Journal.01.log");
        let mut bytes = vec![b'x'; 1024 * 1024 + 5];
        bytes.extend_from_slice(b"\nmalformed\n");
        bytes.resize(2 * 1024 * 1024 + 20, b'x'); // oversized unfinished record
        fs::write(&oversized, bytes).unwrap();
        fs::create_dir(journals.join("Journal.unavailable.log")).unwrap();
        fs::write(journals.join("Journal.02.log"), b"{\"event\":\"Location\",\"SystemAddress\":17}\n").unwrap();
        let initial = synthetic_import(&db, journals);
        assert_eq!(initial.skipped_journal_records, 3);
        assert_eq!(initial.deferred_journal_files, 1);
        assert_eq!(initial.processed_events, 1);
        assert_eq!(synthetic_import(&db, journals).skipped_journal_records, 0);
        use std::io::Write;
        fs::OpenOptions::new()
            .append(true)
            .open(&oversized)
            .unwrap()
            .write_all(b"endpoint\n{\"event\":\"Scan\",\"SystemAddress\":17,\"BodyID\":42,\"Radius\":6}\n")
            .unwrap();
        let completed = synthetic_import(&db, journals);
        assert_eq!(completed.processed_events, 1);
        assert_eq!(completed.skipped_journal_records, 0);
        assert_eq!(get_system(&db, "17").unwrap().bodies[0].id, 42);
    }

    #[test]
    fn archival_replay_retries_unavailable_file_without_blocking_live_import() {
        let root = tempfile::tempdir().unwrap();
        let db = root.path().join("catalog.sqlite3");
        let archived = root.path().join("Journal.archived.log");
        let backup = root.path().join("archived-copy");
        initialize(&db).unwrap();
        fs::write(&archived,
            b"{\"event\":\"Location\",\"SystemAddress\":22,\"timestamp\":\"2026-01-01T00:00:00Z\",\"StarPos\":[1,2,3]}\n").unwrap();
        synthetic_import(&db, root.path());
        let connection = open(&db).unwrap();
        connection
            .execute_batch(
                "DELETE FROM settings WHERE key IN ('system_history_version','galactic_coordinate_version');
             DELETE FROM system_history; DELETE FROM system_coordinates;",
            )
            .unwrap();
        fs::rename(&archived, &backup).unwrap();
        fs::create_dir(&archived).unwrap();
        fs::write(root.path().join("Journal.next.log"), b"{\"event\":\"Location\",\"SystemAddress\":23}\n").unwrap();
        let report = synthetic_import(&db, root.path());
        assert_eq!(report.processed_events, 1);
        assert_eq!(report.deferred_journal_files, 1);
        assert!(get_setting(&db, "system_history_version").unwrap().is_none());
        assert!(get_system(&db, "22").unwrap().galactic_position.is_none());
        fs::remove_dir(&archived).unwrap();
        fs::rename(backup, archived).unwrap();
        synthetic_import(&db, root.path());
        let snapshot = get_system(&db, "22").unwrap();
        assert!(snapshot.galactic_position.is_some());
        assert!(snapshot.last_visited_at.is_some());
    }

    #[test]
    fn legacy_cursor_gets_identity_without_reapplying_old_measurements() {
        let root = tempfile::tempdir().unwrap();
        let journals = root.path();
        let db = journals.join("synthetic.sqlite3");
        initialize(&db).unwrap();
        let file = journals.join("Journal.01.log");
        let start = b"{\"event\":\"Location\",\"SystemAddress\":42,\"StarSystem\":\"Local\"}\n";
        fs::write(&file, start).unwrap();
        synthetic_import(&db, journals);
        let mut connection = open(&db).unwrap();
        connection.execute("DROP TABLE journal_checkpoints", []).unwrap();
        initialize_existing(&db).unwrap();
        use std::io::Write;
        fs::OpenOptions::new()
            .append(true)
            .open(file)
            .unwrap()
            .write_all(b"{\"event\":\"Scan\",\"BodyID\":8,\"Radius\":100}\n")
            .unwrap();
        let result = synthetic_import(&db, journals);
        assert_eq!(result.processed_events, 1);
        assert_eq!(get_system(&db, "42").unwrap().bodies[0].scan["Radius"], 100);
        // Ordinary DB failures roll back both successful file writes and cursors.
        let tx = connection.transaction().unwrap();
        tx.execute_batch("CREATE TRIGGER fake_failure BEFORE INSERT ON cursors BEGIN SELECT RAISE(ABORT, 'synthetic rollback'); END;").unwrap();
        tx.commit().unwrap();
        fs::write(journals.join("Journal.02.log"), b"{\"event\":\"Location\",\"SystemAddress\":31}\n").unwrap();
        assert!(import_journals_with_progress(&db, journals, &mut |_| {}).is_err());
        assert!(get_system(&db, "31").is_err());
        connection.execute("DROP TRIGGER fake_failure", []).unwrap();
        assert_eq!(synthetic_import(&db, journals).processed_events, 1);
        assert_eq!(get_system(&db, "31").unwrap().address, "31");
    }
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
        ContentsFilter {
            discovery_thresholds: Overrides::default(),
            groups: groups.iter().map(|g| g.iter().map(|v| v.to_string()).collect()).collect(),
            match_all,
            same_body: false,
        }
    }
    fn addresses(page: &SystemSearchPage) -> Vec<String> {
        let mut found: Vec<String> = page.items.iter().map(|item| item.address.clone()).collect();
        found.sort();
        found
    }

    #[test]
    fn same_body_requires_every_group_on_one_exact_body_and_explains_only_that_body() {
        let (root, dir, db) = temp_journal_root("same-body");
        initialize(&db).unwrap();
        let both = "18446744073709551590";
        let split = "18446744073709551591";
        let cold = |temperature, landable| {
            serde_json::json!({"event":"Scan","PlanetClass":"Rocky body",
            "Radius":200000,"SurfaceTemperature":temperature,"Landable":landable})
        };
        seed(
            &db,
            both,
            "Together",
            "",
            &[(1, "Together 1", "Planet", cold(25, true)), (2, "Together 2", "Planet", cold(25, false))],
        );
        seed(
            &db,
            split,
            "Split",
            "",
            &[(1, "Split 1", "Planet", cold(25, false)), (2, "Split 2", "Planet", cold(100, true))],
        );
        synthetic_import(&db, &dir);
        let mut query = filter(&[&["discovery:cold", "discovery:tiny"], &["landable:true"], &["discovery:cold"]], true);
        query.discovery_thresholds = serde_json::from_str(r#"{"cold":30}"#).unwrap();
        assert_eq!(addresses(&search_systems(&db, "", 0, 10, &query).unwrap()), [both, split]);
        query.same_body = true;
        let page = search_systems(&db, "", 0, 1, &query).unwrap();
        assert_eq!(addresses(&page), [both]);
        assert_eq!(page.items[0].match_count, Some(3), "two alternatives and one landability facet");
        assert!(page.items[0].matches.iter().all(|hit| hit.body_id == 1));
        assert_eq!(search_systems(&db, "", 1, 1, &query).unwrap().total, 1, "total beyond the final row");
        assert_eq!(search_systems(&db, "Split", 0, 1, &query).unwrap().total, 0);
        // A system aggregate has a stored contributor anchor for ordinary searches.
        open(&db)
            .unwrap()
            .execute("INSERT INTO body_facets VALUES(?1,1,?2)", params![both, crate::discovery::FSD_SYSTEM_FACET])
            .unwrap();
        query.groups.push(vec![crate::discovery::FSD_SYSTEM_FACET.to_owned()]);
        assert_eq!(search_systems(&db, "", 0, 10, &query).unwrap().total, 0);
        query.same_body = false;
        assert_eq!(search_systems(&db, "", 0, 10, &query).unwrap().total, 1);
        query.match_all = false;
        assert_eq!(search_systems(&db, "", 0, 10, &query).unwrap().total, 2);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn synthetic_journal_preserves_positive_pairs_and_a_sampled_eclipse_through_ipc() {
        let (root, dir, db) = temp_journal_root("modeled-positive");
        initialize(&db).unwrap();
        fs::write(
            dir.join("Journal.2026-12-04T010000.01.log"),
            include_str!("../../tests/fixtures/discovery-modeled-positive.jsonl"),
        )
        .unwrap();
        synthetic_import(&db, &dir);
        for (address, facet, metric, value) in [
            ("18446744073709551560", "discovery:rel_contact_binary", "Minimum centre separation", 2000.0),
            ("18446744073709551561", "discovery:rel_trojan", "Aligned-epoch longitude separation", 60.0),
        ] {
            let page = search_systems(&db, "", 0, 10, &filter(&[&[facet]], true)).unwrap();
            assert_eq!(addresses(&page), [address]);
            let bodies: Vec<_> = get_system_discoveries(&db, address, &Overrides::default())
                .unwrap()
                .into_iter()
                .filter(|hit| hit.facet == facet)
                .collect();
            assert_eq!(bodies.iter().map(|hit| hit.body_id).collect::<Vec<_>>(), [1, 2]);
            for hit in bodies {
                assert_eq!(hit.evidence[0].pair, Some([1, 2]));
                let measurement = hit.evidence[0].measurements.iter().find(|row| row.label == metric).unwrap();
                assert!((measurement.value - value).abs() < 1e-10);
            }
        }
        let address = "18446744073709551562";
        let snapshot = get_system(&db, address).unwrap();
        let fixtures = get_system_discoveries(&db, address, &Overrides::default()).unwrap();
        let eclipse = fixtures.iter().find(|hit| hit.facet == "discovery:rel_multistar_eclipse").unwrap();
        assert!(snapshot.discovery_matches.iter().any(|hit| hit.body_id == 2 && hit.facet == eclipse.facet));
        let sample = eclipse.evidence[0].eclipse.as_ref().unwrap();
        assert_eq!(sample.observer_id, 2);
        assert_eq!(sample.star_ids, [0, 1]);
        assert_eq!(sample.utc_ms, 1796349600123);
        assert_eq!(sample.overlaps.len(), 1);
        let overlap = &sample.overlaps[0];
        assert_eq!((overlap.source_id, overlap.occluder_id), (0, 1));
        assert!(overlap.separation_rad < 1e-10);
        assert!((overlap.source_radius_rad - 0.1_f64.asin()).abs() < 1e-12);
        assert!((overlap.occluder_radius_rad - (4.0_f64 / 60.0).asin()).abs() < 1e-12);
        let encoded = serde_json::to_value(fixtures).unwrap();
        assert!(encoded.as_array().unwrap().iter().any(|hit| hit["evidence"][0]["eclipse"]["observerId"] == 2));
        let correction = concat!(
            r#"{"timestamp":"2026-12-04T02:01:00Z","event":"Scan","SystemAddress":18446744073709551562,"BodyID":2,"BodyName":"Synthetic Eclipse Sample Observer","Parents":[{"Star":99}]}"#,
            "\n",
        );
        let mut journal =
            fs::OpenOptions::new().append(true).open(dir.join("Journal.2026-12-04T010000.01.log")).unwrap();
        use std::io::Write as _;
        journal.write_all(correction.as_bytes()).unwrap();
        drop(journal);
        synthetic_import(&db, &dir);
        assert!(!get_system_discoveries(&db, address, &Overrides::default())
            .unwrap()
            .iter()
            .any(|hit| hit.facet == "discovery:rel_multistar_eclipse"));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn configured_discoveries_backfill_and_follow_live_corrections_without_changing_ranks() {
        let (root, dir, db) = temp_journal_root("configured-discoveries");
        initialize(&db).unwrap();
        let old = "18446744073709551613";
        let new = "18446744073709551615";
        let journal = dir.join("Journal.2026-12-03T010000.01.log");
        let historical = concat!(
            r#"{"timestamp":"2026-12-03T01:00:00Z","event":"Location","StarSystem":"Historical","SystemAddress":18446744073709551613}"#,
            "\n",
            r#"{"timestamp":"2026-12-03T01:01:00Z","event":"Scan","SystemAddress":18446744073709551613,"BodyID":1,"BodyName":"Historical 1","PlanetClass":"Rocky body","Radius":325000,"Landable":true,"SurfaceTemperature":25}"#,
            "\n",
            r#"{"timestamp":"2026-12-03T01:02:00Z","event":"Scan","SystemAddress":18446744073709551613,"BodyID":2,"BodyName":"Historical 2","PlanetClass":"Rocky body","Radius":250000,"Landable":false,"SurfaceTemperature":30}"#,
            "\n",
        );
        fs::write(&journal, historical).unwrap();
        synthetic_import(&db, &dir);
        let cold = "discovery:cold";
        let base = filter(&[&[cold]], true);
        let mut custom = base.clone();
        custom.discovery_thresholds = serde_json::from_str(r#"{"cold":30,"largeLandable":200}"#).unwrap();
        assert_eq!(search_systems(&db, "", 0, 10, &base).unwrap().total, 0);
        let ranks = || {
            serde_json::to_value(
                crate::records::leaderboard_page(&db, "world_temperature", "all", None, false, 0, 10).unwrap(),
            )
            .unwrap()
        };
        let before = ranks();
        open(&db)
            .unwrap()
            .execute_batch(
                "UPDATE settings SET value='0' WHERE key='discovery_measurement_version';
             DELETE FROM discovery_measurements;",
            )
            .unwrap();
        assert!(search_systems(&db, "", 0, 10, &custom).is_err());

        // Simulated interrupted upgrade: version and measurements roll back together.
        {
            let mut conn = open(&db).unwrap();
            let tx = conn.transaction().unwrap();
            assert!(crate::discovery::backfill_measurements(&tx, &mut |_| {}).unwrap());
        }
        assert!(search_systems(&db, "", 0, 10, &custom).is_err());

        let mut progress = Vec::new();
        let imported = import_journals_with_progress(&db, &dir, &mut |step| {
            if step.phase == "Indexing exploration discoveries" {
                progress.push((step.completed, step.total));
            }
        })
        .unwrap();
        assert!(imported.discovery_index_rebuilt);
        assert_eq!(imported.processed_events, 0);
        assert_eq!(progress, vec![(0, Some(1)), (1, Some(1))]);
        assert_eq!(ranks(), before);
        initialize(&db).unwrap();
        assert!(!synthetic_import(&db, &dir).discovery_index_rebuilt);

        let historical_page = search_systems(&db, "", 0, 10, &custom).unwrap();
        assert_eq!(addresses(&historical_page), [old]);
        assert_eq!(historical_page.items[0].match_count, Some(1), "cold cutoff is strict");
        let evidence = get_system_discoveries(&db, old, &custom.discovery_thresholds).unwrap();
        assert!(evidence.iter().any(|hit| hit.body_id == 1 && hit.facet == "discovery:large_landable"));
        assert!(!evidence.iter().any(|hit| hit.body_id == 2 && hit.facet == "discovery:large_landable"));
        assert_eq!(evidence.iter().filter(|hit| hit.facet == cold).count(), 1);
        assert_eq!(
            evidence.iter().find(|hit| hit.facet == cold).unwrap().body_id,
            historical_page.items[0].matches[0].body_id
        );

        let appended = concat!(
            r#"{"timestamp":"2026-12-03T01:03:00Z","event":"Location","StarSystem":"Live","SystemAddress":18446744073709551615}"#,
            "\n",
            r#"{"timestamp":"2026-12-03T01:04:00Z","event":"Scan","SystemAddress":18446744073709551615,"BodyID":1,"BodyName":"Live 1","PlanetClass":"Rocky body","Radius":325000,"Landable":true,"SurfaceTemperature":25}"#,
            "\n",
        );
        fs::write(&journal, format!("{historical}{appended}")).unwrap();
        assert_eq!(synthetic_import(&db, &dir).processed_events, 2);
        assert_eq!(addresses(&search_systems(&db, "", 0, 10, &custom).unwrap()), [old, new]);
        assert_eq!(
            evidence.iter().filter(|hit| hit.body_id == 1).map(|hit| &hit.facet).collect::<Vec<_>>(),
            get_system_discoveries(&db, new, &custom.discovery_thresholds)
                .unwrap()
                .iter()
                .map(|hit| &hit.facet)
                .collect::<Vec<_>>()
        );
        let correction = concat!(
            r#"{"timestamp":"2026-12-03T01:05:00Z","event":"Scan","SystemAddress":18446744073709551615,"BodyID":1,"BodyName":"Live 1","PlanetClass":"Rocky body","Landable":false,"SurfaceTemperature":30}"#,
            "\n",
        );
        fs::write(&journal, format!("{historical}{appended}{correction}")).unwrap();
        synthetic_import(&db, &dir);
        assert_eq!(addresses(&search_systems(&db, "", 0, 10, &custom).unwrap()), [old]);
        assert!(crate::discovery_criteria::default_index_differences(&open(&db).unwrap()).is_empty());
        for invalid in [r#"{"cold":0}"#, r#"{"cold":1001}"#, r#"{"unknown":20}"#] {
            custom.discovery_thresholds = serde_json::from_str(invalid).unwrap();
            assert!(search_systems(&db, "", 0, 10, &custom).is_err());
            assert!(get_system_discoveries(&db, old, &custom.discovery_thresholds).is_err());
        }
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn advanced_discoveries_follow_historical_and_live_site_and_material_evidence() {
        let (root, dir, db) = temp_journal_root("advanced-discoveries");
        initialize(&db).unwrap();
        let journal = dir.join("Journal.2026-12-03T010000.01.log");
        let address = "18446744073709551610";
        let initial = concat!(
            r#"{"timestamp":"2026-12-03T01:00:00Z","event":"Location","StarSystem":"Discovery C","SystemAddress":18446744073709551610}"#,
            "\n",
            r#"{"timestamp":"2026-12-03T01:01:00Z","event":"FSSBodySignals","SystemAddress":18446744073709551610,"BodyID":1,"BodyName":"Discovery C 1","Signals":[{"Type":"$SAA_SignalType_Guardian;","Count":1}]}"#,
            "\n",
            r#"{"timestamp":"2026-12-03T01:02:00Z","event":"Scan","SystemAddress":18446744073709551610,"BodyID":1,"BodyName":"Discovery C 1","PlanetClass":"Rocky body","Radius":1000,"Landable":true,"Materials":{"carbon":1,"vanadium":1,"germanium":1,"cadmium":1}}"#,
            "\n",
        );
        let appended = concat!(
            r#"{"timestamp":"2026-12-03T01:03:00Z","event":"Scan","SystemAddress":18446744073709551610,"BodyID":2,"BodyName":"Discovery C 2","PlanetClass":"Rocky body","Radius":1000,"Landable":true,"Materials":[{"Name":"niobium","Percent":1},{"Name":"arsenic","Percent":1},{"Name":"yttrium","Percent":1},{"Name":"polonium","Percent":1}]}"#,
            "\n",
        );
        let correction = concat!(
            r#"{"timestamp":"2026-12-03T01:04:00Z","event":"Scan","SystemAddress":18446744073709551610,"BodyID":2,"BodyName":"Discovery C 2","PlanetClass":"Rocky body","Landable":false}"#,
            "\n",
        );
        let guardian = filter(&[&["discovery:rel_guardian_site"]], true);
        let materials = filter(&[&["discovery:rel_full_fsd_materials"]], true);
        fs::write(&journal, initial).unwrap();
        synthetic_import(&db, &dir);
        assert_eq!(search_systems(&db, "", 0, 60, &guardian).unwrap().total, 1);
        assert_eq!(search_systems(&db, "", 0, 60, &materials).unwrap().total, 0);
        fs::write(&journal, format!("{initial}{appended}")).unwrap();
        synthetic_import(&db, &dir);
        assert_eq!(search_systems(&db, "", 0, 60, &materials).unwrap().total, 1);
        let snapshot = get_system(&db, address).unwrap();
        assert!(snapshot.discovery_matches.iter().any(|m| m.body_id == 1 && m.facet == "discovery:rel_guardian_site"));
        assert!(snapshot
            .discovery_matches
            .iter()
            .any(|m| m.body_id == 1 && m.facet == "discovery:rel_full_fsd_materials"));
        // Simulate a pre-C index: rebuild from cached scan/observation data.
        open(&db).unwrap().execute_batch(
            "UPDATE settings SET value='3' WHERE key='discovery_relationship_version';
             DELETE FROM body_facets WHERE facet IN ('discovery:rel_guardian_site','discovery:rel_full_fsd_materials');",
        ).unwrap();
        initialize(&db).unwrap();
        assert_eq!(search_systems(&db, "", 0, 60, &guardian).unwrap().total, 1);
        assert_eq!(search_systems(&db, "", 0, 60, &materials).unwrap().total, 1);
        fs::write(&journal, format!("{initial}{appended}{correction}")).unwrap();
        synthetic_import(&db, &dir);
        assert_eq!(search_systems(&db, "", 0, 60, &materials).unwrap().total, 0);
        assert_eq!(search_systems(&db, "", 0, 60, &guardian).unwrap().total, 1);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn relationship_facets_refresh_after_late_parent_scan_and_rescan() {
        let (root, dir, db) = temp_journal_root("relationships-live");
        initialize(&db).unwrap();
        let journal = dir.join("Journal.2026-12-03T010000.01.log");
        let address = "18446744073709551610";
        let initial = concat!(
            r#"{"timestamp":"2026-12-03T01:00:00Z","event":"Location","StarSystem":"Discovery B","SystemAddress":18446744073709551610}"#,
            "\n",
            r#"{"timestamp":"2026-12-03T01:01:00Z","event":"Scan","SystemAddress":18446744073709551610,"BodyID":2,"BodyName":"Discovery B 1 a","PlanetClass":"Rocky body","Radius":100,"SemiMajorAxis":2200,"Eccentricity":0,"Parents":[{"Planet":1}]}"#,
            "\n",
        );
        let parent = concat!(
            r#"{"timestamp":"2026-12-03T01:02:00Z","event":"Scan","SystemAddress":18446744073709551610,"BodyID":1,"BodyName":"Discovery B 1","PlanetClass":"Rocky body","Radius":1000,"Rings":[{"Name":"Discovery B 1 A Ring","InnerRad":1700,"OuterRad":2000}]}"#,
            "\n",
        );
        let rescan = concat!(
            r#"{"timestamp":"2026-12-03T01:03:00Z","event":"Scan","SystemAddress":18446744073709551610,"BodyID":1,"BodyName":"Discovery B 1","PlanetClass":"Rocky body","Rings":[]}"#,
            "\n",
        );
        let query = filter(&[&["discovery:rel_close_ring"]], true);
        fs::write(&journal, initial).unwrap();
        synthetic_import(&db, &dir);
        assert_eq!(search_systems(&db, "", 0, 60, &query).unwrap().total, 0);
        fs::write(&journal, format!("{initial}{parent}")).unwrap();
        synthetic_import(&db, &dir);
        assert_eq!(addresses(&search_systems(&db, "", 0, 60, &query).unwrap()), vec![address.to_string()]);
        let snapshot = get_system(&db, address).unwrap();
        assert!(snapshot.discovery_matches.iter().any(|m| m.body_id == 2 && m.facet == "discovery:rel_close_ring"));
        initialize(&db).unwrap();
        assert_eq!(search_systems(&db, "", 0, 60, &query).unwrap().total, 1);
        fs::write(&journal, format!("{initial}{parent}{rescan}")).unwrap();
        synthetic_import(&db, &dir);
        assert_eq!(search_systems(&db, "", 0, 60, &query).unwrap().total, 0);
        assert!(facets_of(&db, address, 2).iter().any(|f| f == "discovery:tiny"));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn discovery_facets_validate_boundaries_and_follow_updates() {
        let db = temp_db("discovery-facets");
        initialize(&db).unwrap();
        let address = "18446744073709551610";
        seed(
            &db,
            address,
            "Discovery",
            "2026-12-03T01",
            &[
                (
                    1,
                    "Discovery 1",
                    "Planet",
                    serde_json::json!({
                        "event":"Scan","timestamp":"2026-12-03T01:00:00Z",
                        "PlanetClass":"Rocky body","Landable":true,"Radius":15000000,
                        "SurfaceGravity":29.41995,"SurfaceTemperature":19.99,"Eccentricity":0.8,
                        "TidalLock":false,"RotationPeriod":-28800,"OrbitalPeriod":28800,
                        "OrbitalInclination":120,"AxialTilt":1.2,
                        "Rings":[{"Name":"Discovery 1 A Ring","InnerRad":20000000,"OuterRad":95000000},
                                 {"Name":"Discovery 1 B Ring","InnerRad":100000000,"OuterRad":101500000}]
                    }),
                ),
                (
                    2,
                    "Discovery 2",
                    "Planet",
                    serde_json::json!({
                        "event":"Scan","Radius":300000,"SurfaceTemperature":20,
                        "Eccentricity":1,"Landable":"true","RotationPeriod":100,
                        "Rings":[1,"bad",null,{"Name":"Discovery 2 A Belt","InnerRad":1,"OuterRad":10000000}]
                    }),
                ),
                (
                    3,
                    "Discovery A",
                    "Star",
                    serde_json::json!({
                        "event":"Scan","StarType":"G","Rings":[{"Name":"Discovery A A Belt"}]
                    }),
                ),
            ],
        );
        let first = facets_of(&db, address, 1);
        for id in [
            "wide_ring",
            "cold",
            "eccentric",
            "large_landable",
            "high_g_landable",
            "eccentric_landable",
            "rapid_rotation",
            "ringed_landable",
            "taylor_ring",
            "fast_orbit",
            "extreme_tilt",
            "retrograde",
        ] {
            assert!(first.contains(&format!("discovery:{id}")), "{id}: {first:?}");
        }
        let second = facets_of(&db, address, 2);
        assert_eq!(
            second.iter().filter(|f| f.starts_with("discovery:")).map(String::as_str).collect::<Vec<_>>(),
            vec!["discovery:tiny"]
        );
        assert!(!facets_of(&db, address, 3).iter().any(|f| f == "discovery:ringed_star"));
        let snapshot = get_system(&db, address).unwrap();
        assert!(snapshot.discovery_matches.iter().any(|m| m.body_id == 1 && m.facet == "discovery:cold"));
        seed(
            &db,
            address,
            "Discovery",
            "2026-12-03T02",
            &[(
                1,
                "Discovery 1",
                "Planet",
                serde_json::json!({
                    "event":"Scan","timestamp":"2026-12-03T02:00:00Z",
                    "SurfaceTemperature":20,"TidalLock":true,"Rings":[]
                }),
            )],
        );
        let updated = facets_of(&db, address, 1);
        assert!(!updated.iter().any(|f| f == "discovery:cold"));
        assert!(!updated.iter().any(|f| f == "discovery:rapid_rotation"));
        assert!(!updated.iter().any(|f| f == "discovery:wide_ring"));
        assert!(updated.iter().any(|f| f == "discovery:high_g_landable"));
        let _ = std::fs::remove_file(db);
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
                serde_json::json!({"timestamp": "2026-11-19T02:00:00Z", "PlanetClass": "Water world",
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
                serde_json::json!({"timestamp": "2026-11-19T04:00:00Z", "PlanetClass": "Earthlike body",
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
        let mut progress = Vec::new();
        initialize_existing_with_progress(&db, &mut |event| progress.push(event)).unwrap();
        assert!(progress.iter().any(|event| event.phase == "Rebuilding body classifications" && event.upgrading));
        let measured: Vec<_> = progress.iter().filter_map(|event| event.completed.zip(event.total)).collect();
        assert_eq!(measured, [(0, 1), (1, 1)]);
        assert_eq!(progress.last().unwrap().phase, "Finalizing catalog preparation");
        assert_eq!(get_setting(&db, "body_facet_version").unwrap().as_deref(), Some(BODY_FACET_VERSION));
        assert_eq!(facets_of(&db, "9007199254740993", 1), ["star:WC"]);
        assert_eq!(facets_of(&db, "9007199254740993", 2), ["planet:ammoniaworld"]);
        assert!(facets_of(&db, "9007199254740993", 3).is_empty(), "malformed JSON yields no facet");
        // Idempotent: a second start neither duplicates nor loses facets,
        // and does not claim an upgrade or report work that did not occur.
        progress.clear();
        initialize_existing_with_progress(&db, &mut |event| progress.push(event)).unwrap();
        assert!(progress.iter().all(|event| !event.upgrading && event.total.is_none()));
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
        let source = std::env::var("ORBITOGRAPHER_BENCH_DB").expect("Set ORBITOGRAPHER_BENCH_DB to an isolated copy");
        let (root, journals, db) = temp_journal_root("facets-bench");
        std::fs::copy(&source, &db).unwrap();
        let started = std::time::Instant::now();
        initialize(&db).unwrap();
        println!("backfill/initialize: {:?}", started.elapsed());
        let started = std::time::Instant::now();
        initialize(&db).unwrap();
        println!("second initialize: {:?}", started.elapsed());
        let baseline = |db: &Path| {
            let conn = open(db).unwrap();
            let mut stmt = conn
                .prepare(
                    "SELECT facet,COUNT(*) FROM body_facets WHERE facet LIKE 'discovery:%'
                                         GROUP BY facet ORDER BY facet",
                )
                .unwrap();
            let rows = stmt.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))).unwrap();
            rows.collect::<rusqlite::Result<Vec<_>>>().unwrap()
        };
        let previous = baseline(&db);
        let started = std::time::Instant::now();
        let migrated = synthetic_import(&db, &journals);
        println!(
            "discovery measurements backfill: {:?} (rebuilt {})",
            started.elapsed(),
            migrated.discovery_index_rebuilt
        );
        let started = std::time::Instant::now();
        assert!(!synthetic_import(&db, &journals).discovery_index_rebuilt);
        println!("repeat empty-journal refresh: {:?}", started.elapsed());
        let conn = open(&db).unwrap();
        assert_eq!(previous, baseline(&db), "migration preserves all default facet counts");
        let differences = crate::discovery_criteria::default_index_differences(&conn);
        assert!(differences.is_empty(), "default facet body identity parity: {differences:?}");
        let measurements: i64 =
            conn.query_row("SELECT COUNT(*) FROM discovery_measurements", [], |row| row.get(0)).unwrap();
        println!("discovery measurements: {measurements}; all configured defaults match cached body facets");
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
        for facet in [
            "discovery:wide_ring",
            "discovery:tiny",
            "discovery:rel_close_parent",
            "discovery:rel_close_ring",
            "discovery:rel_close_belt",
            "discovery:rel_close_binary",
            "discovery:rel_contact_binary",
            "discovery:rel_equal_binary",
            "discovery:rel_inclined_landable",
            "discovery:rel_shepherd",
            "discovery:rel_nested_moon",
            "discovery:rel_landable_parent",
            "discovery:rel_uncommon_secondary",
            "discovery:rel_trojan",
            "discovery:rel_guardian_site",
            "discovery:rel_hot_jupiter",
            "discovery:rel_multistar_eclipse",
            "discovery:rel_full_fsd_materials",
            "discovery:rel_temperature_variation",
        ] {
            let contents = filter(&[&[facet]], true);
            let started = std::time::Instant::now();
            let page = search_systems(&db, "", 0, 60, &contents).unwrap();
            let first = started.elapsed();
            let started = std::time::Instant::now();
            let _ = search_systems(&db, "", 60, 60, &contents).unwrap();
            println!("{facet}: total {} first page {:?} second page {:?}", page.total, first, started.elapsed());
        }
        for (label, groups, match_all, overrides) in [
            ("colder than 30 K", &[["discovery:cold"].as_slice()][..], true, r#"{"cold":30}"#),
            ("broader ring clearance", &[["discovery:rel_close_ring"].as_slice()][..], true, r#"{"closeRing":30}"#),
            ("broad radius", &[["discovery:tiny"].as_slice()][..], true, r#"{"tiny":10000}"#),
            (
                "ring or small body",
                &[["discovery:rel_close_ring"].as_slice(), ["discovery:tiny"].as_slice()][..],
                false,
                r#"{"closeRing":30,"tiny":800}"#,
            ),
            (
                "multiple hot giant bounds",
                &[["discovery:rel_hot_jupiter"].as_slice()][..],
                true,
                r#"{"hotTemperature":800,"hotAxis":0.2,"hotPeriod":30}"#,
            ),
        ] {
            let mut contents = filter(groups, match_all);
            contents.discovery_thresholds = serde_json::from_str(overrides).unwrap();
            let started = std::time::Instant::now();
            let page = search_systems(&db, "", 0, 60, &contents).unwrap();
            let first = started.elapsed();
            let started = std::time::Instant::now();
            let _ = search_systems(&db, "", 60, 60, &contents).unwrap();
            println!("custom {label}: total {} first page {:?} second page {:?}", page.total, first, started.elapsed());
            if let Some(system) = page.items.first() {
                let started = std::time::Instant::now();
                let matches = get_system_discoveries(&db, &system.address, &contents.discovery_thresholds).unwrap();
                assert!(system.matches.iter().all(|hit| matches
                    .iter()
                    .any(|observed| observed.facet == hit.facet && observed.body_id == hit.body_id)));
                println!("custom {label} one-system discovery read: {:?}", started.elapsed());
            }
        }
        for (label, groups, override_json) in [
            ("cold and landable", &[["discovery:cold"].as_slice(), ["landable:true"].as_slice()][..], r#"{"cold":30}"#),
            (
                "broad radius and landable",
                &[["discovery:tiny"].as_slice(), ["landable:true"].as_slice()][..],
                r#"{"tiny":10000}"#,
            ),
            (
                "legacy size and chemistry",
                &[["landable:true"].as_slice(), ["planet:rockybody"].as_slice()][..],
                r#"{}"#,
            ),
        ] {
            let mut query = filter(groups, true);
            query.discovery_thresholds = serde_json::from_str(override_json).unwrap();
            let system_total = search_systems(&db, "", 0, 60, &query).unwrap().total;
            query.same_body = true;
            let started = std::time::Instant::now();
            let page = search_systems(&db, "", 0, 60, &query).unwrap();
            let first = started.elapsed();
            let started = std::time::Instant::now();
            let next = search_systems(&db, "", 60, 60, &query).unwrap();
            assert!(page.total <= system_total);
            assert_eq!(next.total, page.total);
            println!(
                "same body {label}: total {} vs system-wide {system_total}, first {first:?}, second {:?}",
                page.total,
                started.elapsed()
            );
        }
        let dense: String = conn
            .query_row(
                "SELECT system_address FROM bodies GROUP BY system_address ORDER BY COUNT(*) DESC LIMIT 1",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let eclipse: String = conn
            .query_row(
                "SELECT system_address FROM body_facets WHERE facet='discovery:rel_multistar_eclipse'
             GROUP BY system_address ORDER BY COUNT(*) DESC LIMIT 1",
                [],
                |row| row.get(0),
            )
            .unwrap();
        for (label, address) in [("densest catalog system", dense), ("most eclipse matches", eclipse)] {
            let started = std::time::Instant::now();
            let detailed = get_system_discoveries(&db, &address, &Overrides::default()).unwrap();
            let elapsed = started.elapsed();
            assert!(detailed.iter().all(|hit| !hit.evidence.is_empty()), "missing evidence in {label}");
            println!(
                "detailed {label}: {} matches, {} JSON bytes in {elapsed:?}",
                detailed.len(),
                serde_json::to_vec(&detailed).unwrap().len()
            );
        }
        drop(conn);
        // Test owns a uniquely named temporary directory and these specific files.
        let _ = fs::remove_file(db);
        let _ = fs::remove_dir(journals);
        let _ = fs::remove_dir(root);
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
    fn fss_body_counts_are_recorded_newest_first_with_sticky_all_found() {
        let (root, journal_dir, db) = temp_journal_root("body-counts");
        initialize(&db).unwrap();
        put_setting(&db, "journal_directory", &journal_dir.to_string_lossy()).unwrap();
        let big = "18446744073709551610";
        let events = [
            r#"{"timestamp":"2026-12-13T23:13:52Z","event":"FSDJump","StarSystem":"Preae Chraei NA-A d16","SystemAddress":558840683651,"StarPos":[1,2,3]}"#,
            r#"{"timestamp":"2026-12-13T23:13:58Z","event":"FSSDiscoveryScan","Progress":0.4,"BodyCount":10,"NonBodyCount":3,"SystemName":"Preae Chraei NA-A d16","SystemAddress":558840683651}"#,
            r#"{"timestamp":"2026-12-13T23:15:56Z","event":"FSSAllBodiesFound","SystemName":"Preae Chraei NA-A d16","SystemAddress":558840683651,"Count":10}"#,
            // Older honk (another file order), a bad count and a 64-bit address.
            r#"{"timestamp":"2026-12-01T00:00:00Z","event":"FSSDiscoveryScan","BodyCount":7,"SystemAddress":558840683651}"#,
            r#"{"timestamp":"2026-12-14T00:00:00Z","event":"FSSDiscoveryScan","BodyCount":"many","SystemAddress":558840683651}"#,
            r#"{"timestamp":"2026-12-14T00:01:00Z","event":"FSSDiscoveryScan","BodyCount":4,"SystemAddress":18446744073709551610}"#,
        ];
        std::fs::write(journal_dir.join("Journal.2026-12-13T230000.01.log"), events.join("\n") + "\n").unwrap();
        let report = import_journals(&db).unwrap();
        assert_eq!(report.processed_events, events.len());
        let conn = open(&db).unwrap();
        let row: (u32, i64, String) = conn
            .query_row(
                "SELECT body_count,all_found,observed_at FROM system_body_counts WHERE system_address='558840683651'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!((row.0, row.1), (10, 1), "newest count kept; all-found sticky; older and malformed ignored");
        assert!(row.2.starts_with("2026-12-13T23:15:56"));
        assert_eq!(recorded_body_count(&conn, big).unwrap(), Some(4), "exact 64-bit address");
        assert_eq!(recorded_body_count(&conn, "1").unwrap(), None);
        let snapshot = get_system(&db, "558840683651").unwrap();
        assert_eq!(snapshot.recorded_body_count, Some(10));
        assert!(snapshot.community.is_none());
        let json = serde_json::to_value(&snapshot).unwrap();
        assert_eq!(json["recordedBodyCount"], 10);
        assert!(json.get("community").is_none(), "absent unless community data is enabled");
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn body_counts_backfill_once_from_already_imported_journals() {
        let (root, journal_dir, db) = temp_journal_root("body-counts-backfill");
        initialize(&db).unwrap();
        put_setting(&db, "journal_directory", &journal_dir.to_string_lossy()).unwrap();
        let events = [
            r#"{"timestamp":"2026-12-09T22:46:00Z","event":"FSDJump","StarSystem":"Oumbavsky WA-C d14-0","SystemAddress":9370295291,"StarPos":[1,2,3]}"#,
            r#"{"timestamp":"2026-12-09T22:46:10Z","event":"FSSDiscoveryScan","BodyCount":14,"SystemAddress":9370295291}"#,
        ];
        std::fs::write(journal_dir.join("Journal.2026-12-09T220000.01.log"), events.join("\n") + "\n").unwrap();
        import_journals(&db).unwrap();
        // Simulate a catalogue imported before body counts were stored: cursor at EOF, no counts.
        open(&db)
            .unwrap()
            .execute_batch(
                "DELETE FROM system_body_counts; DELETE FROM settings WHERE key='body_count_version';
                 DELETE FROM journal_replays WHERE migration='body-counts-v1';",
            )
            .unwrap();
        let migrated = import_journals(&db).unwrap();
        assert_eq!(migrated.processed_events, 0, "no full replay");
        assert!(migrated.catalog_migration_changed);
        assert_eq!(recorded_body_count(&open(&db).unwrap(), "9370295291").unwrap(), Some(14));
        let again = import_journals(&db).unwrap();
        assert!(!again.catalog_migration_changed, "runs once");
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

    // ---- Journal-import tests are hermetic ----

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
    /// Leaderboard pages carry the record generation of their
    /// snapshot; it advances in the import transaction only when inputs change.
    #[test]
    fn record_generation_advances_only_with_changed_inputs() {
        let root = tempfile::tempdir().unwrap();
        let journals = root.path();
        let db = journals.join("synthetic.sqlite3");
        initialize(&db).unwrap();
        let generation = || crate::records::record_generation(&rusqlite::Connection::open(&db).unwrap()).unwrap();
        let file = journals.join("Journal.01.log");
        let line = |id: i64, temperature: f64| {
            format!("{{\"event\":\"Scan\",\"SystemAddress\":17,\"StarSystem\":\"Gen\",\"BodyID\":{id},\"BodyName\":\"Gen {id}\",\"PlanetClass\":\"Rocky body\",\"SurfaceTemperature\":{temperature}}}\n")
        };
        fs::write(&file, line(1, 300.0)).unwrap();
        assert_eq!(synthetic_import(&db, journals).processed_events, 1);
        let first = generation();
        assert!(first >= 1, "first import (events and migrations) advances the generation");
        assert_eq!(synthetic_import(&db, journals).processed_events, 0);
        assert_eq!(generation(), first, "an unchanged refresh keeps the generation");
        use std::io::Write;
        fs::OpenOptions::new().append(true).open(&file).unwrap().write_all(line(2, 500.0).as_bytes()).unwrap();
        assert_eq!(synthetic_import(&db, journals).processed_events, 1);
        assert_eq!(generation(), first + 1);
        let page = crate::records::leaderboard_page(&db, "world_temperature", "all", None, false, 0, 10).unwrap();
        assert_eq!(page.generation, first + 1);
        assert_eq!(page.entries[0].value, 500.0);

        // A records-only rebuild must invalidate cached category metadata,
        // even when no journal events are appended.
        put_setting(&db, "record_metrics_version", "old").unwrap();
        let migrated = synthetic_import(&db, journals);
        assert_eq!(migrated.processed_events, 0);
        assert!(migrated.catalog_migration_changed);
        assert_eq!(generation(), first + 2);
        assert!(!synthetic_import(&db, journals).catalog_migration_changed);
        assert_eq!(generation(), first + 2);
    }

    #[test]
    fn green_gas_giant_facets_and_observations_follow_exact_identity() {
        use crate::discovery::green_gas_giant::{CANDIDATE_FACET, OBSERVED_FACET, PREDICTED_FACET};
        let root = tempfile::tempdir().unwrap();
        let db = root.path().join("ggg.sqlite3");
        initialize(&db).unwrap();
        let address = "18446744073709551615";
        let scan = |id: u64, name: &str, temperature: f64, mass: f64, radius: f64, timestamp: &str| {
            serde_json::json!({"event":"Scan","timestamp":timestamp,"SystemAddress":18446744073709551615_u64,
                "StarSystem":"GGG Test","BodyID":id,"BodyName":name,"PlanetClass":"Sudarsky class I gas giant",
                "SurfaceTemperature":temperature,"MassEM":mass,"Radius":radius})
        };
        write_review_journal(
            &root.path().join("Journal.2026-01-01T000000.01.log"),
            &[
                serde_json::json!({"event":"Location","timestamp":"2026-01-01T00:00:00Z","SystemAddress":18446744073709551615_u64,"StarSystem":"GGG Test"}),
                // EDGGG published M17 depth inputs (deterministic) and Dryooe Groa (edge).
                scan(5, "GGG Test 5", 133.998352, 220.366837, 66635716.0, "2026-01-01T00:01:00Z"),
                scan(6, "GGG Test 6", 120.72538, 83.17791, 57642944.0, "2026-01-01T00:02:00Z"),
                scan(7, "GGG Test 7", 141.3, 317.8, 69911000.0, "2026-01-01T00:03:00Z"),
                serde_json::json!({"event":"Scan","timestamp":"2026-01-01T00:04:00Z","SystemAddress":18446744073709551615_u64,
                "StarSystem":"GGG Test","BodyID":8,"BodyName":"GGG Test 8","PlanetClass":"Rocky body","Radius":1000000.0}),
            ],
        );
        synthetic_import(&db, root.path());
        assert!(facets_of(&db, address, 5).contains(&PREDICTED_FACET.to_owned()));
        assert!(facets_of(&db, address, 6).contains(&CANDIDATE_FACET.to_owned()));
        assert!(!facets_of(&db, address, 7).iter().any(|f| f.starts_with("discovery:ggg_")), "ordinary negative");
        // Observation edits: exact body only, never a rocky body or a non-canonical address.
        assert!(edit_gas_observation(&db, address, 8, Some("green"), None).is_err());
        assert!(edit_gas_observation(&db, &format!("0{address}"), 7, Some("green"), None).is_err());
        assert!(edit_gas_observation(&db, address, 99, Some("green"), None).is_err());
        assert!(edit_gas_observation(&db, address, 7, Some("purple"), None).is_err());
        let saved = edit_gas_observation(&db, address, 7, Some("green"), Some("  seen from orbit  ")).unwrap();
        assert_eq!(saved.len(), 1);
        assert_eq!(saved[0].note.as_deref(), Some("seen from orbit"));
        assert!(!saved[0].identity_conflict);
        assert!(facets_of(&db, address, 7).contains(&OBSERVED_FACET.to_owned()));
        // Snapshot carries the observation separately from journal bodies.
        let snapshot = serde_json::to_value(get_system(&db, address).unwrap()).unwrap();
        assert_eq!(snapshot["gasObservations"][0]["observation"], "green");
        assert!(snapshot["bodies"].as_array().unwrap().iter().all(|b| b["scan"].get("observation").is_none()));
        // A rescan of the same body clears A1 facets via trigger; the drained
        // dirty queue restores the derived GGG facets.
        write_review_journal(
            &root.path().join("Journal.2026-01-02T000000.01.log"),
            &[
                scan(5, "GGG Test 5", 133.998352, 220.366837, 66635716.0, "2026-01-02T00:01:00Z"),
                scan(7, "GGG Test 7", 141.3, 317.8, 69911000.0, "2026-01-02T00:02:00Z"),
            ],
        );
        synthetic_import(&db, root.path());
        assert!(facets_of(&db, address, 5).contains(&PREDICTED_FACET.to_owned()));
        assert!(facets_of(&db, address, 7).contains(&OBSERVED_FACET.to_owned()));
        // A different body at the same identity (changed radius) is a conflict,
        // never a confirmation; recording again starts a new observation.
        write_review_journal(
            &root.path().join("Journal.2026-01-03T000000.01.log"),
            &[scan(7, "GGG Test 7", 141.3, 317.8, 70000000.0, "2026-01-03T00:01:00Z")],
        );
        synthetic_import(&db, root.path());
        let conn = open(&db).unwrap();
        let listed = crate::discovery::green_gas_giant::observations(&conn, address).unwrap();
        drop(conn);
        assert!(listed[0].identity_conflict);
        assert!(!facets_of(&db, address, 7).contains(&OBSERVED_FACET.to_owned()));
        let renewed = edit_gas_observation(&db, address, 7, Some("notGreen"), None).unwrap();
        assert!(!renewed[0].identity_conflict);
        assert!(renewed[0].note.is_none());
        assert!(!facets_of(&db, address, 7).contains(&OBSERVED_FACET.to_owned()), "not green is not a confirmation");
        assert!(edit_gas_observation(&db, address, 7, None, None).unwrap().is_empty());
        assert!(facets_of(&db, address, 5).contains(&PREDICTED_FACET.to_owned()), "retraction leaves predictions");
        // Discovery evidence for the predicted giant is labelled a model.
        let matches = get_system_discoveries(&db, address, &Overrides::default()).unwrap();
        let predicted = matches.iter().find(|m| m.body_id == 5 && m.facet == PREDICTED_FACET).unwrap();
        let note = predicted.evidence[0].note.clone().unwrap();
        assert!(note.contains("not a confirmed observation"), "{note}");
        // An older build's relationship refresh deletes only `discovery:rel_*`:
        // GGG facets live outside that glob and survive it.
        open(&db).unwrap().execute("DELETE FROM body_facets WHERE facet GLOB 'discovery:rel_*'", []).unwrap();
        assert!(facets_of(&db, address, 5).contains(&PREDICTED_FACET.to_owned()));
        // A sparse early scan without Radius is not a different body once a
        // fuller scan supplies it.
        write_review_journal(
            &root.path().join("Journal.2026-01-04T000000.01.log"),
            &[serde_json::json!({
            "event":"Scan","timestamp":"2026-01-04T00:01:00Z","SystemAddress":18446744073709551615_u64,"StarSystem":"GGG Test",
            "BodyID":9,"BodyName":"GGG Test 9","PlanetClass":"Helium gas giant"})],
        );
        synthetic_import(&db, root.path());
        assert!(!edit_gas_observation(&db, address, 9, Some("green"), None)
            .unwrap()
            .iter()
            .any(|o| o.identity_conflict));
        write_review_journal(
            &root.path().join("Journal.2026-01-05T000000.01.log"),
            &[serde_json::json!({
            "event":"Scan","timestamp":"2026-01-05T00:01:00Z","SystemAddress":18446744073709551615_u64,"StarSystem":"GGG Test",
            "BodyID":9,"BodyName":"GGG Test 9","PlanetClass":"Helium gas giant","Radius":60000000.0})],
        );
        synthetic_import(&db, root.path());
        assert!(
            facets_of(&db, address, 9).contains(&OBSERVED_FACET.to_owned()),
            "unsupported-class giants can still be observed"
        );
        // Only a deterministic prediction "conflicts" with a not-green observation.
        edit_gas_observation(&db, address, 5, Some("notGreen"), None).unwrap();
        edit_gas_observation(&db, address, 6, Some("notGreen"), None).unwrap();
        let matches = get_system_discoveries(&db, address, &Overrides::default()).unwrap();
        let note_of = |id: i64, facet: &str| {
            matches
                .iter()
                .find(|m| m.body_id == id && m.facet == facet)
                .and_then(|m| m.evidence[0].note.clone())
                .unwrap()
        };
        assert!(note_of(5, PREDICTED_FACET).contains("conflicts with your own 'not green'"));
        assert!(note_of(6, CANDIDATE_FACET).contains("resolves this uncertain candidate"));
    }

    #[test]
    fn edggg_catalogue_confirms_only_corroborated_exact_identities() {
        use crate::discovery::ggg_catalogue::CATALOGUED_FACET;
        let root = tempfile::tempdir().unwrap();
        let db = root.path().join("catalogue.sqlite3");
        initialize(&db).unwrap();
        // Synthetic journals reusing published catalogue designations (QA only).
        let location = |address: u64, system: &str, pos: [f64; 3], minute: u32| {
            serde_json::json!({"event":"Location","timestamp":format!("2026-01-01T00:{minute:02}:00Z"),
                "SystemAddress":address,"StarSystem":system,"StarPos":pos})
        };
        let scan = |address: u64,
                    system: &str,
                    id: u64,
                    body: &str,
                    class: &str,
                    t: f64,
                    m: f64,
                    r: f64,
                    minute: u32| {
            serde_json::json!({"event":"Scan","timestamp":format!("2026-01-01T00:{minute:02}:30Z"),"SystemAddress":address,
                "StarSystem":system,"BodyID":id,"BodyName":format!("{system} {body}"),"PlanetClass":class,
                "SurfaceTemperature":t,"MassEM":m,"Radius":r})
        };
        write_review_journal(
            &root.path().join("Journal.2026-01-01T000000.01.log"),
            &[
                // #1 Shaulai DL-P d5-274 7: name, StarPos, class and values corroborate.
                location(1001, "Shaulai DL-P d5-274", [-21382.65, -0.84, 28866.6], 1),
                scan(
                    1001,
                    "Shaulai DL-P d5-274",
                    7,
                    "7",
                    "Gas giant with water based life",
                    217.499985,
                    671.063721,
                    77073552.0,
                    1,
                ),
                // #2 Blua Hypa HT-F d12-1226 12: same names but a different galactic position.
                location(1002, "Blua Hypa HT-F d12-1226", [0.0, 0.0, 0.0], 2),
                scan(
                    1002,
                    "Blua Hypa HT-F d12-1226",
                    12,
                    "12",
                    "Gas giant with water based life",
                    158.0,
                    5.4246,
                    15740000.0,
                    2,
                ),
            ],
        );
        synthetic_import(&db, root.path());
        let one = get_system(&db, "1001").unwrap();
        assert_eq!(one.gas_catalogue.len(), 1);
        assert_eq!(one.gas_catalogue[0].status, "confirmed");
        assert_eq!(one.gas_catalogue[0].number, 1);
        assert!(facets_of(&db, "1001", 7).contains(&CATALOGUED_FACET.to_owned()));
        let two = get_system(&db, "1002").unwrap();
        assert_eq!(two.gas_catalogue[0].status, "conflict", "{:?}", two.gas_catalogue[0].notes);
        assert!(two.gas_catalogue[0].notes[0].contains("StarPos"));
        assert!(
            !facets_of(&db, "1002", 12).contains(&CATALOGUED_FACET.to_owned()),
            "a conflict is never a confirmation"
        );
        // Evidence names the catalogue source and attribution.
        let matches = get_system_discoveries(&db, "1001", &Overrides::default()).unwrap();
        let note = matches.iter().find(|m| m.body_id == 7 && m.facet == CATALOGUED_FACET).unwrap().evidence[0]
            .note
            .clone()
            .unwrap();
        assert!(note.contains("EDGGG") && note.contains("https://ed-ggg.github.io/edggg/"), "{note}");
        // No recorded StarPos: a name-and-class match is shown as unverified, never
        // counted; two scanned bodies with the catalogued name are ambiguous.
        write_review_journal(
            &root.path().join("Journal.2026-01-02T000000.01.log"),
            &[
                scan(
                    1003,
                    "Bleia Dryiae HF-W b35-1",
                    2,
                    "2",
                    "Gas giant with water based life",
                    176.666656,
                    763.0101,
                    77256000.0,
                    3,
                ),
                location(1004, "Col 285 Sector VU-M c8-1", [138.34375, 264.71875, -22.6875], 4),
                scan(1004, "Col 285 Sector VU-M c8-1", 4, "4", "Gas giant with water based life", 158.0, 1.0, 1.0, 4),
                scan(1004, "Col 285 Sector VU-M c8-1", 5, "4", "Gas giant with water based life", 158.0, 1.0, 1.0, 5),
            ],
        );
        synthetic_import(&db, root.path());
        let three = get_system(&db, "1003").unwrap();
        assert_eq!(three.gas_catalogue[0].status, "unverified", "{:?}", three.gas_catalogue[0].notes);
        assert!(!facets_of(&db, "1003", 2).contains(&CATALOGUED_FACET.to_owned()));
        let four = get_system(&db, "1004").unwrap();
        assert_eq!(four.gas_catalogue[0].status, "conflict");
        assert!(
            four.gas_catalogue[0].notes.iter().any(|n| n.contains("ambiguous")),
            "{:?}",
            four.gas_catalogue[0].notes
        );
        // A Contents search finds the catalogued system, and other names never match.
        let page = search_systems(
            &db,
            "",
            0,
            60,
            &ContentsFilter { groups: vec![vec![CATALOGUED_FACET.into()]], match_all: true, ..Default::default() },
        )
        .unwrap();
        assert_eq!(page.items.iter().map(|i| i.address.as_str()).collect::<Vec<_>>(), ["1001"]);
    }

    /// The report names the latest eligible planet/moon Scan read
    /// from APPENDED lines, in ingestion order; never from a versioned replay,
    /// a re-read file, a star/belt/barycentre, or a Scan without its own
    /// SystemAddress. The 64-bit address stays exact decimal text.
    #[test]
    fn latest_planet_scan_reports_only_new_eligible_scans_in_order() {
        use std::io::Write;
        let (root, journal_dir, db) = temp_journal_root("live-scan");
        initialize(&db).unwrap();
        let import = || import_journals_with_progress(&db, &journal_dir, &mut |_| {}).unwrap();
        let append = |name: &str, lines: &[&str]| {
            let mut file = std::fs::OpenOptions::new().create(true).append(true).open(journal_dir.join(name)).unwrap();
            for line in lines {
                file.write_all(line.as_bytes()).unwrap();
                file.write_all(b"\n").unwrap();
            }
        };
        let first = "Journal.2026-12-06T100000.01.log";
        append(
            first,
            &[
                r#"{"timestamp":"2026-12-06T10:00:00Z","event":"Location","StarSystem":"Deep","SystemAddress":18446744073709550001}"#,
                r#"{"timestamp":"2026-12-06T10:01:00Z","event":"Scan","SystemAddress":18446744073709550001,"BodyID":3,"BodyName":"Deep 1","PlanetClass":"Icy body"}"#,
            ],
        );
        // A fresh catalogue runs its versioned replays: nothing is live.
        let replay = import();
        assert_eq!(replay.latest_planet_scan, None);
        assert_eq!(replay.latest_discovery_scan, None);
        // Appended: a planet, then a moon, then a star and a belt cluster.
        append(
            first,
            &[
                r#"{"timestamp":"2026-12-06T10:02:00Z","event":"Scan","SystemAddress":18446744073709550001,"BodyID":4,"BodyName":"Deep 2","PlanetClass":"Rocky body"}"#,
                r#"{"timestamp":"2026-12-06T10:03:00Z","event":"Scan","SystemAddress":18446744073709550001,"BodyID":5,"BodyName":"Deep 2 a","PlanetClass":"Icy body","Parents":[{"Planet":4}]}"#,
                r#"{"timestamp":"2026-12-06T10:04:00Z","event":"Scan","SystemAddress":18446744073709550001,"BodyID":0,"BodyName":"Deep","StarType":"K"}"#,
                r#"{"timestamp":"2026-12-06T10:05:00Z","event":"Scan","SystemAddress":18446744073709550001,"BodyID":7,"BodyName":"Deep A Belt Cluster 1"}"#,
            ],
        );
        let live = import();
        assert_eq!(
            live.latest_planet_scan,
            Some(LiveBodyScan {
                system_address: "18446744073709550001".into(),
                body_id: 5,
                timestamp: "2026-12-06T10:03:00Z".into(),
                event: "Scan".into()
            })
        );
        let json = serde_json::to_value(&live).unwrap();
        assert_eq!(
            json["latestDiscoveryScan"],
            serde_json::json!({"systemAddress":"18446744073709550001","bodyId":0,"timestamp":"2026-12-06T10:04:00Z","event":"Scan"})
        );
        assert_eq!(
            json["latestPlanetScan"],
            serde_json::json!({"systemAddress":"18446744073709550001","bodyId":5,"timestamp":"2026-12-06T10:03:00Z","event":"Scan"})
        );
        // Unchanged polling reports nothing.
        let unchanged = import();
        assert_eq!(unchanged.latest_planet_scan, None);
        assert_eq!(unchanged.latest_discovery_scan, None);
        // Review R178 M1: an exact duplicate (it changes nothing) and malformed
        // planet scans are not new activity.
        append(
            first,
            &[
                r#"{"timestamp":"2026-12-06T10:03:00Z","event":"Scan","SystemAddress":18446744073709550001,"BodyID":5,"BodyName":"Deep 2 a","PlanetClass":"Icy body","Parents":[{"Planet":4}]}"#,
                r#"{"timestamp":"2026-12-06T10:05:30Z","event":"Scan","SystemAddress":18446744073709550001,"BodyID":11,"BodyName":"Deep 9","PlanetClass":"  "}"#,
                r#"{"timestamp":"2026-12-06T10:05:40Z","event":"Scan","SystemAddress":18446744073709550001,"BodyID":12,"BodyName":"Deep B","StarType":"M","PlanetClass":"Rocky body"}"#,
            ],
        );
        let duplicate = import();
        assert_eq!(duplicate.processed_events, 3);
        assert_eq!(duplicate.latest_planet_scan, None);
        assert_eq!(duplicate.latest_discovery_scan, None);
        // A completed surface mapping of a stored planet is live activity;
        // the same mapping repeated (even with a newer timestamp), and a
        // mapping of a star, are not.
        let mapping = r#"{"timestamp":"2026-12-06T10:05:50Z","event":"SAAScanComplete","SystemAddress":18446744073709550001,"BodyName":"Deep 2","BodyID":4,"ProbesUsed":5,"EfficiencyTarget":7}"#;
        append(first, &[mapping]);
        assert_eq!(
            import().latest_planet_scan,
            Some(LiveBodyScan {
                system_address: "18446744073709550001".into(),
                body_id: 4,
                timestamp: "2026-12-06T10:05:50Z".into(),
                event: "SAAScanComplete".into()
            })
        );
        append(
            first,
            &[
                mapping,
                r#"{"timestamp":"2026-12-06T10:09:00Z","event":"SAAScanComplete","SystemAddress":18446744073709550001,"BodyName":"Deep 2","BodyID":4,"ProbesUsed":4,"EfficiencyTarget":7}"#,
                r#"{"timestamp":"2026-12-06T10:05:55Z","event":"SAAScanComplete","SystemAddress":18446744073709550001,"BodyName":"Deep","BodyID":0,"ProbesUsed":5,"EfficiencyTarget":7}"#,
            ],
        );
        assert_eq!(import().latest_planet_scan, None);
        // A Scan whose system comes only from journal context is not identified activity.
        append(
            first,
            &[
                r#"{"timestamp":"2026-12-06T10:06:00Z","event":"Scan","BodyID":6,"BodyName":"Deep 3","PlanetClass":"Rocky body"}"#,
            ],
        );
        assert_eq!(import().latest_planet_scan, None);
        // Across files, the later journal file wins (ingestion order).
        append(
            first,
            &[
                r#"{"timestamp":"2026-12-06T10:07:00Z","event":"Scan","SystemAddress":18446744073709550001,"BodyID":8,"BodyName":"Deep 4","PlanetClass":"Rocky body"}"#,
            ],
        );
        append(
            "Journal.2026-12-06T110000.01.log",
            &[
                r#"{"timestamp":"2026-12-06T11:00:00Z","event":"Location","StarSystem":"Near","SystemAddress":7}"#,
                r#"{"timestamp":"2026-12-06T11:01:00Z","event":"Scan","SystemAddress":7,"BodyID":2,"BodyName":"Near 1","PlanetClass":"Water world"}"#,
            ],
        );
        assert_eq!(
            import().latest_planet_scan,
            Some(LiveBodyScan {
                system_address: "7".into(),
                body_id: 2,
                timestamp: "2026-12-06T11:01:00Z".into(),
                event: "Scan".into()
            })
        );
        // A replaced (re-read) journal file is history, not new activity.
        std::fs::write(journal_dir.join(first), concat!(
            r#"{"timestamp":"2026-12-06T10:00:00Z","event":"Location","StarSystem":"Deep","SystemAddress":18446744073709550001}"#, "\n",
            r#"{"timestamp":"2026-12-06T10:09:00Z","event":"Scan","SystemAddress":18446744073709550001,"BodyID":9,"BodyName":"Deep 5","PlanetClass":"Rocky body"}"#, "\n",
        )).unwrap();
        let replaced = import();
        assert_eq!(replaced.restarted_journal_files, 1);
        assert_eq!(replaced.latest_planet_scan, None);
        let _ = std::fs::remove_dir_all(root);
    }
}
