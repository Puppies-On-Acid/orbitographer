//! Issue #102: native mirror of `src/domain/greenGasGiant.ts` (predictor
//! `ggg-predictor-1`) plus exact-body local user observations.
//!
//! The appearance rule is reverse-engineered game behaviour published by the
//! EDGGG project (<https://ed-ggg.github.io/edggg/densitydemo.html>, read
//! 2026-12-05); this is an independent implementation of the description. It
//! is not thermodynamics. Rungs are rounded to binary32 with `as f32` (round
//! to nearest even, identical to JavaScript `Math.fround`) and compared for
//! exact equality: there is no epsilon-based positive classification. Water,
//! water-with-life, helium and helium-rich giants are not calculated.
//!
//! The shared fixture `tests/fixtures/ggg-reference-cases.json` is checked by
//! both the TypeScript and the Rust test suites (CPU parity of the rule).
use super::evidence::{DiscoveryEvidence, Provenance};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::Value;
use std::collections::BTreeMap;

pub const PREDICTED_FACET: &str = "discovery:ggg_predicted";
pub const CANDIDATE_FACET: &str = "discovery:ggg_candidate";
pub const OBSERVED_FACET: &str = "discovery:ggg_observed";
const EARTH_MASS_KG: f64 = 5.97219e24;
const CEILINGS: [(f64, f64); 6] =
    [(0.0, 100.0), (75.0, 340.0), (330.0, 700.0), (680.0, 1200.0), (900.0, 1500.0), (1400.0, 5000.0)];
const CRACKS_COLD: [f64; 7] = [115.0, 250.0, 270.0, 370.0, 700.0, 900.0, 1400.0];
const CRACKS_OTHER: [f64; 7] = [114.0, 210.0, 270.0, 370.0, 700.0, 900.0, 1400.0];
/// Longest stored observation note (characters).
pub const MAX_NOTE_CHARS: usize = 500;
/// Version of the GGG facet derivation (independent of the relationship
/// index version, so adding GGG facets never forces a full rebuild).
/// Combined with the catalogue dataset version (`ggg_catalogue::version`).
const FACET_VERSION: &str = "ggg-predictor-1+facets-4";

/// Sudarsky classes are Roman numerals, not acronyms.
#[allow(clippy::upper_case_acronyms)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RuleClass {
    I,
    II,
    III,
    IV,
    V,
    AmmoniaLife,
    WaterLife,
}

impl RuleClass {
    fn step_limits(self) -> Option<(f64, f64)> {
        match self {
            Self::II => Some((5.0, 20.0)),
            Self::III => Some((30.0, 100.0)),
            Self::IV => Some((50.0, 100.0)),
            Self::V => Some((250.0, 1000.0)),
            _ => None,
        }
    }
    fn nudge_window(self) -> Option<(f64, f64)> {
        match self {
            Self::II => Some((250.0, 280.0)),
            Self::III => Some((365.0, 415.0)),
            Self::IV => Some((500.0, 700.0)),
            Self::V => Some((1000.0, 1500.0)),
            _ => None,
        }
    }
    fn cracks(self) -> &'static [f64; 7] {
        if matches!(self, Self::I | Self::AmmoniaLife) {
            &CRACKS_COLD
        } else {
            &CRACKS_OTHER
        }
    }
}

/// Compact class name (lowercase, no whitespace, '-' or '_'), as in the
/// frontend environment taxonomy.
fn compact_class(scan: &Value) -> Option<String> {
    let class = scan["PlanetClass"].as_str()?;
    Some(class.chars().filter(|c| !c.is_whitespace() && *c != '_' && *c != '-').flat_map(char::to_lowercase).collect())
}

