//! Journal-grounded personal Galactic Records. Entirely local SQLite data;
//! rank one unique SystemAddress (decimal TEXT) + BodyID, never scan events.
use rusqlite::types::Value as SqlValue;
use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeSet;
use std::path::Path;

/// One record metric present in the owner's cached scans.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AvailableRecord {
    pub metric: String,
    pub qualifying_bodies: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordHolder {
    pub system_address: String,
    pub system_name: String,
    /// Null for a system-level record; navigating it fits the whole system.
    pub body_id: Option<i64>,
    pub body_name: String,
    pub body_scanned: bool,
    pub value: f64,
    pub body_scope: String,
    pub planet_class: Option<String>,
    /// Competition rank (1, 1, 3) across the complete filtered population.
    pub rank: i64,
    /// Another holder in the complete population shares this exact value.
    pub tied: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordLeaderboard {
    pub metric: String,
    pub qualifying_bodies: i64,
    /// Row position of the first entry in the complete ordered population.
    pub offset: i64,
    /// Catalog record generation of the snapshot this page was read from.
    /// Pages with different generations come from different database states
    /// and must never be shown together.
    pub generation: i64,
    pub entries: Vec<RecordHolder>,
}

/// Where one holder sits in an ordered leaderboard population (Issue #162
/// UI-05). `index` is its exact row position (rows ranked ahead of it plus
/// earlier holders of the same value in the deterministic secondary order),
/// not rank minus one; None when the holder no longer qualifies.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordPosition {
    pub generation: i64,
    pub total: i64,
    pub index: Option<i64>,
    pub rank: Option<i64>,
    pub tied: bool,
}

/// One top-ten (competition rank) record held by a real scanned body in this system.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BodyRecordBadge {
    pub body_id: i64,
    pub metric: String,
    pub rank: usize,
    pub value: f64,
    pub tied: bool,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RecordBadgeMode {
    Notable,
    All,
    Unique,
    Off,
}

impl RecordBadgeMode {
    // Read one more holder than the cutoff to distinguish an oversized tie.
    // All only needs to know whether the value is shared.
    fn tie_probe_limit(self) -> Option<i64> {
        match self {
            Self::Notable => Some(11),
            Self::All | Self::Unique => Some(2),
            Self::Off => None,
        }
    }

    fn includes(self, equal: i64) -> bool {
        match self {
            Self::Notable => equal <= 10,
            Self::All => true,
            Self::Unique => equal == 1,
            Self::Off => false,
        }
    }
}

/// Rebuild once on upgrade from merged body Scans, not journal replay. Runtime
/// updates are incremental via update_body. This avoids sending a galactic
/// catalog's raw scans to React for ranking on every system switch.
pub fn initialize_tables(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS record_metrics (
           system_address TEXT NOT NULL,
           body_id INTEGER NOT NULL,
           metric TEXT NOT NULL,
           value REAL NOT NULL,
           body_scope TEXT NOT NULL,
           planet_class TEXT,
           PRIMARY KEY(system_address,body_id,metric)
         ) WITHOUT ROWID;
         CREATE INDEX IF NOT EXISTS record_metrics_rank_idx
           ON record_metrics(metric,body_scope,planet_class,value DESC);
         CREATE TABLE IF NOT EXISTS record_system_metrics (
           system_address TEXT NOT NULL,
           metric TEXT NOT NULL,
           value REAL NOT NULL,
           PRIMARY KEY(system_address,metric)
         ) WITHOUT ROWID;
         CREATE INDEX IF NOT EXISTS record_system_metrics_rank_idx
           ON record_system_metrics(metric,value DESC,system_address);
         CREATE TABLE IF NOT EXISTS record_moon_links (
           system_address TEXT NOT NULL,
           moon_id INTEGER NOT NULL,
           host_id INTEGER NOT NULL,
           PRIMARY KEY(system_address,moon_id)
         ) WITHOUT ROWID;
         CREATE INDEX IF NOT EXISTS record_moon_host_idx
           ON record_moon_links(system_address,host_id);",
    )
}
const RECORD_INDEX_VERSION: &str = "3";

pub fn backfill_with_progress(tx: &Transaction<'_>, progress: &mut dyn FnMut(u64, u64)) -> rusqlite::Result<bool> {
    let version: Option<String> = tx
        .query_row("SELECT value FROM settings WHERE key='record_metrics_version'", [], |row| row.get(0))
        .optional()?;
    if version.as_deref() == Some(RECORD_INDEX_VERSION) {
        return Ok(false);
    }
    let total: i64 = tx.query_row("SELECT COUNT(*) FROM bodies", [], |row| row.get(0))?;
    let total = total.max(0) as u64;
    if total > 0 {
        progress(0, total);
    }
    tx.execute("DELETE FROM record_metrics", [])?;
    // Relationship records share this table; a full body rebuild also
    // invalidates system summaries before the import transaction publishes.
    tx.execute("DELETE FROM settings WHERE key='record_system_counts_version'", [])?;
    tx.execute("DELETE FROM record_moon_links", [])?;
    // Stream existing bodies row by row instead of cloning the complete
    // owner's Scan JSON catalog into RAM during the one-time index migration.
    let mut stmt =
        tx.prepare("SELECT system_address,body_id,kind,scan_json FROM bodies ORDER BY system_address,body_id")?;
    let mut rows = stmt.query([])?;
    let mut indexed = 0_u64;
    while let Some(row) = rows.next()? {
        let address: String = row.get(0)?;
        let id: i64 = row.get(1)?;
        let kind: String = row.get(2)?;
        let raw: String = row.get(3)?;
        if let Ok(scan) = serde_json::from_str::<Value>(&raw) {
            update_body(tx, &address, id, &kind, &scan)?;
        }
        indexed += 1;
        if indexed.is_multiple_of(128) {
            progress(indexed, total);
        }
    }
    if total > 0 {
        progress(indexed, total);
    }
    drop(rows);
    drop(stmt);
    tx.execute(
        "INSERT INTO settings(key,value) VALUES('record_metrics_version',?1)
         ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        [RECORD_INDEX_VERSION],
    )?;
    Ok(true)
}

fn observed_number(scan: &Value, key: &str) -> Option<f64> {
    scan.get(key).and_then(Value::as_f64).filter(|v| v.is_finite())
}

/// Only the immediate *reported* planetary parent counts. Intermediate
/// barycentre entries may be skipped, but an unknown or stellar ancestor
/// before the planet blocks attribution. Missing orbital elements do not.
fn moon_host(scan: &Value, id: i64) -> Option<i64> {
    let parents = scan.get("Parents")?.as_array()?;
    for raw in parents {
        let obj = raw.as_object()?;
        if obj.len() != 1 {
            return None;
        }
        let (kind, value) = obj.iter().next()?;
        match kind.as_str() {
            "Null" => continue,
            "Planet" => {
                let parent = value.as_i64()?;
                return (parent >= 0 && parent != id).then_some(parent);
            }
            _ => return None,
        }
    }
    None
}

fn safe_key(name: &str) -> Option<String> {
    let key: String = name.chars().filter(|ch| ch.is_ascii_alphanumeric()).collect();
    if key.is_empty() || key.len() > 48 {
        None
    } else {
        Some(key.to_ascii_lowercase())
    }
}

/// Return recorded Name + Percent rows; old journals may use a JSON object
/// keyed by species name. Never interpret missing percentages as 0%.
fn concentrations(value: Option<&Value>) -> Vec<(String, f64)> {
    match value {
        Some(Value::Array(rows)) => rows
            .iter()
            .filter_map(|row| {
                let key = safe_key(row.get("Name")?.as_str()?)?;
                let percent = row.get("Percent")?.as_f64()?;
                (percent.is_finite() && (0.0..=100.0).contains(&percent)).then_some((key, percent))
            })
            .collect(),
        Some(Value::Object(rows)) => rows
            .iter()
            .filter_map(|(name, value)| {
                let key = safe_key(name)?;
                let percent = value.as_f64()?;
                (percent.is_finite() && (0.0..=100.0).contains(&percent)).then_some((key, percent))
            })
            .collect(),
        _ => Vec::new(),
    }
}

