//! Materialized per-system exploration records, built strictly from local
//! journal-sourced cached Scans, signals, organics and validated StarPos.
//! A system only carries observed counts: absence of a journal observation
//! never establishes that an unscanned system has zero such bodies.
use std::collections::{BTreeMap, BTreeSet};

use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde_json::Value;

use crate::discovery::Kind;
use crate::records::{rank_page, OrderedRow, RecordHolder, RecordLeaderboard};

pub const DISTANCE_METRIC: &str = "system_distance_sol";
const INDEX_VERSION: &str = "2";

fn inc(counts: &mut BTreeMap<&'static str, f64>, metric: &'static str, by: f64) {
    if by > 0.0 && by.is_finite() {
        *counts.entry(metric).or_insert(0.0) += by;
    }
}
fn value_str<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}
fn satellite_host(scan: &Value) -> Option<i64> {
    let parents = scan.get("Parents")?.as_array()?;
    for item in parents {
        let obj = item.as_object()?;
        if obj.len() != 1 {
            return None;
        }
        let (kind, id) = obj.iter().next()?;
        if kind == "Null" {
            continue;
        }
        return if kind == "Planet" { id.as_i64().filter(|v| *v >= 0) } else { None };
    }
    None
}
fn direct_star(scan: &Value) -> bool {
    let Some(parents) = scan.get("Parents").and_then(Value::as_array) else {
        return false;
    };
    for item in parents {
        let Some(obj) = item.as_object() else {
            return false;
        };
        if obj.len() != 1 {
            return false;
        }
        let Some((kind, _)) = obj.iter().next() else {
            return false;
        };
        if kind == "Null" {
            continue;
        }
        return kind == "Star";
    }
    false
}
/// The journal's Signals may be repeated by FSS and SAA. Use the largest
/// observed positive count per source/body/category instead of adding copies.
pub(crate) fn signal_count(scan: &Value, species: &str) -> f64 {
    fn count_from(rows: &Value, species: &str) -> f64 {
        rows.as_array()
            .map(|items| {
                items
                    .iter()
                    .filter_map(|row| {
                        let label = row.get("Type_Localised").or_else(|| row.get("Type")).and_then(Value::as_str)?;
                        if !label.to_ascii_lowercase().contains(species) {
                            return None;
                        }
                        let n = row.get("Count")?.as_u64()?;
                        (n > 0 && n <= 1_000_000).then_some(n as f64)
                    })
                    .sum()
            })
            .unwrap_or(0.0)
    }
    let fss = scan.get("FSSSignals").map(|v| count_from(v, species)).unwrap_or(0.0);
    let saa = scan
        .get("SAAObservations")
        .and_then(Value::as_array)
        .map(|rows| {
            rows.iter()
                .filter_map(|observation| {
                    // Ring signals are not credited to the planet's own biology.
                    let name = observation.get("BodyName").and_then(Value::as_str).unwrap_or("");
                    if name.ends_with(" Ring") {
                        return None;
                    }
                    observation.get("Signals").map(|signals| count_from(signals, species))
                })
                .fold(0.0_f64, f64::max)
        })
        .unwrap_or(0.0);
    fss.max(saa)
}
/// Distinct species/variants are counted by journal identity rather than
/// each Log/Sample/Analyse stage. Count once per system across all bodies.
pub(crate) fn record_organics(scan: &Value, species: &mut BTreeSet<String>, variants: &mut BTreeSet<String>) {
    if let Some(rows) = scan.get("OrganicObservations").and_then(Value::as_array) {
        for row in rows {
            let Some(name) = value_str(row, "Species").filter(|v| !v.is_empty()) else {
                continue;
            };
            species.insert(name.to_string());
            let variant = value_str(row, "Variant").unwrap_or("");
            variants.insert(format!("{name}\u{1f}{variant}"));
        }
    }
}
fn has_rings(scan: &Value) -> bool {
    scan.get("Rings")
        .and_then(Value::as_array)
        .is_some_and(|rings| rings.iter().any(|r| value_str(r, "Name").is_some_and(|n| n.ends_with(" Ring"))))
}
fn terraformable(scan: &Value) -> bool {
    value_str(scan, "TerraformState").is_some_and(|value| {
        matches!(value.trim().to_ascii_lowercase().as_str(), "terraformable" | "candidate for terraforming")
    })
}
fn volcanic(scan: &Value) -> bool {
    value_str(scan, "Volcanism").is_some_and(|v| {
        !v.trim().is_empty() && !matches!(v.trim().to_ascii_lowercase().as_str(), "none" | "no volcanism")
    })
}