pub fn rule_class(scan: &Value) -> Option<RuleClass> {
    Some(match compact_class(scan)?.as_str() {
        "classigasgiant" | "sudarskyclassigasgiant" => RuleClass::I,
        "classiigasgiant" | "sudarskyclassiigasgiant" => RuleClass::II,
        "classiiigasgiant" | "sudarskyclassiiigasgiant" => RuleClass::III,
        "classivgasgiant" | "sudarskyclassivgasgiant" => RuleClass::IV,
        "classvgasgiant" | "sudarskyclassvgasgiant" => RuleClass::V,
        "gasgiantwithammoniabasedlife" => RuleClass::AmmoniaLife,
        "gasgiantwithwaterbasedlife" => RuleClass::WaterLife,
        _ => return None,
    })
}

/// Any recorded giant class, including the unsupported ones (observations).
pub fn giant_class(scan: &Value) -> bool {
    rule_class(scan).is_some()
        || matches!(
            compact_class(scan).as_deref(),
            Some("heliumgasgiant" | "heliumrichgasgiant" | "watergiant" | "watergiantwithlife")
        )
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Nudge {
    None,
    Maybe,
    Always,
}

pub fn nudge(class: RuleClass, t: f64) -> Nudge {
    if let Some((low, high)) = class.nudge_window() {
        return if t >= high {
            Nudge::None
        } else if t > low {
            Nudge::Maybe
        } else {
            Nudge::Always
        };
    }
    if t > 80.0 && t < 110.0 + 0.1 * t {
        if t > 100.0 {
            Nudge::Maybe
        } else {
            Nudge::Always
        }
    } else {
        Nudge::None
    }
}

pub fn density(mass_em: f64, radius_m: f64) -> f64 {
    mass_em * EARTH_MASS_KG / (4.0 / 3.0 * std::f64::consts::PI * radius_m.powf(3.0))
}

#[derive(Clone, Debug, PartialEq)]
pub struct Ladder {
    pub temperature: f64,
    pub step: f64,
    pub density_limited: bool,
    pub rungs: [f64; 7],
}

pub fn ladder(class: RuleClass, surface_temperature: f64, rho: f64) -> Ladder {
    let t = surface_temperature as f32 as f64;
    let mut ceiling = 10000.0;
    for (minimum, value) in CEILINGS {
        if t >= minimum {
            ceiling = value;
        } else {
            break;
        }
    }
    let top = (rho / 1300.0 * t).powf(1.2) * (1.0 / 180.0) * (130000.0 / rho) + t;
    let free = ((if ceiling < top { ceiling } else { top }) - t) * (1.0 / 7.0);
    let mut step = free;
    if let Some((low, high)) = class.step_limits() {
        step = step.min(high).max(low);
    }
    let bottom = if ceiling < t { ceiling } else { t };
    let rungs = std::array::from_fn(|k| (step * k as f64 + bottom) as f32 as f64);
    Ladder { temperature: t, step, density_limited: step == free && top < ceiling, rungs }
}

/// See `GGG_JOURNAL_QUANTUM`: the journal prints these fields with six decimals.
pub const JOURNAL_QUANTUM: f64 = 1e-6;
/// See `GGG_DENSITY_MARGIN` (last-ULP `pow` differences).
pub const DENSITY_MARGIN: f64 = 1e-12;

/// See `gggTemperatureCandidates`.
pub fn temperature_candidates(t: f64) -> Vec<f64> {
    let h = JOURNAL_QUANTUM / 2.0;
    let mut value = (t - h).max(0.0) as f32;
    if (value as f64) < t - h {
        value = f32::from_bits(value.to_bits() + 1);
    }
    let mut out = Vec::new();
    while (value as f64) <= t + h && out.len() < 16 {
        if value > 0.0 {
            out.push(value as f64);
        }
        value = f32::from_bits(value.to_bits() + 1);
    }
    let nominal = t as f32 as f64;
    if !out.contains(&nominal) {
        out.push(nominal);
    }
    out
}

fn f32_ulp(x: f64) -> f64 {
    let value = x as f32;
    (f32::from_bits(value.to_bits() + 1) - value) as f64
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    Predicted,
    NudgeDependent,
    PrecisionEdge,
    Unpredictable,
    NotPredicted,
    UnsupportedClass,
    MissingInput,
}

#[derive(Clone, Debug)]
pub struct Prediction {
    pub status: Status,
    pub ladder: Option<Ladder>,
    pub hit: Option<(usize, f64)>,
    pub density: Option<f64>,
}

fn positive(scan: &Value, key: &str) -> Option<f64> {
    scan[key].as_f64().filter(|value| value.is_finite() && *value > 0.0)
}

pub fn predict(scan: &Value) -> Prediction {
    let none = |status| Prediction { status, ladder: None, hit: None, density: None };
    let Some(class) = rule_class(scan) else { return none(Status::UnsupportedClass) };
    let (Some(temperature), Some(mass), Some(radius)) =
        (positive(scan, "SurfaceTemperature"), positive(scan, "MassEM"), positive(scan, "Radius"))
    else {
        return none(Status::MissingInput);
    };
    let rho = density(mass, radius);
    if !rho.is_finite() || rho <= 0.0 {
        return none(Status::MissingInput);
    }
    let t = temperature as f32 as f64;
    let nudge = nudge(class, t);
    let nominal = ladder(class, temperature, rho);
    let cracks = class.cracks();
    let hit = nominal.rungs.iter().position(|value| cracks.contains(value)).map(|k| (k, nominal.rungs[k]));
    let near = (1..7).any(|k| {
        let value = nominal.rungs[k];
        !cracks.contains(&value) && cracks.iter().any(|crack| (value - crack).abs() <= 2.0 * f32_ulp(*crack))
    });
    let h = JOURNAL_QUANTUM / 2.0;
    let low = ladder(class, temperature, density((mass - h).max(mass / 2.0), radius + h) * (1.0 - DENSITY_MARGIN));
    let high = ladder(class, temperature, density(mass + h, (radius - h).max(radius / 2.0)) * (1.0 + DENSITY_MARGIN));
    if !nominal.rungs.iter().chain(low.rungs.iter()).chain(high.rungs.iter()).all(|r| r.is_finite()) {
        return none(Status::MissingInput);
    }
    let mut admits_green = (0..7).any(|k| cracks.iter().any(|c| *c >= low.rungs[k] && *c <= high.rungs[k]));
    let mut admits_other = match hit {
        Some((k, crack)) => !(low.rungs[k] == high.rungs[k] && low.rungs[k] == crack),
        None => true,
    };
    for candidate in temperature_candidates(temperature) {
        if candidate == nominal.temperature {
            continue;
        }
        let other = ladder(class, candidate, rho).rungs.iter().any(|value| cracks.contains(value));
        if other != hit.is_some() {
            if hit.is_some() {
                admits_other = true;
            } else {
                admits_green = true;
            }
        }
    }
    let edge = if hit.is_some() { admits_other } else { admits_green || (nominal.density_limited && near) };
    let status = match (nudge, edge, hit.is_some()) {
        (Nudge::Always, _, _) => Status::Unpredictable,
        (_, true, _) => Status::PrecisionEdge,
        (Nudge::Maybe, false, true) => Status::NudgeDependent,
        (_, false, true) => Status::Predicted,
        (_, false, false) => Status::NotPredicted,
    };
    Prediction { status, ladder: Some(nominal), hit, density: Some(rho) }
}

/// Exact-body local observation (never a journal fact).
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GasObservation {
    pub body_id: i64,
    pub body_name: Option<String>,
    /// `green` or `notGreen`.
    pub observation: String,
    pub note: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    /// True when the observed body no longer matches the recorded body
    /// (missing, renamed or no longer a giant): the observation is kept but
    /// never counted as confirmation.
    pub identity_conflict: bool,
}

/// Creates the observation table, then (once per `FACET_VERSION`) derives
/// GGG facets for every cached giant. Rescans, late scans and corrections
/// refresh them through the relationship dirty queue (`refresh`), which
/// re-adds them after the A1 trigger clears a rescanned body's facets.
pub fn ensure_table(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS gas_giant_observations (
           system_address TEXT NOT NULL,
           body_id INTEGER NOT NULL,
           body_name TEXT,
           planet_class TEXT,
           radius REAL,
           observation TEXT NOT NULL CHECK (observation IN ('green','notGreen')),
           note TEXT,
           created_at TEXT NOT NULL,
           updated_at TEXT NOT NULL,
           schema_version INTEGER NOT NULL DEFAULT 1,
           PRIMARY KEY(system_address, body_id)
         ) WITHOUT ROWID;",
    )
}