/// One row per scanned body per comparable quantity, with strict units:
/// radius/semimajor/metres, gravity m/s², pressure Pa, temperature K,
/// mass Earth masses for worlds/solar masses for stars, periods seconds,
/// inclination/tilt radians, age million years, luminosity L_sun derived.
pub fn update_body(tx: &Transaction<'_>, address: &str, id: i64, kind: &str, scan: &Value) -> rusqlite::Result<()> {
    tx.execute("DELETE FROM record_metrics WHERE system_address=?1 AND body_id=?2", params![address, id])?;
    tx.execute("DELETE FROM record_moon_links WHERE system_address=?1 AND moon_id=?2", params![address, id])?;
    // Observation-only placeholders have no physical Scan and are never
    // ranked. A merged full Scan retains its event marker.
    if scan.get("event").and_then(Value::as_str) != Some("Scan") {
        return Ok(());
    }
    let (scope, host) = match kind {
        "Planet" => {
            let host = moon_host(scan, id);
            // A missing/ambiguous Parents chain is not proof that this body
            // orbits a star. It competes in All Worlds, not Planet-only or
            // Moon-only rankings until journal evidence establishes a host.
            let mut direct_star = false;
            if let Some(parents) = scan.get("Parents").and_then(Value::as_array) {
                for parent in parents {
                    let Some(object) = parent.as_object() else {
                        break;
                    };
                    if object.len() != 1 {
                        break;
                    }
                    let Some((key, _)) = object.iter().next() else {
                        break;
                    };
                    if key == "Null" {
                        continue;
                    }
                    direct_star = key == "Star";
                    break;
                }
            }
            (
                if host.is_some() {
                    "moon"
                } else if direct_star {
                    "planet"
                } else {
                    "unknown"
                },
                host,
            )
        }
        "Star" => ("star", None),
        _ => return Ok(()),
    };
    let class = if kind == "Planet" {
        scan.get("PlanetClass").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty())
    } else {
        None
    };
    if let Some(host_id) = host {
        tx.execute(
            "INSERT INTO record_moon_links(system_address,moon_id,host_id) VALUES(?1,?2,?3)",
            params![address, id, host_id],
        )?;
    }
    let mut values: Vec<(String, f64)> = Vec::new();
    let mut add = |metric: &str, value: Option<f64>, positive: bool| {
        if let Some(v) = value.filter(|v| v.is_finite() && (!positive || *v > 0.0)) {
            values.push((metric.to_string(), v));
        }
    };
    let radius = observed_number(scan, "Radius").filter(|v| *v > 0.0);
    let temperature = observed_number(scan, "SurfaceTemperature").filter(|v| *v > 0.0);
    if kind == "Planet" {
        let mass = observed_number(scan, "MassEM").filter(|v| *v > 0.0);
        add("world_radius", radius, true);
        add("world_temperature", temperature, true);
        add("world_mass", mass, true);
        add("world_gravity", observed_number(scan, "SurfaceGravity"), true);
        add("world_pressure", observed_number(scan, "SurfacePressure"), true);
        if scan["Landable"].as_bool() == Some(true) {
            add("world_landable_radius", radius, true);
            add("world_landable_gravity", observed_number(scan, "SurfaceGravity"), true);
            add(
                "world_landable_eccentricity",
                observed_number(scan, "Eccentricity").filter(|e| (0.0..1.0).contains(e)),
                false,
            );
        }
        if scan["TidalLock"].as_bool() == Some(false) {
            add("world_nonlocked_rotation_period", observed_number(scan, "RotationPeriod").map(f64::abs), true);
        }
        let guardian = crate::discovery::guardian_count(scan);
        if (1..=1_000_000).contains(&guardian) {
            add("world_guardian_signals", Some(guardian as f64), true);
        }
        if let (Some(r), Some(period)) =
            (radius, observed_number(scan, "RotationPeriod").map(f64::abs).filter(|v| *v > 0.0))
        {
            add("world_equatorial_speed_derived", Some(2.0 * std::f64::consts::PI * r / period), true);
        }
        // FSS and SAA signal observations may describe the same sites;
        // compare a per-source maximum rather than double-counting both.
        add("world_biological_signals", Some(crate::system_records::signal_count(scan, "biological")), true);
        add("world_geological_signals", Some(crate::system_records::signal_count(scan, "geological")), true);
        let mut organic_species = BTreeSet::new();
        let mut organic_variants = BTreeSet::new();
        crate::system_records::record_organics(scan, &mut organic_species, &mut organic_variants);
        add("world_organic_species", Some(organic_species.len() as f64), true);
        add("world_organic_variants", Some(organic_variants.len() as f64), true);
        // Density and escape speed are derived, never presented as
        // observations; assume spherical body for density.
        if let (Some(m), Some(r)) = (mass, radius) {
            let kilograms = m * 5.9722e24;
            add("world_density", Some(kilograms / (4.0 / 3.0 * std::f64::consts::PI * r.powi(3))), true);
            add("world_escape_speed", Some((2.0 * 6.67430e-11 * kilograms / r).sqrt()), true);
        }
        for (key, fraction) in concentrations(scan.get("AtmosphereComposition")) {
            add(&format!("atmos_{key}"), Some(fraction), false);
            if let Some(p) = observed_number(scan, "SurfacePressure").filter(|p| *p > 0.0) {
                add(&format!("partial_{key}"), Some(p * fraction / 100.0), false);
            }
        }
        for (key, percent) in concentrations(scan.get("Materials")) {
            add(&format!("material_{key}"), Some(percent), false);
        }
        if let Some(Value::Object(composition)) = scan.get("Composition") {
            for (name, value) in composition {
                if let (Some(key), Some(fraction)) = (safe_key(name), value.as_f64()) {
                    if fraction.is_finite() && (0.0..=1.0).contains(&fraction) {
                        add(&format!("solid_{key}"), Some(fraction * 100.0), false);
                    }
                }
            }
        }
        if let Some(Value::Array(rings)) = scan.get("Rings") {
            let mut count = 0usize;
            let mut max_outer = None::<f64>;
            let mut max_width = None::<f64>;
            let mut max_mass = None::<f64>;
            let mut max_density = None::<f64>;
            for ring in rings {
                let label = ring.get("Name").and_then(Value::as_str).unwrap_or("");
                if !label.ends_with(" Ring") {
                    continue;
                } // never include belts
                count += 1;
                if let (Some(inner), Some(outer)) =
                    (observed_number(ring, "InnerRad"), observed_number(ring, "OuterRad"))
                {
                    if inner > 0.0 && outer > inner {
                        max_outer = Some(max_outer.map_or(outer, |m| m.max(outer)));
                        max_width = Some(max_width.map_or(outer - inner, |m| m.max(outer - inner)));
                        if let Some(mass_mt) = observed_number(ring, "MassMT").filter(|v| *v > 0.0) {
                            // Journal MassMT is megatonnes (1 Mt = 10^9 kg).
                            let density = mass_mt * 1e9 / (std::f64::consts::PI * (outer * outer - inner * inner));
                            if density.is_finite() && density > 0.0 {
                                max_density = Some(max_density.map_or(density, |v| v.max(density)));
                            }
                        }
                    }
                }
                if let Some(mass) = observed_number(ring, "MassMT").filter(|m| *m > 0.0) {
                    max_mass = Some(max_mass.map_or(mass, |m| m.max(mass)));
                }
            }
            if count > 0 {
                add("world_ring_count", Some(count as f64), true);
                add("world_ring_outer", max_outer, true);
                add("world_ring_width", max_width, true);
                add("world_ring_mass", max_mass, true);
                add("world_ring_density_derived", max_density, true);
            }
        }
    } else {
        add("star_radius", radius, true);
        add("star_temperature", temperature, true);
        add("star_mass", observed_number(scan, "StellarMass"), true);
        // A valid 0 Myr journal value is possible for a very young star.
        add("star_age", observed_number(scan, "Age_MY").filter(|age| *age >= 0.0), false);
        add("star_abs_magnitude", observed_number(scan, "AbsoluteMagnitude"), false);
        if let (Some(r), Some(t)) = (radius, temperature) {
            add("star_luminosity_derived", Some((r / 6.957e8).powi(2) * (t / 5772.0).powi(4)), true);
        }
    }
    let prefix = if kind == "Star" { "star_" } else { "world_" };
    add(&format!("{prefix}rotation_period"), observed_number(scan, "RotationPeriod").map(f64::abs), true);
    add(&format!("{prefix}orbital_period"), observed_number(scan, "OrbitalPeriod").map(f64::abs), true);
    add(
        &format!("{prefix}eccentricity"),
        observed_number(scan, "Eccentricity").filter(|e| (0.0..1.0).contains(e)),
        false,
    );
    let semi_major = observed_number(scan, "SemiMajorAxis").filter(|v| *v > 0.0);
    add(&format!("{prefix}semimajor_axis"), semi_major, true);
    if let (Some(a), Some(e)) = (semi_major, observed_number(scan, "Eccentricity").filter(|e| (0.0..1.0).contains(e))) {
        add(&format!("{prefix}periapsis_derived"), Some(a * (1.0 - e)), true);
        add(&format!("{prefix}apoapsis_derived"), Some(a * (1.0 + e)), true);
    }
    add(&format!("{prefix}axial_tilt"), observed_number(scan, "AxialTilt").map(f64::abs), false);
    add(&format!("{prefix}orbital_inclination"), observed_number(scan, "OrbitalInclination").map(f64::abs), false);
    for (metric, value) in values {
        if !value.is_finite() {
            continue;
        }
        tx.execute(
            "INSERT OR REPLACE INTO record_metrics
             (system_address,body_id,metric,value,body_scope,planet_class)
             VALUES(?1,?2,?3,?4,?5,?6)",
            params![address, id, metric, value, scope, class],
        )?;
    }
    Ok(())
}

/// Keep UI queries resilient while a journal refresh briefly holds the
/// SQLite write transaction. WAL readers never need to replay journal data.
/// Run one response's statements inside a single short-lived DEFERRED read
/// transaction. In WAL mode the snapshot is taken by the first read and every
/// later statement (counts, page rows, rank counts) sees the same committed
/// database state, even when a journal import commits meanwhile. The
/// transaction ends (read-only rollback) as soon as the response is built;
/// no snapshot is held across a browsing session.
pub(crate) fn read_snapshot<T>(path: &Path, read: impl FnOnce(&Connection) -> Result<T, String>) -> Result<T, String> {
    let mut conn = open_read(path).map_err(|e| e.to_string())?;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Deferred).map_err(|e| e.to_string())?;
    let value = read(&tx)?;
    tx.rollback().map_err(|e| e.to_string())?;
    Ok(value)
}

/// Monotonic record generation (settings `record_generation`), bumped by the
/// journal import in the same transaction that changes leaderboard inputs.
pub fn record_generation(conn: &Connection) -> rusqlite::Result<i64> {
    conn.query_row(
        "SELECT COALESCE((SELECT CAST(value AS INTEGER) FROM settings WHERE key='record_generation'),0)",
        [],
        |row| row.get(0),
    )
}

/// Advance the record generation inside an import's write transaction.
pub fn bump_record_generation(tx: &Transaction<'_>) -> rusqlite::Result<()> {
    tx.execute(
        "INSERT INTO settings(key,value) VALUES('record_generation','1')
         ON CONFLICT(key) DO UPDATE SET value=CAST(CAST(value AS INTEGER)+1 AS TEXT)",
        [],
    )?;
    Ok(())
}

fn open_read(path: &Path) -> rusqlite::Result<Connection> {
    let conn = Connection::open(path)?;
    conn.busy_timeout(std::time::Duration::from_secs(10))?;
    Ok(conn)
}

pub fn available(path: &Path) -> rusqlite::Result<Vec<AvailableRecord>> {
    let conn = open_read(path)?;
    let mut stmt = conn.prepare("SELECT metric,COUNT(*) FROM record_metrics GROUP BY metric ORDER BY metric")?;
    let mut rows = stmt
        .query_map([], |row| Ok(AvailableRecord { metric: row.get(0)?, qualifying_bodies: row.get(1)? }))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let hosts: i64 = conn.query_row(
        "SELECT COUNT(*) FROM (SELECT system_address,host_id FROM record_moon_links GROUP BY system_address,host_id)",
        [],
        |row| row.get(0),
    )?;
    if hosts > 0 {
        rows.push(AvailableRecord { metric: "moon_count".into(), qualifying_bodies: hosts });
    }
    rows.extend(
        crate::system_records::available(&conn)?
            .into_iter()
            .map(|(metric, qualifying_bodies)| AvailableRecord { metric, qualifying_bodies }),
    );
    Ok(rows)
}

/** The actual exact PlanetClass strings present in this local catalog.
 * This avoids guessing old or unusual journal spellings in the UI. */
pub fn planet_classes(path: &Path) -> rusqlite::Result<Vec<String>> {
    let conn = open_read(path)?;
    let mut stmt = conn.prepare(
        "SELECT DISTINCT planet_class FROM record_metrics
         WHERE planet_class IS NOT NULL AND planet_class<>''
         ORDER BY planet_class COLLATE NOCASE",
    )?;
    let classes = stmt.query_map([], |row| row.get(0))?.collect::<rusqlite::Result<Vec<String>>>()?;
    Ok(classes)
}

/// Largest leaderboard page a caller may request. Pages are bounded so a
/// galactic-scale catalog never crosses the Tauri boundary in one response.
pub const MAX_RECORD_PAGE: i64 = 200;
/// Body badges cover every holder whose competition rank is ten or better,
/// including every body tied at tenth place.
pub const BADGE_RANK_LIMIT: i64 = 10;

/// One row of an ordered record population and its exact ordering key. The
/// key is the value the SQL ORDER BY uses (for Sol distance, the squared
/// distance), so tie detection matches the database ordering exactly.
pub(crate) struct OrderedRow {
    pub holder: RecordHolder,
    pub key: f64,
}

