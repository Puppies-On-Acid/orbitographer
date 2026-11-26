//! Journal-grounded personal Galactic Records. Entirely local SQLite data;
//! rank one unique SystemAddress (decimal TEXT) + BodyID, never scan events.
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde::Serialize;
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
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordLeaderboard {
    pub metric: String,
    pub qualifying_bodies: i64,
    pub entries: Vec<RecordHolder>,
}

/// One top-five record held by a real scanned body in this system.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BodyRecordBadge {
    pub body_id: i64,
    pub metric: String,
    pub rank: usize,
    pub value: f64,
    pub tied: bool,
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
         CREATE INDEX IF NOT EXISTS record_metrics_global_rank_idx
           ON record_metrics(metric,value DESC,system_address,body_id);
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
const RECORD_INDEX_VERSION: &str = "2";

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

/// A bounded and whitelisted leaderboard. 'moon_count' ranks host planets;
/// all other categories rank one cached Scan per unique SystemAddress/BodyID.
pub fn leaderboard(
    path: &Path,
    metric: &str,
    scope: &str,
    planet_class: Option<&str>,
    ascending: bool,
) -> Result<RecordLeaderboard, String> {
    if metric.len() > 64
        || metric.is_empty()
        || !metric.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
    {
        return Err("Unsupported record category".into());
    }
    if !matches!(scope, "all" | "planet" | "moon" | "star") {
        return Err("Unsupported body scope".into());
    }
    let class = planet_class.unwrap_or("");
    if class.len() > 100 {
        return Err("Planet class filter too long".into());
    }
    let conn = open_read(path).map_err(|e| e.to_string())?;
    if metric.starts_with("system_") {
        if scope != "all" && scope != "system" {
            return Ok(RecordLeaderboard { metric: metric.into(), qualifying_bodies: 0, entries: vec![] });
        }
        return crate::system_records::leaderboard(&conn, metric, ascending);
    }
    if metric == "moon_count" {
        if scope == "moon" || scope == "star" || !class.is_empty() {
            return Ok(RecordLeaderboard { metric: metric.into(), qualifying_bodies: 0, entries: vec![] });
        }
        let count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM (SELECT system_address,host_id FROM record_moon_links GROUP BY system_address,host_id)",
            [], |row| row.get(0)
        ).map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT h.system_address,s.name,h.host_id,
                    COALESCE(b.name,'Unscanned host body '||h.host_id),
                    COUNT(*) AS total, b.body_id IS NOT NULL
             FROM record_moon_links h
             JOIN systems s ON s.address=h.system_address
             LEFT JOIN bodies b ON b.system_address=h.system_address AND b.body_id=h.host_id
                AND b.kind='Planet' AND json_extract(b.scan_json,'$.event')='Scan'
             GROUP BY h.system_address,h.host_id
             ORDER BY total DESC,h.system_address ASC,h.host_id ASC LIMIT 5",
            )
            .map_err(|e| e.to_string())?;
        let entries = stmt
            .query_map([], |row| {
                Ok(RecordHolder {
                    system_address: row.get(0)?,
                    system_name: row.get(1)?,
                    body_id: Some(row.get(2)?),
                    body_name: row.get(3)?,
                    value: row.get::<_, i64>(4)? as f64,
                    body_scanned: row.get::<_, i64>(5)? != 0,
                    body_scope: "planet".into(),
                    planet_class: None,
                })
            })
            .map_err(|e| e.to_string())?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|e| e.to_string())?;
        return Ok(RecordLeaderboard { metric: metric.into(), qualifying_bodies: count, entries });
    }
    let params = params![metric, scope, class];
    let predicate = "r.metric=?1 AND (?2='all' OR r.body_scope=?2)
        AND (?3='' OR r.planet_class=?3)";
    let count: i64 = conn
        .query_row(&format!("SELECT COUNT(*) FROM record_metrics r WHERE {predicate}"), params, |row| row.get(0))
        .map_err(|e| e.to_string())?;
    // SQL direction is a fixed literal, never untrusted string interpolation.
    let direction = if ascending { "ASC" } else { "DESC" };
    let sql = format!(
        "SELECT r.system_address,s.name,r.body_id,b.name,r.value,r.body_scope,r.planet_class
         FROM record_metrics r JOIN systems s ON s.address=r.system_address
         JOIN bodies b ON b.system_address=r.system_address AND b.body_id=r.body_id
         WHERE {predicate}
         ORDER BY r.value {direction},r.system_address ASC,r.body_id ASC LIMIT 5"
    );
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let entries = stmt
        .query_map(params![metric, scope, class], |row| {
            Ok(RecordHolder {
                system_address: row.get(0)?,
                system_name: row.get(1)?,
                body_id: Some(row.get(2)?),
                body_name: row.get(3)?,
                value: row.get(4)?,
                body_scope: row.get(5)?,
                planet_class: row.get(6)?,
                body_scanned: true,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;
    Ok(RecordLeaderboard { metric: metric.into(), qualifying_bodies: count, entries })
}

/// Only fetch the first five indexed holders of each available body metric.
/// This runs on system switch (or a new journal revision), never per frame.
pub fn badges(path: &Path, address: &str) -> rusqlite::Result<Vec<BodyRecordBadge>> {
    let conn = open_read(path)?;
    let mut categories = conn.prepare("SELECT DISTINCT metric FROM record_metrics ORDER BY metric")?;
    let metrics = categories.query_map([], |row| row.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
    let mut result = Vec::new();
    for metric in metrics {
        let direction = if metric == "star_abs_magnitude" { "ASC" } else { "DESC" };
        let sql = format!(
            "SELECT system_address,body_id,value FROM record_metrics
             WHERE metric=?1 ORDER BY value {direction},system_address ASC,body_id ASC LIMIT 5"
        );
        let mut stmt = conn.prepare(&sql)?;
        let entries = stmt
            .query_map([metric.as_str()], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?, row.get::<_, f64>(2)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for (index, (system, id, value)) in entries.iter().enumerate() {
            if system != address {
                continue;
            }
            let rank = entries.iter().position(|(_, _, v)| v == value).unwrap_or(index) + 1;
            let tied = entries.iter().filter(|(_, _, v)| v == value).count() > 1;
            result.push(BodyRecordBadge { body_id: *id, metric: metric.clone(), rank, value: *value, tied });
        }
    }
    // Rank the alpha tester's moon-host category too. A host with no
    // physical Scan may appear in a leaderboard, but has no body-list badge.
    let mut stmt = conn.prepare(
        "SELECT h.system_address,h.host_id,COUNT(*) AS n
         FROM record_moon_links h GROUP BY h.system_address,h.host_id
         ORDER BY n DESC,h.system_address ASC,h.host_id ASC LIMIT 5",
    )?;
    let hosts = stmt
        .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?, row.get::<_, i64>(2)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for (index, (system, id, count)) in hosts.iter().enumerate() {
        if system != address {
            continue;
        }
        let scanned: i64 = conn.query_row(
            "SELECT COUNT(*) FROM bodies WHERE system_address=?1 AND body_id=?2
             AND kind='Planet' AND json_extract(scan_json,'$.event')='Scan'",
            params![address, id],
            |row| row.get(0),
        )?;
        if scanned == 0 {
            continue;
        }
        let rank = hosts.iter().position(|(_, _, v)| v == count).unwrap_or(index) + 1;
        result.push(BodyRecordBadge {
            body_id: *id,
            metric: "moon_count".into(),
            rank,
            value: *count as f64,
            tied: hosts.iter().filter(|(_, _, v)| v == count).count() > 1,
        });
    }
    result.sort_by(|a, b| a.body_id.cmp(&b.body_id).then(a.rank.cmp(&b.rank)).then(a.metric.cmp(&b.metric)));
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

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
        let first = badges(&file, "9007199254740993").unwrap();
        let tied = first.iter().find(|item| item.metric == "world_temperature").unwrap();
        assert_eq!(tied.rank, 1);
        assert!(tied.tied);
        let third = badges(&file, "9007199254740995").unwrap();
        let below = third.iter().find(|item| item.metric == "world_temperature").unwrap();
        assert_eq!(below.rank, 3);
        assert!(!below.tied);
        assert_eq!(below.body_id, 3);
        assert!(badges(&file, "9").unwrap().is_empty());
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
        let start = std::time::Instant::now();
        let rows = badges(&path, &address).unwrap();
        println!("Record badge query: {} badges in {} ms on a catalog copy", rows.len(), start.elapsed().as_millis());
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
}