/// One-time (per `FACET_VERSION`) GGG facet backfill over cached giants.
pub fn backfill(conn: &Connection, report: &mut dyn FnMut(crate::catalog::StartupProgress)) -> rusqlite::Result<()> {
    let version: Option<String> =
        conn.query_row("SELECT value FROM settings WHERE key='discovery_ggg_version'", [], |r| r.get(0)).optional()?;
    let marker = FACET_VERSION.to_owned() + "+" + &super::ggg_catalogue::version();
    if version.as_deref() == Some(marker.as_str()) {
        return Ok(());
    }
    report(crate::catalog::StartupProgress::stage("Updating green gas giant classifications", true));
    conn.execute("DELETE FROM body_facets WHERE facet GLOB 'discovery:ggg_*' OR facet GLOB 'discovery:rel_ggg_*'", [])?;
    {
        let mut insert =
            conn.prepare_cached("INSERT OR IGNORE INTO body_facets(system_address,body_id,facet) VALUES(?1,?2,?3)")?;
        let mut stmt = conn.prepare(
            "SELECT system_address,body_id,kind,scan_json FROM bodies
             WHERE kind='Planet' AND scan_json LIKE '%giant%'",
        )?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let address: String = row.get(0)?;
            let kind: String = row.get(2)?;
            let raw: String = row.get(3)?;
            let body = super::Body {
                id: row.get(1)?,
                kind: super::Kind::from_row(&kind),
                scan: serde_json::from_str(&raw).unwrap_or(Value::Null),
            };
            for (id, facet) in matches(std::slice::from_ref(&body), &[]) {
                insert.execute(params![address, id, facet])?;
            }
        }
    }
    let addresses: Vec<String> = conn
        .prepare("SELECT DISTINCT system_address FROM gas_giant_observations")?
        .query_map([], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    for address in addresses {
        refresh_observed(conn, &address)?;
    }
    // Catalogue confirmations: only systems whose name matches a catalogue system.
    let mut insert =
        conn.prepare_cached("INSERT OR IGNORE INTO body_facets(system_address,body_id,facet) VALUES(?1,?2,?3)")?;
    for address in super::ggg_catalogue::candidate_systems(conn)? {
        for (id, facet) in super::ggg_catalogue::facets(conn, &address)? {
            insert.execute(params![address, id, facet])?;
        }
    }
    conn.execute(
        "INSERT INTO settings(key,value) VALUES('discovery_ggg_version',?1)
         ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        [marker],
    )?;
    Ok(())
}