/// Competition ranks (1, 1, 3, 4) for one page of a deterministically ordered
/// population. `window` starts one row BEFORE `offset` when `offset > 0` and
/// extends one row past the page, so ties are detected across page edges.
/// `count_better` returns how many rows of the WHOLE population rank strictly
/// ahead of a key; it is only needed when a page starts inside a tie group.
pub(crate) fn rank_page(
    offset: i64,
    limit: i64,
    window: Vec<OrderedRow>,
    count_better: impl FnOnce(f64) -> Result<i64, String>,
) -> Result<Vec<RecordHolder>, String> {
    let lead = usize::from(offset > 0);
    if window.len() <= lead {
        return Ok(Vec::new());
    }
    let keys: Vec<f64> = window.iter().map(|row| row.key).collect();
    let end = (lead + limit.max(0) as usize).min(window.len());
    let mut count_better = Some(count_better);
    let mut ranks: Vec<i64> = Vec::with_capacity(end - lead);
    for index in lead..end {
        let key = keys[index];
        let previous = index.checked_sub(1).map(|i| keys[i]);
        let rank = if index == lead {
            if previous == Some(key) {
                // The page begins inside a tie group: count the population ahead.
                let count = count_better.take().expect("first row is ranked once");
                1 + count(key)?
            } else {
                offset + 1
            }
        } else if previous == Some(key) {
            *ranks.last().expect("previous rank on this page")
        } else {
            offset + (index - lead) as i64 + 1
        };
        ranks.push(rank);
    }
    let mut rows = window;
    let mut ranked = Vec::with_capacity(ranks.len());
    for (position, mut row) in rows.drain(lead..end).enumerate() {
        let index = lead + position;
        let key = keys[index];
        let tied = (index > 0 && keys[index - 1] == key) || keys.get(index + 1) == Some(&key);
        row.holder.rank = ranks[position];
        row.holder.tied = tied;
        ranked.push(row.holder);
    }
    Ok(ranked)
}

/// Validate a requested page. Offsets are row positions in the ordered
/// population; the window query reads one row before and after the page.
pub(crate) fn page_window(offset: i64, limit: i64) -> Result<(i64, i64), String> {
    if !(1..=MAX_RECORD_PAGE).contains(&limit) {
        return Err("Unsupported record page size".into());
    }
    if !(0..=i64::from(i32::MAX)).contains(&offset) {
        return Err("Unsupported record page offset".into());
    }
    let start = (offset - 1).max(0);
    Ok((start, limit + 1 + i64::from(offset > 0)))
}

fn validate_metric(metric: &str) -> Result<(), String> {
    if metric.len() > 64
        || metric.is_empty()
        || !metric.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
    {
        return Err("Unsupported record category".into());
    }
    Ok(())
}

/// The WHERE clause for one body-metric population. Clauses are fixed SQL
/// fragments; every user value is a bound parameter. Omitting unused filters
/// (rather than `?='all' OR ...`) lets SQLite choose the matching rank index.
fn body_population(metric: &str, scope: &str, class: &str) -> (String, Vec<SqlValue>) {
    let mut binds = vec![SqlValue::Text(metric.into())];
    let mut clause = String::from("metric=?1");
    if scope != "all" {
        binds.push(SqlValue::Text(scope.into()));
        // Scope alone: the unary `+` keeps SQLite on the value-ordered page
        // index (filtering inside it) instead of the (metric, body_scope,
        // planet_class) index, which cannot provide value order and would sort
        // the whole scope population for every page. Scope + class keeps that
        // index, which is already ordered by value for an exact class.
        let column = if class.is_empty() { "+body_scope" } else { "body_scope" };
        clause.push_str(&format!(" AND {column}=?{}", binds.len()));
    }
    if !class.is_empty() {
        binds.push(SqlValue::Text(class.into()));
        clause.push_str(&format!(" AND planet_class=?{}", binds.len()));
    }
    (clause, binds)
}

/// Component scope/class is not a property of a pair. Do not allow an
/// anchor's class or orbit category to silently redefine a pair population.
fn pair_filter_allowed(metric: &str, scope: &str, class: &str) -> bool {
    match metric {
        "world_rel_binary_periapsis" | "world_rel_binary_radius_ratio" => scope == "all" && class.is_empty(),
        "star_rel_binary_periapsis" | "star_rel_binary_radius_ratio" => {
            matches!(scope, "all" | "star") && class.is_empty()
        }
        _ => true,
    }
}

const MOON_HOSTS: &str = "WITH hosts AS (
       SELECT system_address,host_id,COUNT(*) AS total FROM record_moon_links
       GROUP BY system_address,host_id)";

/// One bounded page of a whitelisted leaderboard with competition ranks for
/// the complete filtered population. 'moon_count' ranks host planets, system
/// categories rank systems, and all other categories rank one cached Scan per
/// unique SystemAddress/BodyID. Secondary ordering is exact decimal-TEXT
/// SystemAddress then BodyID, so equal values never shuffle between pages.
pub fn leaderboard_page(
    path: &Path,
    metric: &str,
    scope: &str,
    planet_class: Option<&str>,
    ascending: bool,
    offset: i64,
    limit: i64,
) -> Result<RecordLeaderboard, String> {
    validate_metric(metric)?;
    if !matches!(scope, "all" | "planet" | "moon" | "star") {
        return Err("Unsupported body scope".into());
    }
    let class = planet_class.unwrap_or("");
    if class.len() > 100 {
        return Err("Planet class filter too long".into());
    }
    page_window(offset, limit)?;
    read_snapshot(path, |conn| {
        // The first read takes the snapshot; everything below shares it.
        let generation = record_generation(conn).map_err(|e| e.to_string())?;
        let mut board = leaderboard_in(conn, metric, scope, class, ascending, offset, limit)?;
        board.generation = generation;
        Ok(board)
    })
}