/// Update an affected system once per completed import transaction, never
/// per frame. The existing bodies_system_idx bounds work to one solar system.
pub fn refresh(tx: &Transaction<'_>, address: &str) -> rusqlite::Result<()> {
    let mut counts = BTreeMap::<&'static str, f64>::new();
    let mut species = BTreeSet::<String>::new();
    let mut variants = BTreeSet::<String>::new();
    let mut fsd_materials = 0_u8;
    // Reuse the same decoded system for counts and dependent geometry.
    let bodies = crate::discovery::load_bodies(tx, address)?;
    for body in &bodies {
        let scan = &body.scan;
        let kind = body.kind;
        if value_str(scan, "event") != Some("Scan") {
            continue;
        }
        if !matches!(kind, Kind::Star | Kind::Planet) {
            continue;
        }
        inc(&mut counts, "system_scanned_bodies", 1.0);
        if kind == Kind::Star {
            inc(&mut counts, "system_scanned_stars", 1.0);
            continue;
        }
        inc(&mut counts, "system_scanned_worlds", 1.0);
        if satellite_host(scan).is_some() {
            inc(&mut counts, "system_scanned_moons", 1.0);
        } else if direct_star(scan) {
            inc(&mut counts, "system_scanned_planets", 1.0);
        }
        if terraformable(scan) {
            inc(&mut counts, "system_terraformables", 1.0);
        }
        if has_rings(scan) {
            inc(&mut counts, "system_ringed_worlds", 1.0);
        }
        if scan.get("Landable").and_then(Value::as_bool) == Some(true) {
            inc(&mut counts, "system_landable_worlds", 1.0);
            fsd_materials |= crate::discovery::fsd_mask(scan);
        }
        let guardian = crate::discovery::guardian_count(scan);
        if (1..=1_000_000).contains(&guardian) {
            inc(&mut counts, "system_guardian_signals", guardian as f64);
        }
        if volcanic(scan) {
            inc(&mut counts, "system_volcanic_worlds", 1.0);
        }
        match value_str(scan, "PlanetClass").unwrap_or("") {
            "Earthlike body" => inc(&mut counts, "system_earthlike_worlds", 1.0),
            "Water world" => inc(&mut counts, "system_water_worlds", 1.0),
            "Ammonia world" => inc(&mut counts, "system_ammonia_worlds", 1.0),
            _ => {}
        }
        for (kind, bodies, totals) in [
            ("biological", "system_biological_worlds", "system_biological_signals"),
            ("geological", "system_geological_worlds", "system_geological_signals"),
        ] {
            let n = signal_count(scan, kind);
            if n > 0.0 {
                inc(&mut counts, bodies, 1.0);
                inc(&mut counts, totals, n);
            }
        }
        record_organics(scan, &mut species, &mut variants);
    }
    inc(&mut counts, "system_fsd_material_coverage", f64::from(fsd_materials.count_ones()));
    inc(&mut counts, "system_organic_species", species.len() as f64);
    inc(&mut counts, "system_organic_variants", variants.len() as f64);
    let moon_hosts: i64 = tx.query_row(
        "SELECT COUNT(*) FROM (SELECT DISTINCT host_id FROM record_moon_links WHERE system_address=?1)",
        [address],
        |row| row.get(0),
    )?;
    inc(&mut counts, "system_moon_hosts", moon_hosts as f64);
    tx.execute("DELETE FROM record_system_metrics WHERE system_address=?1", [address])?;
    for (metric, value) in counts {
        tx.execute(
            "INSERT INTO record_system_metrics(system_address,metric,value) VALUES(?1,?2,?3)",
            params![address, metric, value],
        )?;
    }
    crate::discovery::refresh_relationship_records(tx, address, &bodies)?;
    Ok(())
}
/// One-time backfill on existing catalogs, versioned independently of physical
/// body metric index. Does not modify imported body rows or journal cursors.
pub fn backfill_with_progress(tx: &Transaction<'_>, progress: &mut dyn FnMut(u64, u64)) -> rusqlite::Result<()> {
    let version: Option<String> = tx
        .query_row("SELECT value FROM settings WHERE key='record_system_counts_version'", [], |row| row.get(0))
        .optional()?;
    if version.as_deref() == Some(INDEX_VERSION) {
        return Ok(());
    }
    let total: i64 = tx.query_row("SELECT COUNT(*) FROM systems", [], |row| row.get(0))?;
    let total = total.max(0) as u64;
    if total > 0 {
        progress(0, total);
    }
    let mut indexed = 0_u64;
    let mut stmt = tx.prepare("SELECT address FROM systems ORDER BY address")?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let address: String = row.get(0)?;
        refresh(tx, &address)?;
        indexed += 1;
        if indexed.is_multiple_of(32) {
            progress(indexed, total);
        }
    }
    if total > 0 {
        progress(indexed, total);
    }
    drop(rows);
    drop(stmt);
    tx.execute(
        "INSERT INTO settings(key,value) VALUES('record_system_counts_version',?1)
         ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        [INDEX_VERSION],
    )?;
    Ok(())
}