/// Identity fingerprint of a recorded body: name, exact PlanetClass text and
/// Radius. A reused address/BodyID with a different body fails the match.
type Fingerprint = (Option<String>, Option<String>, Option<f64>);
fn recorded_giant(conn: &Connection, address: &str, body_id: i64) -> rusqlite::Result<Option<Fingerprint>> {
    let row: Option<(Option<String>, String, String)> = conn
        .query_row(
            "SELECT name,kind,scan_json FROM bodies WHERE system_address=?1 AND body_id=?2",
            params![address, body_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?;
    Ok(row.and_then(|(name, kind, raw)| {
        let scan: Value = serde_json::from_str(&raw).ok()?;
        (kind == "Planet" && scan["event"].as_str() == Some("Scan") && giant_class(&scan))
            .then(|| (name, scan["PlanetClass"].as_str().map(str::to_owned), positive(&scan, "Radius")))
    }))
}

pub fn observations(conn: &Connection, address: &str) -> rusqlite::Result<Vec<GasObservation>> {
    let mut stmt = conn.prepare_cached(
        "SELECT body_id,body_name,observation,note,created_at,updated_at,planet_class,radius
         FROM gas_giant_observations WHERE system_address=?1 ORDER BY body_id",
    )?;
    let rows = stmt
        .query_map([address], |row| {
            let stored: Fingerprint = (row.get(1)?, row.get(6)?, row.get(7)?);
            let item = GasObservation {
                body_id: row.get(0)?,
                body_name: row.get(1)?,
                observation: row.get(2)?,
                note: row.get(3)?,
                created_at: row.get(4)?,
                updated_at: row.get(5)?,
                identity_conflict: false,
            };
            Ok((item, stored))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    rows.into_iter()
        .map(|(mut item, stored)| {
            item.identity_conflict =
                recorded_giant(conn, address, item.body_id)?.is_none_or(|current| !same_body(&current, &stored));
            Ok(item)
        })
        .collect()
}

/// Name and exact PlanetClass must match; Radius only when both are known
/// (a sparse early scan without Radius is not a different body).
fn same_body(current: &Fingerprint, stored: &Fingerprint) -> bool {
    current.0 == stored.0
        && current.1 == stored.1
        && (current.2.is_none() || stored.2.is_none() || current.2 == stored.2)
}

/// Bodies with an identity-consistent `green` observation.
pub(super) fn confirmed_bodies(conn: &Connection, address: &str) -> rusqlite::Result<Vec<i64>> {
    Ok(observations(conn, address)?
        .into_iter()
        .filter(|item| item.observation == "green" && !item.identity_conflict)
        .map(|item| item.body_id)
        .collect())
}

/// Canonical decimal u64 text (no sign, no leading zeros), as stored by the catalog.
pub fn valid_address(address: &str) -> bool {
    address.parse::<u64>().is_ok_and(|value| value.to_string() == address)
}

/// Rewrite only this system's `ggg_observed` facets: observation edits
/// never rerun the full relationship analysis.
fn refresh_observed(conn: &Connection, address: &str) -> rusqlite::Result<()> {
    conn.prepare_cached("DELETE FROM body_facets WHERE system_address=?1 AND facet=?2")?
        .execute(params![address, OBSERVED_FACET])?;
    let mut insert =
        conn.prepare_cached("INSERT OR IGNORE INTO body_facets(system_address,body_id,facet) VALUES(?1,?2,?3)")?;
    for id in confirmed_bodies(conn, address)? {
        insert.execute(params![address, id, OBSERVED_FACET])?;
    }
    Ok(())
}

/// Insert or replace one observation in the caller's write transaction.
/// Re-recording a body whose identity changed starts a NEW observation (new
/// creation time); it is never silently rebound to a different body.
pub fn set(
    conn: &Connection,
    address: &str,
    body_id: i64,
    observation: &str,
    note: Option<&str>,
) -> Result<(), String> {
    if !valid_address(address) || body_id < 0 {
        return Err("Invalid system address or body identifier.".into());
    }
    if !matches!(observation, "green" | "notGreen") {
        return Err("Unknown observation.".into());
    }
    let note = note.map(str::trim).filter(|text| !text.is_empty());
    if note.is_some_and(|text| text.chars().count() > MAX_NOTE_CHARS) {
        return Err(format!("Notes are limited to {MAX_NOTE_CHARS} characters."));
    }
    let Some((name, class, radius)) = recorded_giant(conn, address, body_id).map_err(|e| e.to_string())? else {
        return Err("Observations can only be recorded for a scanned gas giant or water giant.".into());
    };
    let conflicted = observations(conn, address)
        .map_err(|e| e.to_string())?
        .iter()
        .any(|item| item.body_id == body_id && item.identity_conflict);
    if conflicted {
        conn.execute(
            "DELETE FROM gas_giant_observations WHERE system_address=?1 AND body_id=?2",
            params![address, body_id],
        )
        .map_err(|e| e.to_string())?;
    }
    conn.execute(
        "INSERT INTO gas_giant_observations
           (system_address,body_id,body_name,planet_class,radius,observation,note,created_at,updated_at)
         VALUES(?1,?2,?3,?4,?5,?6,?7,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'))
         ON CONFLICT(system_address,body_id) DO UPDATE SET body_name=excluded.body_name,
           planet_class=excluded.planet_class, radius=excluded.radius, observation=excluded.observation,
           note=excluded.note, updated_at=excluded.updated_at",
        params![address, body_id, name, class, radius, observation, note],
    )
    .map_err(|e| e.to_string())?;
    refresh_observed(conn, address).map_err(|e| e.to_string())
}

pub fn clear(conn: &Connection, address: &str, body_id: i64) -> Result<(), String> {
    if !valid_address(address) || body_id < 0 {
        return Err("Invalid system address or body identifier.".into());
    }
    conn.execute(
        "DELETE FROM gas_giant_observations WHERE system_address=?1 AND body_id=?2",
        params![address, body_id],
    )
    .map_err(|e| e.to_string())?;
    refresh_observed(conn, address).map_err(|e| e.to_string())
}

/// Facets for one system. Predictions use only the cached Scan; confirmed
/// observations require an identity-consistent `green` record.
pub(super) fn matches(bodies: &[super::Body], confirmed: &[i64]) -> Vec<(i64, &'static str)> {
    let mut found = Vec::new();
    for body in bodies.iter().filter(|body| body.kind == super::Kind::Planet && body.recorded()) {
        match predict(&body.scan).status {
            Status::Predicted => found.push((body.id, PREDICTED_FACET)),
            Status::NudgeDependent | Status::PrecisionEdge => found.push((body.id, CANDIDATE_FACET)),
            _ => {}
        }
        if confirmed.contains(&body.id) {
            found.push((body.id, OBSERVED_FACET));
        }
    }
    found
}

pub(super) fn evidence(
    body: &super::Body,
    facet: &str,
    observations: &BTreeMap<i64, GasObservation>,
) -> Option<DiscoveryEvidence> {
    if facet == OBSERVED_FACET {
        let item = observations.get(&body.id).filter(|item| item.observation == "green" && !item.identity_conflict)?;
        let mut note = "Recorded by you in Orbitographer (last updated ".to_owned()
            + item.updated_at.get(..10).unwrap_or(&item.updated_at)
            + "). Local observation, not a journal fact";
        let deterministic_miss = predict(&body.scan).status == Status::NotPredicted
            && rule_class(&body.scan).is_some_and(|class| {
                positive(&body.scan, "SurfaceTemperature").is_some_and(|t| nudge(class, t as f32 as f64) == Nudge::None)
            });
        if deterministic_miss {
            note += ". The deterministic model predicts no green layer for this body; the model may be incomplete";
        }
        if let Some(text) = &item.note {
            note += ": ";
            note += text;
        }
        return Some(DiscoveryEvidence::default().note(note));
    }
    let prediction = predict(&body.scan);
    let ladder = prediction.ladder.as_ref()?;
    let mut item = DiscoveryEvidence::default()
        .measure("Surface temperature (float32)", ladder.temperature, "K", Provenance::Recorded)
        .measure("Bulk density", prediction.density.unwrap_or(f64::NAN), "kg/m³", Provenance::Derived)
        .measure("Cloud-layer step", ladder.step, "K", Provenance::Modeled);
    if let Some((rung, crack)) = prediction.hit {
        item = item.measure("Rung on a crack", (rung + 1) as f64, "", Provenance::Modeled).measure(
            "Crack temperature",
            crack,
            "K",
            Provenance::Modeled,
        );
    }
    if let (Some(g), Some(mass), Some(radius)) =
        (positive(&body.scan, "SurfaceGravity"), positive(&body.scan, "MassEM"), positive(&body.scan, "Radius"))
    {
        // Diagnostic only (CODATA G with the rule's Earth mass); it never
        // upgrades or downgrades a classification.
        let implied = 6.6743e-11 * mass * EARTH_MASS_KG / (radius * radius);
        item = item.measure(
            "Recorded/implied gravity difference",
            100.0 * (g - implied) / implied,
            "%",
            Provenance::Derived,
        );
    }
    let reason = match prediction.status {
        Status::Predicted => "Deterministic exact crack hit under the published EDGGG rule (ggg-predictor-1)",
        Status::NudgeDependent => {
            "Exact crack hit unless a hidden random adjustment moved the ladder (ggg-predictor-1)"
        }
        Status::PrecisionEdge => {
            "Outcome changes within the journal rounding of MassEM/Radius or float32 precision (ggg-predictor-1)"
        }
        _ => return None,
    };
    let not_green =
        observations.get(&body.id).is_some_and(|item| item.observation == "notGreen" && !item.identity_conflict);
    let conflict = match (not_green, prediction.status) {
        (true, Status::Predicted) => {
            " It conflicts with your own 'not green' observation of this body; neither overrides the other."
        }
        (true, _) => " You recorded this body as not green, which resolves this uncertain candidate for you.",
        _ => "",
    };
    Some(item.note(reason.to_owned() + ". Model of game behaviour, not a confirmed observation." + conflict))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn fixture() -> Value {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../tests/fixtures/ggg-reference-cases.json");
        serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
    }

    fn status_name(status: Status) -> &'static str {
        match status {
            Status::Predicted => "predicted",
            Status::NudgeDependent => "nudge-dependent",
            Status::PrecisionEdge => "precision-edge",
            Status::Unpredictable => "unpredictable",
            Status::NotPredicted => "not-predicted",
            Status::UnsupportedClass => "unsupported-class",
            Status::MissingInput => "missing-input",
        }
    }

    #[test]
    fn shared_reference_fixture_matches_the_typescript_predictor() {
        let cases = fixture()["cases"].as_array().unwrap().clone();
        assert!(cases.len() >= 30);
        for case in cases {
            let mut scan =
                json!({"event":"Scan","PlanetClass":case["planetClass"],"SurfaceTemperature":case["temperatureK"]});
            if !case["massEM"].is_null() {
                scan["MassEM"] = case["massEM"].clone();
            }
            if !case["radiusM"].is_null() {
                scan["Radius"] = case["radiusM"].clone();
            }
            let label = case["label"].as_str().unwrap();
            let prediction = predict(&scan);
            let expect = &case["expect"];
            if let Some(status) = expect["status"].as_str() {
                assert_eq!(status_name(prediction.status), status, "{label}");
            }
            if let Some(rung) = expect["rung"].as_u64() {
                assert_eq!(prediction.hit.map(|h| h.0 as u64), Some(rung), "{label}");
                assert_eq!(prediction.hit.map(|h| h.1), expect["crackK"].as_f64(), "{label}");
            }
            if let Some(value) = expect["rung6ValueK"].as_f64() {
                // serde_json (without float_roundtrip) may parse a decimal one
                // double ULP away; the rung itself is a float32 value.
                assert_eq!(prediction.ladder.as_ref().unwrap().rungs[6] as f32, value as f32, "{label}");
            }
            if let Some(expected) = expect["nudge"].as_str() {
                let class = rule_class(&scan).unwrap();
                let n = nudge(class, case["temperatureK"].as_f64().unwrap() as f32 as f64);
                assert_eq!(
                    match n {
                        Nudge::None => "none",
                        Nudge::Maybe => "maybe",
                        Nudge::Always => "always",
                    },
                    expected,
                    "{label}"
                );
            }
        }
    }

    #[test]
    fn float32_boundaries_are_exact_and_never_epsilon_matched() {
        // Water-life at the ceiling: the published green range is
        // 176.666641..176.666702 K (rung 5 on 270 K); 176.666626 K misses.
        let base = json!({"event":"Scan","PlanetClass":"Gas giant with water based life","MassEM":408.532623,"Radius":75062848.0});
        let mut scan = base.clone();
        for green in [176.666641_f64 as f32, 176.666702_f64 as f32] {
            scan["SurfaceTemperature"] = json!(green as f64);
            assert_eq!(predict(&scan).status, Status::Predicted, "{green}");
        }
        let lowest = 176.666641_f64 as f32;
        let below = f32::from_bits(lowest.to_bits() - 1);
        assert_eq!(below, 176.666626_f64 as f32, "one float32 step below the published range");
        scan["SurfaceTemperature"] = json!(below as f64);
        let miss = predict(&scan);
        assert_eq!(miss.status, Status::NotPredicted);
        assert!(miss.hit.is_none());
        assert!(miss.ladder.unwrap().rungs.iter().all(|r| *r != 270.0));
        assert_eq!(temperature_candidates(130.000015), vec![130.000015_f64 as f32 as f64]);
        assert!(temperature_candidates(5.0).len() > 1, "below ~16 K several float32 values print the same");
    }

    /// Opt-in benchmark on a COPY of a real catalog (never the live file):
    /// `ORBITOGRAPHER_GGG_BENCH_DB=<copy> cargo test ... ggg_backfill_benchmark -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn ggg_backfill_benchmark_on_catalog_copy() {
        let Ok(path) = std::env::var("ORBITOGRAPHER_GGG_BENCH_DB") else { return };
        let mut conn = Connection::open(&path).unwrap();
        let tx = conn.transaction().unwrap();
        ensure_table(&tx).unwrap();
        tx.execute("DELETE FROM settings WHERE key='discovery_ggg_version'", []).unwrap();
        let start = std::time::Instant::now();
        backfill(&tx, &mut |_| {}).unwrap();
        let elapsed = start.elapsed();
        let count = |facet: &str| -> i64 {
            tx.query_row("SELECT COUNT(*) FROM body_facets WHERE facet=?1", [facet], |r| r.get(0)).unwrap()
        };
        let giants: i64 = tx
            .query_row("SELECT COUNT(*) FROM bodies WHERE kind='Planet' AND scan_json LIKE '%giant%'", [], |r| r.get(0))
            .unwrap();
        let mut statuses = BTreeMap::<String, i64>::new();
        let mut stmt =
            tx.prepare("SELECT scan_json FROM bodies WHERE kind='Planet' AND scan_json LIKE '%giant%'").unwrap();
        let mut rows = stmt.query([]).unwrap();
        while let Some(row) = rows.next().unwrap() {
            let raw: String = row.get(0).unwrap();
            let scan: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
            *statuses.entry(format!("{:?}", predict(&scan).status)).or_default() += 1;
        }
        drop(rows);
        drop(stmt);
        println!(
            "GGG backfill: {:.1} ms over {giants} giant rows; predicted {}, candidate {}, observed {}; statuses {statuses:?}",
            elapsed.as_secs_f64() * 1000.0,
            count(PREDICTED_FACET),
            count(CANDIDATE_FACET),
            count(OBSERVED_FACET)
        );
        tx.rollback().unwrap();
    }

    #[test]
    fn unsupported_and_missing_inputs_never_become_negatives_or_facets() {
        for class in ["Water giant", "Helium gas giant", "Helium rich gas giant", "Icy body"] {
            let scan = json!({"event":"Scan","PlanetClass":class,"SurfaceTemperature":158.0,"MassEM":389.048157,"Radius":74427544.0});
            assert_eq!(predict(&scan).status, Status::UnsupportedClass, "{class}");
        }
        for bad in [json!(null), json!(0.0), json!(-1.0), json!("158")] {
            let scan = json!({"event":"Scan","PlanetClass":"Gas giant with water based life","SurfaceTemperature":bad,
                "MassEM":389.048157,"Radius":74427544.0});
            assert_eq!(predict(&scan).status, Status::MissingInput);
        }
        assert!(giant_class(&json!({"PlanetClass":"Water giant"})));
        assert!(!giant_class(&json!({"PlanetClass":"Rocky body"})));
    }
}