/// The statements of one leaderboard page, run on the caller's snapshot.
pub(crate) fn leaderboard_in(
    conn: &Connection,
    metric: &str,
    scope: &str,
    class: &str,
    ascending: bool,
    offset: i64,
    limit: i64,
) -> Result<RecordLeaderboard, String> {
    let (start, window) = page_window(offset, limit)?;
    let empty =
        || RecordLeaderboard { metric: metric.into(), qualifying_bodies: 0, offset, generation: 0, entries: vec![] };
    if !pair_filter_allowed(metric, scope, class) {
        return Ok(empty());
    }
    if metric.starts_with("system_") {
        if scope != "all" {
            return Ok(empty());
        }
        return crate::system_records::leaderboard_page(conn, metric, ascending, offset, limit);
    }
    if metric == "moon_count" {
        if scope == "moon" || scope == "star" || !class.is_empty() {
            return Ok(empty());
        }
        let count: i64 = conn
            .query_row(&format!("{MOON_HOSTS} SELECT COUNT(*) FROM hosts"), [], |row| row.get(0))
            .map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(&format!(
                "{MOON_HOSTS}
                 SELECT h.system_address,COALESCE(s.name,h.system_address),h.host_id,
                    COALESCE(b.name,'Unscanned host body '||h.host_id),h.total,b.body_id IS NOT NULL
                 FROM (SELECT * FROM hosts ORDER BY total DESC,system_address ASC,host_id ASC
                       LIMIT ?1 OFFSET ?2) h
                 LEFT JOIN systems s ON s.address=h.system_address
                 LEFT JOIN bodies b ON b.system_address=h.system_address AND b.body_id=h.host_id
                    AND b.kind='Planet' AND json_extract(b.scan_json,'$.event')='Scan'
                 ORDER BY h.total DESC,h.system_address ASC,h.host_id ASC"
            ))
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![window, start], |row| {
                let total = row.get::<_, i64>(4)? as f64;
                Ok(OrderedRow {
                    holder: RecordHolder {
                        system_address: row.get(0)?,
                        system_name: row.get(1)?,
                        body_id: Some(row.get(2)?),
                        body_name: row.get(3)?,
                        value: total,
                        body_scanned: row.get::<_, i64>(5)? != 0,
                        body_scope: "planet".into(),
                        planet_class: None,
                        rank: 0,
                        tied: false,
                    },
                    key: total,
                })
            })
            .map_err(|e| e.to_string())?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|e| e.to_string())?;
        let entries = rank_page(offset, limit, rows, |key| {
            conn.query_row(&format!("{MOON_HOSTS} SELECT COUNT(*) FROM hosts WHERE total>?1"), [key], |row| row.get(0))
                .map_err(|e| e.to_string())
        })?;
        return Ok(RecordLeaderboard {
            metric: metric.into(),
            qualifying_bodies: count,
            offset,
            generation: 0,
            entries,
        });
    }
    let (filter, binds) = body_population(metric, scope, class);
    let count: i64 = conn
        .query_row(
            &format!("SELECT COUNT(*) FROM record_metrics WHERE {filter}"),
            rusqlite::params_from_iter(binds.iter()),
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    // SQL direction and comparison are fixed literals, never interpolated input.
    let (direction, ahead) = if ascending { ("ASC", "<") } else { ("DESC", ">") };
    let next = binds.len() + 1;
    let sql = format!(
        "SELECT r.system_address,COALESCE(s.name,r.system_address),r.body_id,
            COALESCE(b.name,'Body '||r.body_id),r.value,m.body_scope,m.planet_class
         FROM (SELECT system_address,body_id,value FROM record_metrics
               WHERE {filter}
               ORDER BY value {direction},system_address ASC,body_id ASC
               LIMIT ?{next} OFFSET ?{}) r
         -- The paging scan stays index-only; the remaining columns are read
         -- by primary key for the page's rows only.
         JOIN record_metrics m ON m.system_address=r.system_address AND m.body_id=r.body_id AND m.metric=?1
         LEFT JOIN systems s ON s.address=r.system_address
         LEFT JOIN bodies b ON b.system_address=r.system_address AND b.body_id=r.body_id
         ORDER BY r.value {direction},r.system_address ASC,r.body_id ASC",
        next + 1
    );
    let mut page_binds = binds.clone();
    page_binds.push(SqlValue::Integer(window));
    page_binds.push(SqlValue::Integer(start));
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(rusqlite::params_from_iter(page_binds.iter()), |row| {
            let value: f64 = row.get(4)?;
            Ok(OrderedRow {
                holder: RecordHolder {
                    system_address: row.get(0)?,
                    system_name: row.get(1)?,
                    body_id: Some(row.get(2)?),
                    body_name: row.get(3)?,
                    value,
                    body_scope: row.get(5)?,
                    planet_class: row.get(6)?,
                    body_scanned: true,
                    rank: 0,
                    tied: false,
                },
                key: value,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;
    let entries = rank_page(offset, limit, rows, |key| {
        let mut better = binds.clone();
        better.push(SqlValue::Real(key));
        conn.query_row(
            &format!("SELECT COUNT(*) FROM record_metrics WHERE {filter} AND value{ahead}?{}", better.len()),
            rusqlite::params_from_iter(better.iter()),
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())
    })?;
    Ok(RecordLeaderboard { metric: metric.into(), qualifying_bodies: count, offset, generation: 0, entries })
}

/// Locate one body's entry in a body-metric or moon-host leaderboard without
/// reading any page: three indexed counts on one read snapshot.
pub fn record_position(
    path: &Path,
    metric: &str,
    scope: &str,
    planet_class: Option<&str>,
    ascending: bool,
    system_address: &str,
    body_id: i64,
) -> Result<RecordPosition, String> {
    validate_metric(metric)?;
    if !matches!(scope, "all" | "planet" | "moon" | "star") {
        return Err("Unsupported body scope".into());
    }
    let class = planet_class.unwrap_or("");
    if class.len() > 100 || system_address.len() > 32 || !system_address.bytes().all(|b| b.is_ascii_digit()) {
        return Err("Unsupported record position request".into());
    }
    read_snapshot(path, |conn| {
        let generation = record_generation(conn).map_err(|e| e.to_string())?;
        position_in(conn, metric, scope, class, ascending, system_address, body_id)
            .map(|mut position| {
                position.generation = generation;
                position
            })
            .map_err(|e| e.to_string())
    })
}

pub(crate) fn position_in(
    conn: &Connection,
    metric: &str,
    scope: &str,
    class: &str,
    ascending: bool,
    address: &str,
    id: i64,
) -> rusqlite::Result<RecordPosition> {
    let missing = |total| RecordPosition { generation: 0, total, index: None, rank: None, tied: false };
    if !pair_filter_allowed(metric, scope, class) || metric.starts_with("system_") {
        return Ok(missing(0));
    }
    if metric == "moon_count" {
        if scope == "moon" || scope == "star" || !class.is_empty() {
            return Ok(missing(0));
        }
        let total: i64 = conn.query_row(&format!("{MOON_HOSTS} SELECT COUNT(*) FROM hosts"), [], |row| row.get(0))?;
        let value: Option<i64> = conn
            .query_row(
                &format!("{MOON_HOSTS} SELECT total FROM hosts WHERE system_address=?1 AND host_id=?2"),
                params![address, id],
                |row| row.get(0),
            )
            .optional()?;
        let Some(value) = value else { return Ok(missing(total)) };
        let better: i64 =
            conn.query_row(&format!("{MOON_HOSTS} SELECT COUNT(*) FROM hosts WHERE total>?1"), [value], |row| {
                row.get(0)
            })?;
        let before: i64 = conn.query_row(
            &format!(
                "{MOON_HOSTS} SELECT COUNT(*) FROM hosts WHERE total=?1
                 AND (system_address<?2 OR (system_address=?2 AND host_id<?3))"
            ),
            params![value, address, id],
            |row| row.get(0),
        )?;
        let equal: i64 =
            conn.query_row(&format!("{MOON_HOSTS} SELECT COUNT(*) FROM hosts WHERE total=?1"), [value], |row| {
                row.get(0)
            })?;
        return Ok(RecordPosition {
            generation: 0,
            total,
            index: Some(better + before),
            rank: Some(better + 1),
            tied: equal > 1,
        });
    }
    let (filter, binds) = body_population(metric, scope, class);
    let count = |extra: &str, more: &[SqlValue]| -> rusqlite::Result<i64> {
        let mut all = binds.clone();
        let mut clause = extra.to_string();
        for (index, value) in more.iter().enumerate() {
            clause = clause.replace(&format!("${}", index + 1), &format!("?{}", all.len() + 1));
            all.push(value.clone());
        }
        conn.query_row(
            &format!("SELECT COUNT(*) FROM record_metrics WHERE {filter}{clause}"),
            rusqlite::params_from_iter(all.iter()),
            |row| row.get(0),
        )
    };
    let total = count("", &[])?;
    let mut own = binds.clone();
    own.push(SqlValue::Text(address.into()));
    own.push(SqlValue::Integer(id));
    let value: Option<f64> = conn
        .query_row(
            &format!(
                "SELECT value FROM record_metrics WHERE {filter} AND system_address=?{} AND body_id=?{}",
                own.len() - 1,
                own.len()
            ),
            rusqlite::params_from_iter(own.iter()),
            |row| row.get(0),
        )
        .optional()?;
    let Some(value) = value else { return Ok(missing(total)) };
    let ahead = if ascending { "<" } else { ">" };
    let better = count(&format!(" AND value{ahead}$1"), &[SqlValue::Real(value)])?;
    let before = count(
        " AND value=$1 AND (system_address<$2 OR (system_address=$2 AND body_id<$3))",
        &[SqlValue::Real(value), SqlValue::Text(address.into()), SqlValue::Integer(id)],
    )?;
    let equal = count(" AND value=$1", &[SqlValue::Real(value)])?;
    Ok(RecordPosition { generation: 0, total, index: Some(better + before), rank: Some(better + 1), tied: equal > 1 })
}

/// Ranking direction of a body metric's badges (unchanged from the top-five
/// badges): lowest-value records include closest approaches and shortest periods.
fn badge_ascending(metric: &str) -> bool {
    matches!(
        metric,
        "star_abs_magnitude"
            | "world_nonlocked_rotation_period"
            | "world_rel_ring_width_min"
            | "star_rel_ring_width_min"
            | "world_rel_parent_ratio"
            | "star_rel_parent_ratio"
            | "world_rel_ring_clearance"
            | "star_rel_ring_clearance"
            | "world_rel_belt_clearance"
            | "star_rel_belt_clearance"
            | "world_rel_binary_periapsis"
            | "star_rel_binary_periapsis"
    )
}

/// Top-ten competition-ranked badges for the bodies of ONE system. Ranks use
/// the complete population of each metric (planets and moons combined, as
/// before; stellar metrics are separate categories), so every body tied at
/// tenth place qualifies even when the tie extends past ten rows. Runs on a
/// system switch or a new journal revision, never per frame.
pub fn badges(path: &Path, address: &str, mode: RecordBadgeMode) -> Result<Vec<BodyRecordBadge>, String> {
    if matches!(mode, RecordBadgeMode::Off) {
        return Ok(Vec::new());
    }
    read_snapshot(path, |conn| badges_in(conn, address, mode).map_err(|e| e.to_string()))
}

/// Badge statements on the caller's snapshot (thresholds, membership and
/// rank counts all see the same database state).
pub(crate) fn badges_in(
    conn: &Connection,
    address: &str,
    mode: RecordBadgeMode,
) -> rusqlite::Result<Vec<BodyRecordBadge>> {
    let Some(tie_probe_limit) = mode.tie_probe_limit() else {
        return Ok(Vec::new());
    };
    // One primary-key prefix scan for this system's indexed values.
    let mut own = conn.prepare("SELECT metric,body_id,value FROM record_metrics WHERE system_address=?1")?;
    let mut by_metric: std::collections::BTreeMap<String, Vec<(i64, f64)>> = std::collections::BTreeMap::new();
    for row in own.query_map([address], |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?, row.get(2)?)))? {
        let (metric, id, value) = row?;
        by_metric.entry(metric).or_default().push((id, value));
    }
    let mut result = Vec::new();
    let mut equal_count =
        conn.prepare("SELECT COUNT(*) FROM (SELECT 1 FROM record_metrics WHERE metric=?1 AND value=?2 LIMIT ?3)")?;
    for (metric, rows) in by_metric {
        let ascending = badge_ascending(&metric);
        let (direction, ahead) = if ascending { ("ASC", "<") } else { ("DESC", ">") };
        // The tenth-ranked row's value: anything at least as good ranks <= 10.
        let tenth: Option<f64> = conn
            .query_row(
                &format!(
                    "SELECT value FROM record_metrics WHERE metric=?1 ORDER BY value {direction} LIMIT 1 OFFSET ?2"
                ),
                params![metric, BADGE_RANK_LIMIT - 1],
                |row| row.get(0),
            )
            .optional()?;
        for (id, value) in rows {
            let qualifies = match tenth {
                None => true,
                Some(limit) if ascending => value <= limit,
                Some(limit) => value >= limit,
            };
            if !qualifies {
                continue;
            }
            let equal: i64 = equal_count.query_row(params![metric, value, tie_probe_limit], |row| row.get(0))?;
            if !mode.includes(equal) {
                continue;
            }
            let better: i64 = conn.query_row(
                &format!("SELECT COUNT(*) FROM record_metrics WHERE metric=?1 AND value{ahead}?2"),
                params![metric, value],
                |row| row.get(0),
            )?;
            result.push(BodyRecordBadge {
                body_id: id,
                metric: metric.clone(),
                rank: (better + 1) as usize,
                value,
                tied: equal > 1,
            });
        }
    }
    // Rank the moon-host category too. A host with no physical Scan may appear
    // in a leaderboard, but has no body-list badge.
    let tenth: Option<i64> = conn
        .query_row(
            &format!("{MOON_HOSTS} SELECT total FROM hosts ORDER BY total DESC LIMIT 1 OFFSET ?1"),
            [BADGE_RANK_LIMIT - 1],
            |row| row.get(0),
        )
        .optional()?;
    let mut stmt = conn.prepare(&format!(
        "{MOON_HOSTS} SELECT host_id,total FROM hosts WHERE system_address=?1 AND total>=?2 ORDER BY host_id"
    ))?;
    let hosts = stmt
        .query_map(params![address, tenth.unwrap_or(0)], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut host_equal_count =
        conn.prepare(&format!("{MOON_HOSTS} SELECT COUNT(*) FROM (SELECT 1 FROM hosts WHERE total=?1 LIMIT ?2)"))?;
    for (id, count) in hosts {
        let scanned: i64 = conn.query_row(
            "SELECT COUNT(*) FROM bodies WHERE system_address=?1 AND body_id=?2
             AND kind='Planet' AND json_extract(scan_json,'$.event')='Scan'",
            params![address, id],
            |row| row.get(0),
        )?;
        if scanned == 0 {
            continue;
        }
        let equal: i64 = host_equal_count.query_row(params![count, tie_probe_limit], |row| row.get(0))?;
        if !mode.includes(equal) {
            continue;
        }
        let better: i64 =
            conn.query_row(&format!("{MOON_HOSTS} SELECT COUNT(*) FROM hosts WHERE total>?1"), [count], |row| {
                row.get(0)
            })?;
        result.push(BodyRecordBadge {
            body_id: id,
            metric: "moon_count".into(),
            rank: (better + 1) as usize,
            value: count as f64,
            tied: equal > 1,
        });
    }
    result.sort_by(|a, b| a.body_id.cmp(&b.body_id).then(a.rank.cmp(&b.rank)).then(a.metric.cmp(&b.metric)));
    Ok(result)
}

/// Version of the ranking index that serves leaderboard pages.
const RANK_INDEX_VERSION: &str = "1";

/// Build the leaderboard page index once, inside the import transaction that
/// already reports background progress. Startup never builds it inline (the
/// connection initializer no longer creates the superseded global index);
/// until it exists pages remain correct but may scan more rows. Returns true
/// when the index was (re)built now. Measured on a 3.0 M-row owner catalog
/// copy: 3.3 s once, +59 MB net, every 100-row page <= 39 ms at any depth.
pub fn ensure_rank_indexes(tx: &Transaction<'_>, progress: &mut dyn FnMut()) -> rusqlite::Result<bool> {
    let version: Option<String> = tx
        .query_row("SELECT value FROM settings WHERE key='record_rank_index_version'", [], |row| row.get(0))
        .optional()?;
    if version.as_deref() == Some(RANK_INDEX_VERSION) {
        return Ok(false);
    }
    progress();
    // One covering index serves unfiltered, scope-only, class-only and combined
    // pages index-only (filters are evaluated inside the index while it is read
    // in value order). It supersedes the former global rank index, so it costs
    // roughly the added scope/class columns, not a second copy of every key.
    tx.execute_batch(
        "CREATE INDEX IF NOT EXISTS record_metrics_page_idx
           ON record_metrics(metric,value DESC,body_scope,planet_class);
         DROP INDEX IF EXISTS record_metrics_global_rank_idx;",
    )?;
    tx.execute(
        "INSERT INTO settings(key,value) VALUES('record_rank_index_version',?1)
         ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        [RANK_INDEX_VERSION],
    )?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use RecordBadgeMode::{All, Notable, Off, Unique};

    fn leaderboard(
        path: &Path,
        metric: &str,
        scope: &str,
        class: Option<&str>,
        ascending: bool,
    ) -> Result<RecordLeaderboard, String> {
        leaderboard_page(path, metric, scope, class, ascending, 0, 5)
    }

    fn fixture() -> (std::path::PathBuf, Connection) {
        let id = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let file = std::env::temp_dir().join(format!("orr-records-{}-{id}.db", std::process::id()));
        crate::catalog::initialize(&file).unwrap();
        let conn = Connection::open(&file).unwrap();
        (file, conn)
    }

    fn body(tx: &Transaction<'_>, address: &str, system: &str, id: i64, name: &str, kind: &str, scan: Value) {
        tx.execute("INSERT OR IGNORE INTO systems(address,name,updated_at) VALUES(?1,?2,'')", params![address, system])
            .unwrap();
        tx.execute(
            "INSERT INTO bodies(system_address,body_id,name,kind,scan_json) VALUES(?1,?2,?3,?4,?5)
             ON CONFLICT(system_address,body_id) DO UPDATE SET scan_json=excluded.scan_json",
            params![address, id, name, kind, scan.to_string()],
        )
        .unwrap();
        update_body(tx, address, id, kind, &scan).unwrap();
    }

    #[test]
    fn discovery_records_are_threshold_independent_and_refresh_dependent_rows() {
        use serde_json::json;
        let (file, mut conn) = fixture();
        let address = "18446744073709551610";
        let tx = conn.transaction().unwrap();
        body(
            &tx,
            address,
            "QA",
            2,
            "QA 2",
            "Planet",
            json!({
                "event":"Scan","BodyName":"QA 2","Radius":100,"Landable":true,
                "SurfaceGravity":9.80665,"TidalLock":false,"RotationPeriod":-86400,
                "SemiMajorAxis":10000,"Eccentricity":0.0,"Parents":[{"Planet":1}],
                "Materials":{"carbon":1,"vanadium":2},
                "FSSSignals":[{"Type":"$SAA_SignalType_Guardian;","Count":2}],
                "SAAObservations":[{"BodyName":"QA 2","Signals":[{"Type":"Guardian","Count":2}]}]
            }),
        );
        crate::system_records::refresh(&tx, address).unwrap();
        let value = |id: i64, metric: &str| -> Option<f64> {
            tx.query_row(
                "SELECT value FROM record_metrics WHERE system_address=?1 AND body_id=?2 AND metric=?3",
                params![address, id, metric],
                |row| row.get(0),
            )
            .optional()
            .unwrap()
        };
        let count = |metric: &str| -> Option<f64> {
            tx.query_row(
                "SELECT value FROM record_system_metrics WHERE system_address=?1 AND metric=?2",
                params![address, metric],
                |row| row.get(0),
            )
            .optional()
            .unwrap()
        };
        assert_eq!(value(2, "world_landable_radius"), Some(100.0));
        assert_eq!(value(2, "world_landable_gravity"), Some(9.80665));
        assert_eq!(value(2, "world_landable_eccentricity"), Some(0.0));
        assert_eq!(value(2, "world_nonlocked_rotation_period"), Some(86400.0));
        assert_eq!(value(2, "world_guardian_signals"), Some(2.0));
        assert_eq!(count("system_guardian_signals"), Some(2.0));
        assert_eq!(count("system_fsd_material_coverage"), Some(2.0));
        assert_eq!(value(2, "world_rel_parent_ratio"), None);
        body(
            &tx,
            address,
            "QA",
            1,
            "QA 1",
            "Planet",
            json!({
                "event":"Scan","Radius":1000,"Rings":[{"Name":"QA A Ring","InnerRad":2000,"OuterRad":3000},
                {"Name":"QA B Ring","InnerRad":4000,"OuterRad":4500}]
            }),
        );
        crate::system_records::refresh(&tx, address).unwrap();
        assert_eq!(value(2, "world_rel_parent_ratio"), Some(10.0));
        assert_eq!(value(2, "world_rel_ring_clearance"), Some(5400.0));
        assert_eq!(value(1, "world_rel_ring_width_max"), Some(1.0));
        assert_eq!(value(1, "world_rel_ring_width_min"), Some(0.5));
        body(&tx, address, "QA", 1, "QA 1", "Planet", json!({"event":"Scan","Radius":1000,"Rings":[]}));
        crate::system_records::refresh(&tx, address).unwrap();
        assert_eq!(value(2, "world_rel_ring_clearance"), None);
        assert_eq!(value(1, "world_rel_ring_width_min"), None);
        body(
            &tx,
            address,
            "QA",
            2,
            "QA 2",
            "Planet",
            json!({
                "event":"Scan","Radius":100,"Landable":false,"TidalLock":true,
                "Materials":{"carbon":1},"FSSSignals":[{"Type":"Guardian artifact","Count":7}]
            }),
        );
        crate::system_records::refresh(&tx, address).unwrap();
        assert_eq!(value(2, "world_landable_radius"), None);
        assert_eq!(value(2, "world_nonlocked_rotation_period"), None);
        assert_eq!(value(2, "world_guardian_signals"), None);
        assert_eq!(value(2, "world_rel_parent_ratio"), None);
        assert_eq!(count("system_fsd_material_coverage"), None);
        tx.commit().unwrap();
        drop(conn);
        let _ = std::fs::remove_file(file);
    }

    #[test]
    fn discovery_record_migration_rebuilds_pair_ranks_and_navigation_once() {
        use serde_json::json;
        let (file, mut conn) = fixture();
        let tx = conn.transaction().unwrap();
        let addresses = ["18446744073709551610", "18446744073709551611", "18446744073709551612"];
        for (address, axis) in addresses.into_iter().zip([100000.0, 100000.0, 200000.0]) {
            for (id, mean) in [(1, 0.0), (2, 180.0)] {
                body(
                    &tx,
                    address,
                    "Binary",
                    id,
                    "Component",
                    "Planet",
                    json!({
                        "event":"Scan","Radius":1000,"MassEM":1.0,"SemiMajorAxis":axis,
                        "Eccentricity":0.0,"OrbitalPeriod":10000,"OrbitalInclination":0,
                        "AscendingNode":0,"Periapsis":0,"MeanAnomaly":mean,
                        "MeanAnomalyTimestamp":"2026-12-03T00:00:00Z","Parents":[{"Null":0}]
                    }),
                );
            }
        }
        tx.execute_batch(
            "INSERT OR REPLACE INTO settings(key,value) VALUES('record_metrics_version','2'),
              ('record_system_counts_version','1');",
        )
        .unwrap();
        assert!(backfill_with_progress(&tx, &mut |_, _| {}).unwrap());
        crate::system_records::backfill_with_progress(&tx, &mut |_, _| {}).unwrap();
        assert!(!backfill_with_progress(&tx, &mut |_, _| {}).unwrap());
        crate::system_records::backfill_with_progress(&tx, &mut |_, _| {}).unwrap();
        let metric = "world_rel_binary_periapsis";
        for (offset, rank, tied) in [(0, 1, true), (1, 1, true), (2, 3, false)] {
            let board = leaderboard_in(&tx, metric, "all", "", true, offset, 1).unwrap();
            assert_eq!(board.qualifying_bodies, 3);
            assert_eq!(board.entries[0].system_address, addresses[offset as usize]);
            assert_eq!(board.entries[0].body_id, Some(1));
            assert_eq!(board.entries[0].rank, rank);
            assert_eq!(board.entries[0].tied, tied);
        }
        let position = position_in(&tx, metric, "all", "", true, addresses[1], 1).unwrap();
        assert_eq!(position.index, Some(1));
        assert_eq!(position.rank, Some(1));
        assert!(position.tied);
        assert_eq!(position_in(&tx, metric, "all", "", true, addresses[1], 2).unwrap().rank, None);
        assert_eq!(leaderboard_in(&tx, metric, "moon", "", true, 0, 1).unwrap().qualifying_bodies, 0);
        let badges = badges_in(&tx, addresses[0], All).unwrap();
        assert!(badges.iter().any(|b| b.metric == metric && b.body_id == 1 && b.rank == 1 && b.tied));
        assert!(!badges.iter().any(|b| b.metric == metric && b.body_id == 2));
        tx.commit().unwrap();
        drop(conn);
        let _ = std::fs::remove_file(file);
    }

    #[test]
    fn top_five_badges_are_indexed_and_use_competition_ranks_for_ties() {
        let (file, mut conn) = fixture();
        let tx = conn.transaction().unwrap();
        for (address, id, temp) in
            [("9007199254740993", 1, 400.0), ("9007199254740994", 2, 400.0), ("9007199254740995", 3, 350.0)]
        {
            body(
                &tx,
                address,
                "Ranked",
                id,
                &format!("Ranked {id}"),
                "Planet",
                serde_json::json!({
                    "event":"Scan","PlanetClass":"Rocky body","Parents":[{"Star":0}],
                    "SurfaceTemperature":temp
                }),
            );
        }
        tx.commit().unwrap();
        let first = badges(&file, "9007199254740993", All).unwrap();
        let tied = first.iter().find(|item| item.metric == "world_temperature").unwrap();
        assert_eq!(tied.rank, 1);
        assert!(tied.tied);
        let third = badges(&file, "9007199254740995", All).unwrap();
        let below = third.iter().find(|item| item.metric == "world_temperature").unwrap();
        assert_eq!(below.rank, 3);
        assert!(!below.tied);
        assert_eq!(below.body_id, 3);
        assert!(badges(&file, "9", All).unwrap().is_empty());
        drop(conn);
        let _ = std::fs::remove_file(file);
    }

    #[test]
    #[ignore = "Optional owner-copy benchmark; requires ORBITOGRAPHER_RECORDS_BENCH_DB"]
    fn benchmark_record_badge_queries_on_catalog_copy() {
        let path = std::path::PathBuf::from(
            std::env::var("ORBITOGRAPHER_RECORDS_BENCH_DB")
                .expect("Set ORBITOGRAPHER_RECORDS_BENCH_DB to an isolated copy"),
        );
        let conn = rusqlite::Connection::open_with_flags(&path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        let address: Option<String> = conn
            .query_row("SELECT system_address FROM bodies ORDER BY system_address LIMIT 1", [], |row| row.get(0))
            .optional()
            .unwrap();
        let Some(address) = address else {
            return;
        };
        benchmark_badge_modes(&path, &address);
    }

    fn benchmark_badge_modes(path: &Path, address: &str) {
        for (label, mode) in [("All", All), ("Notable", Notable), ("Unique", Unique)] {
            let start = std::time::Instant::now();
            let rows = badges(path, address, mode).unwrap();
            println!("{label} badge query: {} badges in {:.1} ms", rows.len(), start.elapsed().as_secs_f64() * 1000.0);
        }
    }

    #[test]
    fn journal_metrics_are_unique_by_exact_identity_and_reclassify_on_rescan() {
        let (file, mut conn) = fixture();
        let first = "18446744073709551610";
        let second = "18446744073709551611";
        let tx = conn.transaction().unwrap();
        body(
            &tx,
            first,
            "First",
            1,
            "First 1",
            "Planet",
            serde_json::json!({
              "event":"Scan","PlanetClass":"Rocky body","Parents":[{"Star":0}],"SurfaceTemperature":1200.0,
              "Radius":12000000.0,"MassEM":20.0,"SurfaceGravity":19.0,
              "SurfacePressure":200000.0,
              "AtmosphereComposition":[{"Name":"Oxygen","Percent":12.5}],
              "Materials":[{"Name":"Iron","Percent":30.0}],
              "Composition":{"Metal":0.5},
              "RotationPeriod":86400.0,"OrbitalInclination":0.25,
              "FSSSignals":[{"Type":"Biological","Count":4}],
              "OrganicObservations":[
                {"Species":"Bacterium","Variant":"alpha","ScanType":"Log"},
                {"Species":"Bacterium","Variant":"alpha","ScanType":"Analyse"},
                {"Species":"Fungoida","Variant":"beta","ScanType":"Log"}],
              "Rings":[{"Name":"First 1 A Ring","InnerRad":10000000.0,
                "OuterRad":20000000.0,"MassMT":5000.0}]
            }),
        );
        body(
            &tx,
            second,
            "Second",
            1,
            "Second 1",
            "Planet",
            serde_json::json!({
              "event":"Scan","PlanetClass":"Icy body","Parents":[{"Star":0}],"SurfaceTemperature":800.0,
              "Radius":8000000.0,"MassEM":9.0
            }),
        );
        body(
            &tx,
            first,
            "First",
            2,
            "No scan",
            "Unknown",
            serde_json::json!({
              "event":"ScanOrganic","SurfaceTemperature":9999.0,"Radius":9999999.0
            }),
        );
        tx.commit().unwrap();
        let ranked = leaderboard(&file, "world_temperature", "all", None, false).unwrap();
        assert_eq!(ranked.qualifying_bodies, 2);
        assert_eq!(ranked.entries[0].system_address, first);
        assert_eq!(ranked.entries[0].body_id, Some(1));
        let rocky = leaderboard(&file, "world_radius", "planet", Some("Rocky body"), false).unwrap();
        assert_eq!(rocky.qualifying_bodies, 1);
        let moon = leaderboard(&file, "world_radius", "moon", None, false).unwrap();
        assert_eq!(moon.qualifying_bodies, 0);
        let atmos = leaderboard(&file, "atmos_oxygen", "all", None, false).unwrap();
        assert_eq!(atmos.entries[0].value, 12.5);
        assert_eq!(leaderboard(&file, "partial_oxygen", "all", None, false).unwrap().entries[0].value, 25000.0);
        assert!(leaderboard(&file, "world_density", "all", None, false).unwrap().entries[0].value > 0.0);
        assert!(leaderboard(&file, "material_iron", "all", None, false).unwrap().entries.len() == 1);
        assert!(leaderboard(&file, "solid_metal", "all", None, false).unwrap().entries.len() == 1);
        assert_eq!(leaderboard(&file, "world_biological_signals", "all", None, false).unwrap().entries[0].value, 4.0);
        assert_eq!(leaderboard(&file, "world_organic_species", "all", None, false).unwrap().entries[0].value, 2.0);
        assert_eq!(leaderboard(&file, "world_organic_variants", "all", None, false).unwrap().entries[0].value, 2.0);
        assert!(
            leaderboard(&file, "world_equatorial_speed_derived", "all", None, false).unwrap().entries[0].value > 0.0
        );
        assert!(leaderboard(&file, "world_ring_density_derived", "all", None, false).unwrap().entries[0].value > 0.0);
        assert_eq!(leaderboard(&file, "world_orbital_inclination", "all", None, false).unwrap().entries[0].value, 0.25);
        assert!(leaderboard(&file, "world_temperature;DROP TABLE systems", "all", None, false).is_err());
        let tx = conn.transaction().unwrap();
        body(
            &tx,
            first,
            "First",
            1,
            "First 1",
            "Planet",
            serde_json::json!({
              "event":"Scan","PlanetClass":"Rocky body","Parents":[{"Star":0}],"SurfaceTemperature":500.0,"Radius":11000000.0
            }),
        );
        tx.commit().unwrap();
        let reranked = leaderboard(&file, "world_temperature", "all", None, false).unwrap();
        assert_eq!(reranked.qualifying_bodies, 2);
        assert_eq!(reranked.entries[0].system_address, second, "same body rescan replaces its indexed value");
        drop(conn);
        let _ = std::fs::remove_file(file);
    }

    #[test]
    fn most_moons_counts_distinct_scans_not_total_unknown_or_duplicate_journals() {
        let (file, mut conn) = fixture();
        let addr = "9007199254740995";
        let tx = conn.transaction().unwrap();
        body(
            &tx,
            addr,
            "Moon World",
            10,
            "Host 10",
            "Planet",
            serde_json::json!({
              "event":"Scan","PlanetClass":"Sudarsky class II gas giant","Radius":70000000
            }),
        );
        body(
            &tx,
            addr,
            "Moon World",
            20,
            "Host 20",
            "Planet",
            serde_json::json!({
              "event":"Scan","PlanetClass":"Sudarsky class III gas giant"
            }),
        );
        for id in [101, 102, 103] {
            let scan = serde_json::json!({"event":"Scan","PlanetClass":"Icy body",
              "Parents":[{"Planet":10},{"Star":0}]});
            body(&tx, addr, "Moon World", id, &format!("Moon {id}"), "Planet", scan.clone());
            body(&tx, addr, "Moon World", id, &format!("Moon {id}"), "Planet", scan);
        }
        for id in [201, 202] {
            body(
                &tx,
                addr,
                "Moon World",
                id,
                &format!("Moon {id}"),
                "Planet",
                serde_json::json!({"event":"Scan","PlanetClass":"Rocky body",
                "Parents":[{"Null":55},{"Planet":20},{"Star":0}]}),
            );
        }
        // Host missing its own scan: still counted with an explicit missing-host label.
        body(
            &tx,
            addr,
            "Moon World",
            301,
            "Unscanned-host moon",
            "Planet",
            serde_json::json!({"event":"Scan","PlanetClass":"Icy body","Parents":[{"Planet":99}]}),
        );
        // These cannot be assigned to a planetary host.
        body(
            &tx,
            addr,
            "Moon World",
            401,
            "Unknown parent",
            "Planet",
            serde_json::json!({"event":"Scan","Parents":[{"Unknown":12},{"Planet":10}]}),
        );
        body(
            &tx,
            addr,
            "Moon World",
            402,
            "Planetary orbit",
            "Planet",
            serde_json::json!({"event":"Scan","Parents":[{"Star":0}]}),
        );
        body(
            &tx,
            addr,
            "Moon World",
            403,
            "Signals only",
            "Unknown",
            serde_json::json!({"event":"FSSBodySignals","Parents":[{"Planet":10}]}),
        );
        tx.commit().unwrap();

        let ranked = leaderboard(&file, "moon_count", "all", None, false).unwrap();
        assert_eq!(ranked.qualifying_bodies, 3);
        assert_eq!(ranked.entries.iter().map(|e| e.value as i64).collect::<Vec<_>>(), vec![3, 2, 1]);
        assert_eq!(ranked.entries[0].body_id, Some(10));
        assert_eq!(ranked.entries[1].body_id, Some(20));
        assert_eq!(ranked.entries[2].body_id, Some(99));
        assert!(!ranked.entries[2].body_scanned);
        assert!(ranked.entries[2].body_name.contains("Unscanned host"));
        let list = available(&file).unwrap();
        assert!(list.iter().any(|r| r.metric == "moon_count" && r.qualifying_bodies == 3));
        assert!(leaderboard(&file, "moon_count", "star", None, false).unwrap().entries.is_empty());
        drop(conn);
        let _ = std::fs::remove_file(file);
    }

    #[test]
    fn stable_ties_and_missing_values_do_not_create_false_records() {
        let (file, mut conn) = fixture();
        let tx = conn.transaction().unwrap();
        for (address, name, temperature) in
            [("9", "System 9", 300.0), ("10", "System 10", 300.0), ("11", "System 11", 250.0)]
        {
            body(
                &tx,
                address,
                name,
                1,
                "Rocky 1",
                "Planet",
                serde_json::json!({
                  "event":"Scan","PlanetClass":"Rocky body","SurfaceTemperature":temperature
                }),
            );
        }
        body(
            &tx,
            "9",
            "System 9",
            2,
            "Unmeasured",
            "Planet",
            serde_json::json!({
              "event":"Scan","PlanetClass":"Rocky body","SurfaceTemperature":null
            }),
        );
        tx.commit().unwrap();
        let ranked = leaderboard(&file, "world_temperature", "all", None, false).unwrap();
        assert_eq!(ranked.qualifying_bodies, 3);
        assert_eq!(ranked.entries[0].value, ranked.entries[1].value);
        assert_eq!(ranked.entries[0].system_address, "10", "ties sort by exact decimal TEXT deterministically");
        let ascending = leaderboard(&file, "world_temperature", "all", None, true).unwrap();
        assert_eq!(ascending.entries[0].system_address, "11");
        drop(conn);
        let _ = std::fs::remove_file(file);
    }
    /// Issue #162 fixture: `values[i]` becomes the SurfaceTemperature of body
    /// 1 in system "9007199254741000+i" (exact decimal TEXT beyond 2^53).
    fn temperature_population(values: &[f64]) -> (std::path::PathBuf, Connection) {
        let (file, mut conn) = fixture();
        let tx = conn.transaction().unwrap();
        for (index, temperature) in values.iter().enumerate() {
            let address = (9007199254741000_u64 + index as u64).to_string();
            body(
                &tx,
                &address,
                &format!("Ranked {index}"),
                1,
                &format!("Ranked {index} 1"),
                "Planet",
                serde_json::json!({
                  "event":"Scan","PlanetClass":if index % 2 == 0 { "Rocky body" } else { "Icy body" },
                  "Parents":[{"Star":0}],"SurfaceTemperature":temperature
                }),
            );
        }
        tx.commit().unwrap();
        (file, conn)
    }

    /// Reference competition ranks computed over the COMPLETE list.
    fn reference_ranks(values: &[f64]) -> Vec<(i64, bool)> {
        values
            .iter()
            .map(|value| {
                let better = values.iter().filter(|other| *other > value).count() as i64;
                let equal = values.iter().filter(|other| *other == value).count();
                (better + 1, equal > 1)
            })
            .collect()
    }

    #[test]
    fn paged_leaderboards_cover_every_record_once_with_ranks_across_page_edges() {
        // Tie groups straddle page boundaries of 4: positions 2-5, 7-8 and 11-13.
        let values = [900.0, 800.0, 700.0, 700.0, 700.0, 700.0, 650.0, 600.0, 600.0, 550.0, 500.0, 400.0, 400.0, 400.0];
        let (file, conn) = temperature_population(&values);
        let mut sorted = values.to_vec();
        sorted.sort_by(|a, b| b.partial_cmp(a).unwrap());
        let expected = reference_ranks(&sorted);
        let mut seen = Vec::new();
        let mut offset = 0;
        loop {
            let page = leaderboard_page(&file, "world_temperature", "all", None, false, offset, 4).unwrap();
            assert_eq!(page.qualifying_bodies, values.len() as i64);
            assert_eq!(page.offset, offset);
            if page.entries.is_empty() {
                break;
            }
            for (index, entry) in page.entries.iter().enumerate() {
                let position = offset as usize + index;
                assert_eq!(entry.value, sorted[position]);
                assert_eq!((entry.rank, entry.tied), expected[position], "position {position}");
                seen.push((entry.system_address.clone(), entry.body_id));
            }
            offset += page.entries.len() as i64;
        }
        assert_eq!(seen.len(), values.len(), "no skipped rows");
        let unique: std::collections::BTreeSet<_> = seen.iter().cloned().collect();
        assert_eq!(unique.len(), values.len(), "no duplicate rows between pages");
        // Equal values keep a deterministic exact-TEXT secondary order.
        let ties: Vec<_> = seen[2..6].iter().map(|(address, _)| address.clone()).collect();
        let mut ordered = ties.clone();
        ordered.sort();
        assert_eq!(ties, ordered);
        // A page that starts in the middle of a tie group still ranks from the full population.
        let middle = leaderboard_page(&file, "world_temperature", "all", None, false, 4, 3).unwrap();
        assert_eq!(
            middle.entries.iter().map(|e| (e.rank, e.tied)).collect::<Vec<_>>(),
            vec![(3, true), (3, true), (7, false)]
        );
        // Ascending ranking reuses the same competition rules.
        let low = leaderboard_page(&file, "world_temperature", "all", None, true, 0, 4).unwrap();
        assert_eq!(low.entries.iter().map(|e| e.rank).collect::<Vec<_>>(), vec![1, 1, 1, 4]);
        // Filters rank only their own population; offsets past the end are empty.
        let rocky = leaderboard_page(&file, "world_temperature", "all", Some("Rocky body"), false, 0, 50).unwrap();
        assert_eq!(rocky.qualifying_bodies, 7);
        assert_eq!(rocky.entries.len(), 7);
        assert!(rocky.entries.iter().all(|e| e.planet_class.as_deref() == Some("Rocky body")));
        assert!(leaderboard_page(&file, "world_temperature", "all", None, false, 99, 10).unwrap().entries.is_empty());
        // Bounded requests only.
        assert!(leaderboard_page(&file, "world_temperature", "all", None, false, 0, 0).is_err());
        assert!(leaderboard_page(&file, "world_temperature", "all", None, false, 0, MAX_RECORD_PAGE + 1).is_err());
        assert!(leaderboard_page(&file, "world_temperature", "all", None, false, -1, 10).is_err());
        drop(conn);
        let _ = std::fs::remove_file(file);
    }

    #[test]
    fn badges_include_every_tie_at_tenth_and_exclude_rank_eleven() {
        // Ranks: 1..8 unique, then four bodies tied at 9 (all <= 10), then rank 13.
        let values = [990.0, 980.0, 970.0, 960.0, 950.0, 940.0, 930.0, 920.0, 900.0, 900.0, 900.0, 900.0, 100.0];
        let (file, conn) = temperature_population(&values);
        let badge = |index: usize| {
            badges(&file, &(9007199254741000_u64 + index as u64).to_string(), All)
                .unwrap()
                .into_iter()
                .find(|badge| badge.metric == "world_temperature")
        };
        let first = badge(0).unwrap();
        assert_eq!((first.rank, first.tied), (1, false));
        for index in 8..12 {
            let tied = badge(index).expect("every body tied at ninth/tenth place qualifies");
            assert_eq!((tied.rank, tied.tied), (9, true));
        }
        assert!(badge(12).is_none(), "rank 13 is outside the top ten");
        drop(conn);
        let _ = std::fs::remove_file(file);

        // An eleventh distinct value is excluded; a tie AT tenth is included.
        let values = [20.0, 19.0, 18.0, 17.0, 16.0, 15.0, 14.0, 13.0, 12.0, 11.0, 11.0, 10.0];
        let (file, conn) = temperature_population(&values);
        let rank_of = |index: usize, mode| {
            badges(&file, &(9007199254741000_u64 + index as u64).to_string(), mode)
                .unwrap()
                .into_iter()
                .find(|badge| badge.metric == "world_temperature")
                .map(|badge| (badge.rank, badge.tied))
        };
        for mode in [All, Notable] {
            assert_eq!(rank_of(9, mode), Some((10, true)));
            assert_eq!(rank_of(10, mode), Some((10, true)));
        }
        assert_eq!(rank_of(9, Unique), None);
        for mode in [All, Notable, Unique] {
            assert_eq!(rank_of(11, mode), None, "competition rank 12");
        }
        drop(conn);
        let _ = std::fs::remove_file(file);

        let values: Vec<_> = (1..=11).rev().map(f64::from).collect();
        let (file, conn) = temperature_population(&values);
        for mode in [All, Notable, Unique] {
            let read = |address| badges(&file, address, mode).unwrap();
            assert!(read("9007199254741009").iter().any(|b| b.metric == "world_temperature" && b.rank == 10));
            assert!(!read("9007199254741010").iter().any(|b| b.metric == "world_temperature"));
        }
        drop(conn);
        let _ = std::fs::remove_file(file);
    }

    #[test]
    fn badge_modes_count_exact_values_across_scopes_and_systems() {
        let (file, mut conn) = fixture();
        let tx = conn.transaction().unwrap();
        ensure_rank_indexes(&tx, &mut || {}).unwrap();
        for (metric, holders) in [
            ("star_abs_magnitude", 1),
            ("world_temperature", 2),
            ("atmo_hydrogen", 10),
            ("solid_metal", 11),
            ("atmo_nitrogen", 10_000),
        ] {
            let mut insert = tx.prepare("INSERT INTO record_metrics VALUES(?1,7,?2,100.0,?3,?4)").unwrap();
            for i in 0..holders {
                let address = (18446744073709540000_u64 + i).to_string();
                let (scope, class) = match (metric, i) {
                    ("star_abs_magnitude", _) => ("star", None),
                    (_, 0) => ("planet", Some("Rocky body")),
                    _ => ("moon", Some("Icy body")),
                };
                insert.execute(params![address, metric, scope, class]).unwrap();
            }
        }
        tx.commit().unwrap();
        let read = |mode| {
            badges(&file, "18446744073709540000", mode)
                .unwrap()
                .into_iter()
                .map(|b| {
                    assert_eq!((b.body_id, b.rank, b.value), (7, 1, 100.0));
                    (b.metric, b.tied)
                })
                .collect::<Vec<_>>()
        };
        assert_eq!(
            read(All),
            [
                ("atmo_hydrogen".into(), true),
                ("atmo_nitrogen".into(), true),
                ("solid_metal".into(), true),
                ("star_abs_magnitude".into(), false),
                ("world_temperature".into(), true),
            ]
        );
        assert_eq!(
            read(Notable),
            [("atmo_hydrogen".into(), true), ("star_abs_magnitude".into(), false), ("world_temperature".into(), true),]
        );
        assert_eq!(read(Unique), [("star_abs_magnitude".into(), false)]);
        let neighbor = badges(&file, "18446744073709540001", All).unwrap();
        assert_eq!(neighbor.len(), 4, "neighbor address reuses BodyID but has a different metric set");
        assert!(badges(&file.with_extension("does-not-exist"), "18446744073709540000", Off).unwrap().is_empty());
        let plan: String = conn
            .query_row(
                "EXPLAIN QUERY PLAN SELECT 1 FROM record_metrics WHERE metric=?1 AND value=?2 LIMIT ?3",
                params!["atmo_nitrogen", 100.0, 11],
                |row| row.get(3),
            )
            .unwrap();
        assert!(
            plan.contains("COVERING INDEX record_metrics_page_idx") && plan.contains("metric=? AND value=?"),
            "{plan}"
        );
        drop(conn);
        let _ = std::fs::remove_file(file);
    }

    #[test]
    fn moon_badges_use_complete_host_population_and_require_an_exact_scanned_host() {
        let (file, mut conn) = fixture();
        let tx = conn.transaction().unwrap();
        let scanned = "18446744073709550000";
        body(&tx, scanned, "Scanned", 1, "Scanned 1", "Planet", serde_json::json!({"event":"Scan"}));
        let add_host = |address: &str, host: i64, moons: i64| {
            for moon in 0..moons {
                tx.execute("INSERT INTO record_moon_links VALUES(?1,?2,?3)", params![address, host * 10 + moon, host])
                    .unwrap();
            }
        };
        add_host(scanned, 1, 2);
        add_host(scanned, 2, 3);
        tx.commit().unwrap();
        let read = |mode| {
            let rows = badges(&file, scanned, mode).unwrap();
            assert!(rows.iter().all(|b| b.metric == "moon_count" && b.body_id == 1 && b.rank == 2));
            rows
        };
        assert!(!read(Unique)[0].tied);
        for i in 1..=10 {
            let other = (18446744073709550000_u64 + i).to_string();
            conn.execute("INSERT INTO record_moon_links VALUES(?1,10,1),(?1,11,1)", [other]).unwrap();
            if i == 1 {
                assert!(read(Unique).is_empty());
            }
            if i == 9 {
                assert!(read(Notable)[0].tied);
            }
        }
        assert!(read(Notable).is_empty());
        assert!(read(All)[0].tied);
        assert!(badges(&file, "18446744073709550001", All).unwrap().is_empty());
        drop(conn);
        let _ = std::fs::remove_file(file);
    }

    #[test]
    fn rank_index_migration_serves_filtered_pages_without_full_sorts() {
        let (file, mut conn) = temperature_population(&[1.0, 2.0, 3.0]);
        let tx = conn.transaction().unwrap();
        let mut calls = 0;
        assert!(ensure_rank_indexes(&tx, &mut || calls += 1).unwrap());
        assert!(!ensure_rank_indexes(&tx, &mut || calls += 1).unwrap(), "built once per version");
        tx.commit().unwrap();
        assert_eq!(calls, 1);
        for (scope, class) in [("all", ""), ("planet", ""), ("all", "Rocky body"), ("moon", "Icy body")] {
            let (filter, mut binds) = body_population("world_temperature", scope, class);
            binds.push(SqlValue::Integer(10));
            binds.push(SqlValue::Integer(0));
            let next = binds.len() - 1;
            let sql = format!(
                "EXPLAIN QUERY PLAN SELECT system_address,body_id,value FROM record_metrics WHERE {filter}
                 ORDER BY value DESC,system_address ASC,body_id ASC LIMIT ?{next} OFFSET ?{}",
                next + 1
            );
            let mut stmt = conn.prepare(&sql).unwrap();
            let plan = stmt
                .query_map(rusqlite::params_from_iter(binds.iter()), |row| row.get::<_, String>(3))
                .unwrap()
                .collect::<rusqlite::Result<Vec<_>>>()
                .unwrap()
                .join(" | ");
            assert!(plan.contains("USING") && plan.contains("INDEX"), "{scope}/{class}: {plan}");
            assert!(!plan.contains("USE TEMP B-TREE FOR ORDER BY"), "{scope}/{class}: {plan}");
        }
        drop(conn);
        let _ = std::fs::remove_file(file);
    }

    #[test]
    #[ignore = "Optional owner-copy benchmark; requires ORBITOGRAPHER_RECORDS_BENCH_DB"]
    fn benchmark_record_pages_on_catalog_copy() {
        let path = std::path::PathBuf::from(
            std::env::var("ORBITOGRAPHER_RECORDS_BENCH_DB")
                .expect("Set ORBITOGRAPHER_RECORDS_BENCH_DB to an isolated copy"),
        );
        let time = |label: &str, run: &mut dyn FnMut() -> usize| {
            let start = std::time::Instant::now();
            let rows = run();
            println!("{label}: {rows} rows in {:.1} ms", start.elapsed().as_secs_f64() * 1000.0);
        };
        let rows: i64 = Connection::open(&path)
            .unwrap()
            .query_row("SELECT COUNT(*) FROM record_metrics", [], |row| row.get(0))
            .unwrap();
        println!("record_metrics rows: {rows}");
        for (metric, scope, class) in [
            ("world_temperature", "all", None),
            ("world_temperature", "moon", None),
            ("world_radius", "planet", Some("Icy body")),
            ("world_radius", "all", Some("High metal content body")),
            ("moon_count", "all", None),
            ("system_scanned_bodies", "all", None),
            ("system_distance_sol", "all", None),
            ("world_landable_radius", "all", None),
            ("world_landable_gravity", "moon", None),
            ("world_landable_eccentricity", "all", None),
            ("world_nonlocked_rotation_period", "all", None),
            ("world_rel_ring_width_max", "all", None),
            ("world_rel_ring_width_min", "all", None),
            ("world_rel_parent_ratio", "all", None),
            ("world_rel_ring_clearance", "all", None),
            ("world_rel_belt_clearance", "all", None),
            ("world_rel_binary_periapsis", "all", None),
            ("world_rel_binary_radius_ratio", "all", None),
            ("world_rel_irradiation_ratio", "all", None),
            ("star_rel_ring_width_max", "star", None),
            ("star_rel_ring_width_min", "star", None),
            ("star_rel_parent_ratio", "star", None),
            ("star_rel_ring_clearance", "star", None),
            ("star_rel_belt_clearance", "star", None),
            ("star_rel_binary_periapsis", "star", None),
            ("star_rel_binary_radius_ratio", "star", None),
            ("world_guardian_signals", "all", None),
            ("system_guardian_signals", "all", None),
            ("system_fsd_material_coverage", "all", None),
        ] {
            let ascending = badge_ascending(metric);
            let first = leaderboard_page(&path, metric, scope, class, ascending, 0, 100).unwrap();
            let total = first.qualifying_bodies;
            for offset in [0, total / 2, (total - 100).max(0)] {
                time(&format!("{metric}/{scope}/{class:?} offset {offset} of {total}"), &mut || {
                    leaderboard_page(&path, metric, scope, class, ascending, offset, 100).unwrap().entries.len()
                });
            }
        }
        let address: String = Connection::open(&path)
            .unwrap()
            .query_row(
                "SELECT system_address FROM record_metrics GROUP BY system_address ORDER BY COUNT(*) DESC LIMIT 1",
                [],
                |row| row.get(0),
            )
            .unwrap();
        println!("Badge queries for the system with the most indexed values:");
        benchmark_badge_modes(&path, &address);
    }
    /// Issue #162 F03: a journal commit between the statements of one response
    /// (count, page rows, rank counts) must not leak into that response.
    #[test]
    fn one_response_reads_one_snapshot_despite_a_concurrent_commit() {
        let values = [500.0, 400.0, 400.0, 300.0];
        let (file, conn) = temperature_population(&values);
        // Moon-host and system-level inputs too.
        conn.execute_batch(
            "INSERT INTO record_moon_links(system_address,moon_id,host_id) VALUES('9007199254741000',50,1),('9007199254741001',51,1);
             INSERT INTO record_system_metrics(system_address,metric,value) VALUES('9007199254741000','system_scanned_bodies',4);",
        )
        .unwrap();
        let mut reader = Connection::open(&file).unwrap();
        let snapshot = reader.transaction_with_behavior(TransactionBehavior::Deferred).unwrap();
        let generation = record_generation(&snapshot).unwrap();
        // Another connection commits a new leader in every population.
        let mut writer = Connection::open(&file).unwrap();
        let tx = writer.transaction().unwrap();
        body(
            &tx,
            "9007199254742000",
            "New",
            1,
            "New 1",
            "Planet",
            serde_json::json!({"event":"Scan","PlanetClass":"Rocky body","Parents":[{"Star":0}],"SurfaceTemperature":900.0}),
        );
        tx.execute_batch(
            "INSERT INTO record_moon_links(system_address,moon_id,host_id) VALUES('9007199254742000',60,1),('9007199254742000',61,1),('9007199254742000',62,1);
             INSERT INTO record_system_metrics(system_address,metric,value) VALUES('9007199254742000','system_scanned_bodies',99);",
        )
        .unwrap();
        bump_record_generation(&tx).unwrap();
        tx.commit().unwrap();
        // Every statement in the open snapshot still sees the old state.
        let old = leaderboard_in(&snapshot, "world_temperature", "all", "", false, 0, 2).unwrap();
        assert_eq!(old.qualifying_bodies, 4);
        assert_eq!(
            old.entries.iter().map(|e| (e.value, e.rank, e.tied)).collect::<Vec<_>>(),
            vec![(500.0, 1, false), (400.0, 2, true)]
        );
        let mid = leaderboard_in(&snapshot, "world_temperature", "all", "", false, 2, 2).unwrap();
        assert_eq!(
            mid.entries.iter().map(|e| (e.rank, e.tied)).collect::<Vec<_>>(),
            vec![(2, true), (4, false)],
            "tie spans the page edge"
        );
        let moons = leaderboard_in(&snapshot, "moon_count", "all", "", false, 0, 10).unwrap();
        assert_eq!(moons.qualifying_bodies, 2);
        let systems = leaderboard_in(&snapshot, "system_scanned_bodies", "all", "", false, 0, 10).unwrap();
        assert_eq!(systems.qualifying_bodies, 1);
        assert!(
            badges_in(&snapshot, "9007199254742000", Notable).unwrap().is_empty(),
            "badge thresholds share the snapshot"
        );
        assert_eq!(record_generation(&snapshot).unwrap(), generation);
        drop(snapshot);
        // A new response sees the commit, with a newer generation and
        // competition ranks recomputed over the new population.
        let new = leaderboard_page(&file, "world_temperature", "all", None, false, 0, 4).unwrap();
        assert_eq!(new.generation, generation + 1);
        assert_eq!(new.qualifying_bodies, 5);
        assert_eq!(new.entries.iter().map(|e| e.rank).collect::<Vec<_>>(), vec![1, 2, 3, 3]);
        assert_eq!(leaderboard_page(&file, "moon_count", "all", None, false, 0, 10).unwrap().entries[0].value, 3.0);
        assert_eq!(
            leaderboard_page(&file, "system_scanned_bodies", "all", None, false, 0, 10).unwrap().qualifying_bodies,
            2
        );
        let badge = badges(&file, "9007199254742000", Notable).unwrap();
        assert!(badge.iter().any(|b| b.metric == "world_temperature" && b.rank == 1));
        drop(conn);
        let _ = std::fs::remove_file(file);
    }
    /// Issue #162 UI-05: badge navigation finds the holder's exact row, not
    /// rank minus one, matching the page order (ties, filters, moon hosts).
    #[test]
    fn record_position_matches_page_order_for_ties_and_filters() {
        // Ranks 1, 2, 2, 2, 5: the third tied holder is row 3 but rank 2.
        let values = [900.0, 800.0, 800.0, 800.0, 700.0];
        let (file, conn) = temperature_population(&values);
        let page = leaderboard_page(&file, "world_temperature", "all", None, false, 0, 10).unwrap();
        for (row, entry) in page.entries.iter().enumerate() {
            let at = record_position(&file, "world_temperature", "all", None, false, &entry.system_address, 1).unwrap();
            assert_eq!(at.index, Some(row as i64), "row of {}", entry.system_address);
            assert_eq!((at.rank, at.tied), (Some(entry.rank), entry.tied));
            assert_eq!(at.total, 5);
        }
        assert_eq!(page.entries[3].rank, 2, "row 3 has rank 2: rank-1 would point at the wrong row");
        // Ascending direction and a class filter (odd rows are Icy bodies).
        let ascending = leaderboard_page(&file, "world_temperature", "all", None, true, 0, 10).unwrap();
        let last = &ascending.entries[4];
        assert_eq!(
            record_position(&file, "world_temperature", "all", None, true, &last.system_address, 1).unwrap().index,
            Some(4)
        );
        let icy = leaderboard_page(&file, "world_temperature", "all", Some("Icy body"), false, 0, 10).unwrap();
        for (row, entry) in icy.entries.iter().enumerate() {
            let at =
                record_position(&file, "world_temperature", "all", Some("Icy body"), false, &entry.system_address, 1)
                    .unwrap();
            assert_eq!(at.index, Some(row as i64));
        }
        // A holder outside the filtered population, or no longer recorded, is stale.
        assert_eq!(
            record_position(&file, "world_temperature", "all", Some("Icy body"), false, "9007199254741000", 1)
                .unwrap()
                .index,
            None
        );
        assert_eq!(
            record_position(&file, "world_temperature", "all", None, false, "9007199254741000", 99).unwrap().index,
            None
        );
        assert!(record_position(&file, "world_temperature", "all", None, false, "9007'; --", 1).is_err());
        // Moon hosts: two hosts tied on two moons.
        conn.execute_batch(
            "INSERT INTO record_moon_links(system_address,moon_id,host_id) VALUES
               ('9007199254741000',50,1),('9007199254741000',51,1),
               ('9007199254741001',52,1),('9007199254741001',53,1),
               ('9007199254741002',54,1);",
        )
        .unwrap();
        let hosts = leaderboard_page(&file, "moon_count", "all", None, false, 0, 10).unwrap();
        for (row, entry) in hosts.entries.iter().enumerate() {
            let at = record_position(&file, "moon_count", "all", None, false, &entry.system_address, 1).unwrap();
            assert_eq!((at.index, at.rank, at.tied), (Some(row as i64), Some(entry.rank), entry.tied));
        }
        drop(conn);
        let _ = std::fs::remove_file(file);
    }
}