pub fn available(conn: &Connection) -> rusqlite::Result<Vec<(String, i64)>> {
    let mut stmt = conn.prepare(
        "SELECT metric,COUNT(*) FROM record_system_metrics
         GROUP BY metric ORDER BY metric",
    )?;
    let mut items = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
    let distances: i64 = conn.query_row(
        "SELECT COUNT(*) FROM system_coordinates
         WHERE conflict_detected=0 AND x IS NOT NULL AND y IS NOT NULL AND z IS NOT NULL",
        [],
        |row| row.get(0),
    )?;
    if distances > 0 {
        items.push((DISTANCE_METRIC.into(), distances));
    }
    Ok(items)
}
/// One bounded, competition-ranked page of a system-level leaderboard.
/// System records have no host body; navigation fits the whole system.
pub fn leaderboard_page(
    conn: &Connection,
    metric: &str,
    ascending: bool,
    offset: i64,
    limit: i64,
) -> Result<RecordLeaderboard, String> {
    let (start, window) = crate::records::page_window(offset, limit)?;
    let system_row = |address: String, name: String, value: f64, key: f64| OrderedRow {
        holder: RecordHolder {
            system_address: address,
            system_name: name.clone(),
            body_id: None,
            body_name: name,
            body_scanned: false,
            body_scope: "system".into(),
            planet_class: None,
            value,
            rank: 0,
            tied: false,
        },
        key,
    };
    if metric == DISTANCE_METRIC {
        // Always farthest first (the UI offers no reverse for this category).
        // Ranks and ties use the exact squared distance the ORDER BY uses.
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM system_coordinates WHERE conflict_detected=0", [], |row| row.get(0))
            .map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT c.system_address,COALESCE(s.name,c.system_address),
                    c.x*c.x + c.y*c.y + c.z*c.z AS distance_squared
                 FROM system_coordinates c LEFT JOIN systems s ON s.address=c.system_address
                 WHERE c.conflict_detected=0
                 ORDER BY distance_squared DESC,c.system_address ASC LIMIT ?1 OFFSET ?2",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![window, start], |row| {
                let square: f64 = row.get(2)?;
                Ok(system_row(row.get(0)?, row.get(1)?, square.max(0.0).sqrt(), square))
            })
            .map_err(|e| e.to_string())?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|e| e.to_string())?;
        let entries = rank_page(offset, limit, rows, |key| {
            conn.query_row(
                "SELECT COUNT(*) FROM system_coordinates
                 WHERE conflict_detected=0 AND x*x + y*y + z*z > ?1",
                [key],
                |row| row.get(0),
            )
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
    if !metric.starts_with("system_") {
        return Err("Invalid system record category".into());
    }
    let count: i64 = conn
        .query_row("SELECT COUNT(*) FROM record_system_metrics WHERE metric=?1", [metric], |row| row.get(0))
        .map_err(|e| e.to_string())?;
    let (direction, ahead) = if ascending { ("ASC", "<") } else { ("DESC", ">") };
    let sql = format!(
        "SELECT r.system_address,COALESCE(s.name,r.system_address),r.value
         FROM (SELECT system_address,value FROM record_system_metrics WHERE metric=?1
               ORDER BY value {direction},system_address ASC LIMIT ?2 OFFSET ?3) r
         LEFT JOIN systems s ON s.address=r.system_address
         ORDER BY r.value {direction},r.system_address ASC"
    );
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![metric, window, start], |row| {
            let value: f64 = row.get(2)?;
            Ok(system_row(row.get(0)?, row.get(1)?, value, value))
        })
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;
    let entries = rank_page(offset, limit, rows, |key| {
        conn.query_row(
            &format!("SELECT COUNT(*) FROM record_system_metrics WHERE metric=?1 AND value{ahead}?2"),
            params![metric, key],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())
    })?;
    Ok(RecordLeaderboard { metric: metric.into(), qualifying_bodies: count, offset, generation: 0, entries })
}

/// Tests deliberately use the in-memory journal catalog schema and do not
/// read real player files, source textures or live game journals.
#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;
    #[test]
    fn system_counts_are_only_supported_journal_observations() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE bodies(system_address TEXT,body_id INTEGER,kind TEXT,scan_json TEXT);
             CREATE INDEX bodies_system_idx ON bodies(system_address);
             CREATE TABLE record_system_metrics(system_address TEXT,metric TEXT,value REAL,
               PRIMARY KEY(system_address,metric)) WITHOUT ROWID;
             CREATE TABLE record_moon_links(system_address TEXT,moon_id INTEGER,host_id INTEGER,
               PRIMARY KEY(system_address,moon_id)) WITHOUT ROWID;",
        )
        .unwrap();
        crate::records::initialize_tables(&conn).unwrap();
        let tx = conn.transaction().unwrap();
        for (id, kind, scan) in [
            (0, "Star", serde_json::json!({"event":"Scan","StarType":"G"})),
            (
                1,
                "Planet",
                serde_json::json!({"event":"Scan","PlanetClass":"Earthlike body",
                 "Parents":[{"Star":0}],"Landable":true,"TerraformState":"Candidate for terraforming",
                 "Rings":[{"Name":"Example 1 Ring"}],"Volcanism":"major silicate vapour geysers",
                 "FSSSignals":[{"Type":"Biological","Count":3}],
                 "OrganicObservations":[
                   {"Species":"Bacterium","Variant":"A","ScanType":"Log"},
                   {"Species":"Bacterium","Variant":"A","ScanType":"Analyse"},
                   {"Species":"Fonticulua","Variant":"B","ScanType":"Log"}]}),
            ),
            (
                2,
                "Planet",
                serde_json::json!({"event":"Scan","PlanetClass":"Water world",
                "Parents":[{"Planet":1},{"Star":0}],
                "FSSSignals":[{"Type":"Geological","Count":5}]}),
            ),
            (
                3,
                "Planet",
                serde_json::json!({"event":"FSSBodySignals","PlanetClass":"Ammonia world",
                "Parents":[{"Planet":1}]}),
            ),
        ] {
            tx.execute(
                "INSERT INTO bodies(system_address,body_id,kind,scan_json) VALUES('18446744073709551610',?1,?2,?3)",
                params![id, kind, scan.to_string()],
            )
            .unwrap();
        }
        tx.execute(
            "INSERT INTO record_moon_links(system_address,moon_id,host_id)
             VALUES('18446744073709551610',2,1)",
            [],
        )
        .unwrap();
        refresh(&tx, "18446744073709551610").unwrap();
        let n = |metric: &str| -> Option<f64> {
            tx.query_row("SELECT value FROM record_system_metrics WHERE metric=?1", [metric], |row| row.get(0))
                .optional()
                .unwrap()
        };
        assert_eq!(n("system_scanned_bodies"), Some(3.0));
        assert_eq!(n("system_scanned_stars"), Some(1.0));
        assert_eq!(n("system_scanned_worlds"), Some(2.0));
        assert_eq!(n("system_scanned_planets"), Some(1.0));
        assert_eq!(n("system_scanned_moons"), Some(1.0));
        assert_eq!(n("system_terraformables"), Some(1.0));
        assert_eq!(n("system_ringed_worlds"), Some(1.0));
        assert_eq!(n("system_biological_signals"), Some(3.0));
        assert_eq!(n("system_geological_worlds"), Some(1.0));
        assert_eq!(n("system_organic_species"), Some(2.0));
        assert_eq!(n("system_organic_variants"), Some(2.0));
        assert_eq!(n("system_moon_hosts"), Some(1.0));
        assert_eq!(n("system_ammonia_worlds"), None);
        tx.execute("UPDATE bodies SET scan_json='{}' WHERE body_id=1", []).unwrap();
        refresh(&tx, "18446744073709551610").unwrap();
        assert_eq!(n("system_ringed_worlds"), None, "recomputed counts remove stale flags");
        tx.commit().unwrap();
    }

    #[test]
    fn distant_system_ranking_uses_validated_starpos_and_no_body_target() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE systems(address TEXT PRIMARY KEY,name TEXT);
             CREATE TABLE system_coordinates (
               system_address TEXT PRIMARY KEY,x REAL,y REAL,z REAL,conflict_detected INTEGER);
             CREATE TABLE record_system_metrics (
               system_address TEXT,metric TEXT,value REAL,
               PRIMARY KEY(system_address,metric));",
        )
        .unwrap();
        for (address, name, x, conflict) in [
            ("18446744073709551610", "Nearby", 30.0, 0),
            ("18446744073709551611", "Farthest", 400.0, 0),
            ("18446744073709551612", "Conflicted", 99999.0, 1),
        ] {
            conn.execute("INSERT INTO systems(address,name) VALUES(?1,?2)", params![address, name]).unwrap();
            conn.execute(
                "INSERT INTO system_coordinates(system_address,x,y,z,conflict_detected)
                 VALUES(?1,?2,0,0,?3)",
                params![address, x, conflict],
            )
            .unwrap();
        }
        let result = leaderboard_page(&conn, DISTANCE_METRIC, false, 0, 5).unwrap();
        assert_eq!(result.qualifying_bodies, 2);
        assert_eq!(result.entries.len(), 2);
        assert_eq!(result.entries[0].system_name, "Farthest");
        assert_eq!(result.entries[0].value, 400.0);
        assert_eq!(result.entries[0].body_id, None, "system records navigate to overview");
        assert_eq!(result.entries[0].body_scope, "system");
        let categories = available(&conn).unwrap();
        assert!(categories.contains(&(DISTANCE_METRIC.to_string(), 2)));
    }
}
