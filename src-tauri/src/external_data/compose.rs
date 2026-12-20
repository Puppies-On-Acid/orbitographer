//! Journal-first, read-time composition of journal and external body data,
//! and the "does this system have missing information?" test.
//!
//! Nothing here writes anywhere. Composition takes the journal bodies as
//! stored in the catalogue and returns a new view; callers must never write
//! that view back into the journal catalogue, records or discovery.

use std::collections::{BTreeMap, BTreeSet};

use serde_json::{Map, Value};

use super::spansh::{ExternalBody, ExternalSystem};

/// A journal body as the catalogue stores it (`bodies` row).
#[derive(Debug, Clone, Copy)]
pub struct JournalBody<'a> {
    pub id: i64,
    pub name: &'a str,
    /// `Star`, `Planet`, `Barycentre` or `Unknown`.
    pub kind: &'a str,
    pub scan: &'a Map<String, Value>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Source {
    Journal,
    External,
}

#[derive(Debug, Clone, PartialEq)]
pub struct FieldConflict {
    pub key: String,
    pub journal: Value,
    pub external: Value,
}

#[derive(Debug, Clone, PartialEq)]
pub struct IdentityConflict {
    pub body_id: i64,
    pub journal_name: String,
    pub external_name: String,
    pub journal_kind: String,
    pub external_kind: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ComposedBody {
    pub id: i64,
    pub name: String,
    pub kind: String,
    pub scan: Map<String, Value>,
    /// Source of every key in `scan`, plus `@name` and `@kind`.
    pub provenance: BTreeMap<String, Source>,
    /// Known only from external data: never counted as scanned, visited or
    /// discovered, and never part of personal records.
    pub external_only: bool,
    /// Journal values kept where the external value disagrees.
    pub conflicts: Vec<FieldConflict>,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct Composition {
    pub bodies: Vec<ComposedBody>,
    /// External bodies ignored because their identity disagrees with the
    /// journal body of the same BodyID.
    pub identity_conflicts: Vec<IdentityConflict>,
}

/// Keys filled as a unit, or not at all, so values from different sources
/// never combine into one meaning: a mean anomaly with another source's
/// epoch, or an atmosphere type with another source's description.
const GROUPS: &[&[&str]] = &[&["MeanAnomaly", "MeanAnomalyTimestamp"], &["AtmosphereType", "Atmosphere"]];

const PLACEHOLDER_NAME: &str = "Unknown body";

fn group_of(key: &str) -> Option<&'static [&'static str]> {
    GROUPS.iter().copied().find(|g| g.contains(&key))
}

/// Compose one system. With `external == None` every journal body comes
/// back unchanged and fully journal-sourced.
pub fn compose(journal: &[JournalBody<'_>], external: Option<&ExternalSystem>) -> Composition {
    let by_id: BTreeMap<i64, &ExternalBody> =
        external.map(|s| s.bodies.iter().map(|b| (b.body_id, b)).collect()).unwrap_or_default();
    let mut out = Composition::default();
    let mut journal_ids = BTreeSet::new();

    for body in journal {
        journal_ids.insert(body.id);
        let mut composed = journal_only(body);
        if let Some(ext) = by_id.get(&body.id) {
            if let Some(conflict) = identity_conflict(body, ext) {
                out.identity_conflicts.push(conflict);
            } else {
                merge(&mut composed, body, ext);
            }
        }
        out.bodies.push(composed);
    }
    for (id, ext) in by_id {
        if !journal_ids.contains(&id) {
            let provenance = ext
                .scan
                .keys()
                .cloned()
                .chain(["@name".into(), "@kind".into()])
                .map(|k| (k, Source::External))
                .collect();
            out.bodies.push(ComposedBody {
                id,
                name: ext.name.clone(),
                kind: ext.kind.as_str().into(),
                scan: ext.scan.clone(),
                provenance,
                external_only: true,
                conflicts: Vec::new(),
            });
        }
    }
    out
}

fn journal_only(body: &JournalBody<'_>) -> ComposedBody {
    let provenance =
        body.scan.keys().cloned().chain(["@name".into(), "@kind".into()]).map(|k| (k, Source::Journal)).collect();
    ComposedBody {
        id: body.id,
        name: body.name.into(),
        kind: body.kind.into(),
        scan: body.scan.clone(),
        provenance,
        external_only: false,
        conflicts: Vec::new(),
    }
}

fn name_known(name: &str) -> bool {
    !name.trim().is_empty() && name != PLACEHOLDER_NAME
}

/// BodyIDs are only system-scoped; a different name or physical kind means
/// the records describe different objects, so the external one is ignored.
fn identity_conflict(body: &JournalBody<'_>, ext: &ExternalBody) -> Option<IdentityConflict> {
    let names_agree = !name_known(body.name) || body.name == ext.name;
    let kinds_agree = body.kind == "Unknown" || body.kind == ext.kind.as_str();
    (!names_agree || !kinds_agree).then(|| IdentityConflict {
        body_id: body.id,
        journal_name: body.name.into(),
        external_name: ext.name.clone(),
        journal_kind: body.kind.into(),
        external_kind: ext.kind.as_str().into(),
    })
}

fn merge(composed: &mut ComposedBody, body: &JournalBody<'_>, ext: &ExternalBody) {
    if !name_known(body.name) {
        composed.name = ext.name.clone();
        composed.provenance.insert("@name".into(), Source::External);
    }
    if body.kind == "Unknown" {
        composed.kind = ext.kind.as_str().into();
        composed.provenance.insert("@kind".into(), Source::External);
    }
    let recorded = |key: &str| body.scan.get(key).is_some_and(|v| !v.is_null());
    let mut handled = BTreeSet::new();
    for (key, value) in &ext.scan {
        if !handled.insert(key.as_str()) {
            continue;
        }
        match group_of(key) {
            Some(group) => {
                for k in group {
                    handled.insert(k);
                }
                if group.iter().any(|k| recorded(k)) {
                    compare_group(composed, body, ext, group);
                } else {
                    for k in group {
                        if let Some(v) = ext.scan.get(*k) {
                            composed.scan.insert((*k).into(), v.clone());
                            composed.provenance.insert((*k).into(), Source::External);
                        }
                    }
                }
            }
            None if recorded(key) => {
                let journal = &body.scan[key];
                if !values_agree(journal, value) {
                    composed.conflicts.push(FieldConflict {
                        key: key.clone(),
                        journal: journal.clone(),
                        external: value.clone(),
                    });
                }
            }
            None => {
                composed.scan.insert(key.clone(), value.clone());
                composed.provenance.insert(key.clone(), Source::External);
            }
        }
    }
}

/// A group already present in the journal is never touched. Its members
/// are compared only when they describe the same moment: a mean anomaly
/// sampled at another time is a different measurement, not a conflict.
fn compare_group(composed: &mut ComposedBody, body: &JournalBody<'_>, ext: &ExternalBody, group: &[&str]) {
    if group.contains(&"MeanAnomaly") {
        let epoch = |scan: &Map<String, Value>| {
            scan.get("MeanAnomalyTimestamp").and_then(Value::as_str).and_then(crate::catalog::normalized_journal_utc)
        };
        // A journal `null` epoch (unknown, set by the importer) never matches.
        let same_epoch = matches!((epoch(body.scan), epoch(&ext.scan)), (Some(a), Some(b)) if a == b);
        if !same_epoch {
            return;
        }
    }
    // The epoch itself was compared above in normalized form; its spelling
    // ("…00Z" vs "…00.000Z") is not a disagreement.
    for key in group.iter().filter(|k| **k != "MeanAnomalyTimestamp") {
        if let (Some(j), Some(e)) = (body.scan.get(*key), ext.scan.get(*key)) {
            if !j.is_null() && !values_agree(j, e) {
                composed.conflicts.push(FieldConflict { key: (*key).into(), journal: j.clone(), external: e.clone() });
            }
        }
    }
}

/// Equality with a relative tolerance for numbers: Spansh stores converted
/// copies of journal values (AU, days, km, g), so exact float equality would
/// report rounding as conflicts. 1e-6 is far below any real scan difference.
pub fn values_agree(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => match (x.as_f64(), y.as_f64()) {
            (Some(x), Some(y)) => (x - y).abs() <= 1e-6 * x.abs().max(y.abs()) + 1e-12,
            _ => x == y,
        },
        (Value::Array(x), Value::Array(y)) => x.len() == y.len() && x.iter().zip(y).all(|(a, b)| values_agree(a, b)),
        (Value::Object(x), Value::Object(y)) => {
            x.len() == y.len() && x.iter().all(|(k, v)| y.get(k).is_some_and(|w| values_agree(v, w)))
        }
        _ => a == b,
    }
}

/// Why a system qualifies for one external request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MissingReason {
    /// No journal record says how many stars and planets the system has
    /// (no FSS discovery count is stored), so completeness is unknown.
    BodyCountUnknown,
    /// The recorded count exceeds the stars and planets in the journal.
    BodiesMissing { recorded: u32, known: u32 },
    /// A body referenced as a parent has no journal record (stars, planets,
    /// and barycentres other than the outermost root of a chain).
    ParentMissing { body_id: i64 },
    /// A journal body lacks fields that Spansh can supply.
    FieldsMissing { body_id: i64, fields: Vec<&'static str> },
}

const ORBIT: &[&str] =
    &["SemiMajorAxis", "Eccentricity", "OrbitalInclination", "Periapsis", "AscendingNode", "OrbitalPeriod"];
const PLANET_FIELDS: &[&str] = &[
    "PlanetClass",
    "Radius",
    "MassEM",
    "SurfaceGravity",
    "SurfaceTemperature",
    "SurfacePressure",
    "RotationPeriod",
    "AxialTilt",
    "Landable",
    "TidalLock",
    "Volcanism",
    "TerraformState",
    "AtmosphereType",
    "Parents",
];
const STAR_FIELDS: &[&str] = &[
    "StarType",
    "Subclass",
    "Luminosity",
    "StellarMass",
    "Radius",
    "AbsoluteMagnitude",
    "Age_MY",
    "SurfaceTemperature",
    "RotationPeriod",
    "AxialTilt",
];

/// Key for a body known only from signals or references: no Scan recorded
/// whether it is a star or a planet.
pub const UNSCANNED: &str = "@class";

/// Fields a complete journal record of this kind always carries and that
/// Spansh can also supply. Optional-by-nature fields (rings, materials,
/// composition, reserves, atmosphere composition) are deliberately absent:
/// requiring them would flag every gas giant or airless world forever.
/// Two journal shapes are complete as they are, because Spansh has nothing
/// to add (checked against the owner's journals and samples, 2026-12-16):
/// belt clusters (scanned, never classed; Spansh lists none) and gas giants
/// (journals never write `AtmosphereType` for them; Spansh gives null).
fn expected_fields(kind: &str, name: &str, scan: &Map<String, Value>) -> Vec<&'static str> {
    let orbits = scan.get("Parents").and_then(Value::as_array).is_some_and(|p| !p.is_empty());
    let mut fields: Vec<&'static str> = match kind {
        "Planet" => PLANET_FIELDS.to_vec(),
        "Star" => STAR_FIELDS.to_vec(),
        // Catalogue barycentres come from ScanBaryCentre, which records an orbit.
        "Barycentre" => return [ORBIT, &["MeanAnomaly"]].concat(),
        _ if is_belt_cluster(name) => return Vec::new(),
        _ => return vec![UNSCANNED],
    };
    if kind == "Planet" && is_gas_giant(scan) {
        fields.retain(|f| *f != "AtmosphereType");
    }
    if kind == "Planet" || orbits {
        fields.extend_from_slice(ORBIT);
        fields.push("MeanAnomaly");
    }
    fields
}

/// Journal belt-cluster names end in "<letter> Belt Cluster <n>".
fn is_belt_cluster(name: &str) -> bool {
    name.rsplit_once(" Belt Cluster ").is_some_and(|(_, n)| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
}

fn is_gas_giant(scan: &Map<String, Value>) -> bool {
    scan.get("PlanetClass").and_then(Value::as_str).is_some_and(|c| c.to_ascii_lowercase().contains("gas giant"))
}

/// Decide whether one external request is justified for this system. The
/// owner's rule (2026-12-13): call only when the system has missing info.
/// `recorded_body_count` is the journal FSS count of stars and planets when
/// known; without it completeness cannot be shown, which counts as missing.
pub fn missing_info(journal: &[JournalBody<'_>], recorded_body_count: Option<u32>) -> Vec<MissingReason> {
    let mut reasons = Vec::new();
    let known = journal.iter().filter(|b| matches!(b.kind, "Star" | "Planet")).count() as u32;
    match recorded_body_count {
        None => reasons.push(MissingReason::BodyCountUnknown),
        Some(recorded) if recorded > known => reasons.push(MissingReason::BodiesMissing { recorded, known }),
        Some(_) => {}
    }
    let ids: BTreeSet<i64> = journal.iter().map(|b| b.id).collect();
    let mut missing_parents = BTreeSet::new();
    for body in journal {
        let missing: Vec<&'static str> = expected_fields(body.kind, body.name, body.scan)
            .into_iter()
            .filter(|f| *f == UNSCANNED || body.scan.get(*f).is_none_or(Value::is_null))
            .collect();
        if !missing.is_empty() {
            reasons.push(MissingReason::FieldsMissing { body_id: body.id, fields: missing });
        }
        if let Some(chain) = body.scan.get("Parents").and_then(Value::as_array) {
            for (i, entry) in chain.iter().enumerate() {
                let Some((kind, id)) = entry.as_object().and_then(|o| o.iter().next()) else { continue };
                let Some(id) = id.as_i64() else { continue };
                // The outermost barycentre is the system root: it has no orbit.
                let root = kind == "Null" && i + 1 == chain.len();
                if !root && kind != "Ring" && !ids.contains(&id) {
                    missing_parents.insert(id);
                }
            }
        }
    }
    reasons.extend(missing_parents.into_iter().map(|body_id| MissingReason::ParentMissing { body_id }));
    reasons
}

#[cfg(test)]
mod tests {
    use super::super::spansh::ExternalKind;
    use super::*;
    use serde_json::json;

    fn map(v: Value) -> Map<String, Value> {
        v.as_object().unwrap().clone()
    }

    fn ext_body(id: i64, name: &str, kind: ExternalKind, scan: Value) -> ExternalBody {
        ExternalBody {
            body_id: id,
            id64: ((id as u64) << 55) + 42,
            name: name.into(),
            kind,
            scan: map(scan),
            source_updated_at: None,
            phase_without_epoch: false,
        }
    }

    fn system(bodies: Vec<ExternalBody>) -> ExternalSystem {
        ExternalSystem {
            address: 42,
            name: "Sys".into(),
            source_updated_at: None,
            coords: None,
            body_count: None,
            bodies,
            drift: vec![],
        }
    }

    /// A complete journal planet record (journal units).
    fn full_planet() -> Map<String, Value> {
        map(json!({
            "event":"Scan","timestamp":"2026-12-01T00:00:00Z","PlanetClass":"Icy body","Radius":1.0e6,"MassEM":0.01,
            "SurfaceGravity":1.0,"SurfaceTemperature":80.0,"SurfacePressure":0.0,"RotationPeriod":1.0e5,"AxialTilt":0.1,
            "Landable":true,"TidalLock":true,"Volcanism":"","TerraformState":"","AtmosphereType":"None","Atmosphere":"",
            "Parents":[{"Star":0}],"SemiMajorAxis":1.0e10,"Eccentricity":0.0,"OrbitalInclination":0.0,"Periapsis":0.0,
            "AscendingNode":0.0,"OrbitalPeriod":1.0e6,"MeanAnomaly":10.0,"MeanAnomalyTimestamp":"2026-12-01T00:00:00Z"
        }))
    }

    fn full_star() -> Map<String, Value> {
        map(json!({
            "event":"Scan","StarType":"K","Subclass":3,"Luminosity":"Va","StellarMass":0.7,"Radius":5.0e8,
            "AbsoluteMagnitude":6.0,"Age_MY":5000,"SurfaceTemperature":4500.0,"RotationPeriod":2.0e6,"AxialTilt":0.0
        }))
    }

    #[test]
    fn without_external_data_the_journal_is_returned_unchanged() {
        let planet = full_planet();
        let journal = [JournalBody { id: 1, name: "Sys 1", kind: "Planet", scan: &planet }];
        let c = compose(&journal, None);
        assert_eq!(c.bodies.len(), 1);
        assert_eq!(c.bodies[0].scan, planet);
        assert!(c.bodies[0].provenance.values().all(|s| *s == Source::Journal));
        assert!(!c.bodies[0].external_only && c.identity_conflicts.is_empty());
    }

    #[test]
    fn journal_values_win_and_disagreements_are_reported() {
        let planet = full_planet();
        let ext = system(vec![ext_body(
            1,
            "Sys 1",
            ExternalKind::Planet,
            json!({"Radius":1.0e6 * (1.0 + 1e-9),"MassEM":0.02,"ReserveLevel":"PristineResources"}),
        )]);
        let journal = [JournalBody { id: 1, name: "Sys 1", kind: "Planet", scan: &planet }];
        let b = &compose(&journal, Some(&ext)).bodies[0];
        assert_eq!(b.scan["Radius"], json!(1.0e6), "rounding-level difference keeps journal, no conflict");
        assert_eq!(b.scan["MassEM"], json!(0.01));
        assert_eq!(
            b.conflicts,
            vec![FieldConflict { key: "MassEM".into(), journal: json!(0.01), external: json!(0.02) }]
        );
        assert_eq!(b.scan["ReserveLevel"], json!("PristineResources"));
        assert_eq!(b.provenance["ReserveLevel"], Source::External);
        assert_eq!(b.provenance["MassEM"], Source::Journal);
    }

    #[test]
    fn journal_present_keys_are_never_altered() {
        // Property over every key of a full record: whatever the external
        // record says, each journal key keeps its exact journal value.
        let planet = full_planet();
        let mut hostile = Map::new();
        for key in planet.keys() {
            hostile.insert(key.clone(), json!("external"));
        }
        hostile.insert("Rings".into(), json!([]));
        let ext = system(vec![ext_body(1, "Sys 1", ExternalKind::Planet, Value::Object(hostile))]);
        let journal = [JournalBody { id: 1, name: "Sys 1", kind: "Planet", scan: &planet }];
        let b = &compose(&journal, Some(&ext)).bodies[0];
        for (key, value) in &planet {
            assert_eq!(&b.scan[key], value, "{key}");
            assert_eq!(b.provenance[key], Source::Journal, "{key}");
        }
        assert_eq!(b.provenance["Rings"], Source::External);
    }

    #[test]
    fn phase_is_filled_only_as_a_pair() {
        let mut legacy = full_planet();
        legacy.remove("MeanAnomalyTimestamp"); // phase epoch falls back to the journal timestamp
        let mut no_phase = full_planet();
        no_phase.remove("MeanAnomaly");
        no_phase.remove("MeanAnomalyTimestamp");
        let ext_scan = json!({"MeanAnomaly":200.0,"MeanAnomalyTimestamp":"2026-12-05T00:00:00Z"});
        let ext = system(vec![
            ext_body(1, "Sys 1", ExternalKind::Planet, ext_scan.clone()),
            ext_body(2, "Sys 2", ExternalKind::Planet, ext_scan),
        ]);
        let journal = [
            JournalBody { id: 1, name: "Sys 1", kind: "Planet", scan: &legacy },
            JournalBody { id: 2, name: "Sys 2", kind: "Planet", scan: &no_phase },
        ];
        let c = compose(&journal, Some(&ext));
        let (a, b) = (&c.bodies[0], &c.bodies[1]);
        assert_eq!(a.scan["MeanAnomaly"], json!(10.0));
        assert!(!a.scan.contains_key("MeanAnomalyTimestamp"), "never borrow an external epoch");
        assert!(a.conflicts.is_empty(), "different epochs are different measurements");
        assert_eq!(b.scan["MeanAnomaly"], json!(200.0));
        assert_eq!(b.scan["MeanAnomalyTimestamp"], json!("2026-12-05T00:00:00Z"));
        assert_eq!(b.provenance["MeanAnomalyTimestamp"], Source::External);
    }

    #[test]
    fn same_epoch_phase_disagreement_is_a_conflict() {
        let planet = full_planet();
        let ext = system(vec![ext_body(
            1,
            "Sys 1",
            ExternalKind::Planet,
            json!({"MeanAnomaly":11.0,"MeanAnomalyTimestamp":"2026-12-01T00:00:00Z"}),
        )]);
        let journal = [JournalBody { id: 1, name: "Sys 1", kind: "Planet", scan: &planet }];
        let b = &compose(&journal, Some(&ext)).bodies[0];
        assert_eq!(b.conflicts.len(), 1);
        assert_eq!(b.conflicts[0].key, "MeanAnomaly");
    }

    #[test]
    fn epochs_compare_in_normalized_form_and_null_never_matches() {
        let mut fractional = full_planet();
        fractional.insert("MeanAnomalyTimestamp".into(), json!("2026-12-01T00:00:00.000Z"));
        let mut unknown = full_planet();
        unknown.insert("MeanAnomalyTimestamp".into(), Value::Null); // importer: epoch unknown
        let ext_scan = json!({"MeanAnomaly":11.0,"MeanAnomalyTimestamp":"2026-12-01T00:00:00Z"});
        let ext = system(vec![
            ext_body(1, "Sys 1", ExternalKind::Planet, ext_scan.clone()),
            ext_body(2, "Sys 2", ExternalKind::Planet, ext_scan),
        ]);
        let journal = [
            JournalBody { id: 1, name: "Sys 1", kind: "Planet", scan: &fractional },
            JournalBody { id: 2, name: "Sys 2", kind: "Planet", scan: &unknown },
        ];
        let c = compose(&journal, Some(&ext));
        assert_eq!(c.bodies[0].conflicts.len(), 1, "same instant, different angle");
        let b = &c.bodies[1];
        assert!(b.conflicts.is_empty());
        assert_eq!(b.scan["MeanAnomaly"], json!(10.0));
        assert_eq!(b.scan["MeanAnomalyTimestamp"], Value::Null, "an unknown journal epoch is not filled");
    }

    #[test]
    fn atmosphere_type_and_text_are_not_mixed() {
        let mut planet = full_planet();
        planet.remove("Atmosphere"); // journal type recorded, text missing
        let ext =
            system(vec![ext_body(1, "Sys 1", ExternalKind::Planet, json!({"AtmosphereType":"None","Atmosphere":""}))]);
        let journal = [JournalBody { id: 1, name: "Sys 1", kind: "Planet", scan: &planet }];
        let b = &compose(&journal, Some(&ext)).bodies[0];
        assert!(!b.scan.contains_key("Atmosphere"));
    }

    #[test]
    fn identity_conflicts_ignore_the_external_body() {
        let planet = full_planet();
        let ext = system(vec![
            ext_body(1, "Other name", ExternalKind::Planet, json!({"ReserveLevel":"MajorResources"})),
            ext_body(2, "Sys 2", ExternalKind::Star, json!({"StarType":"M"})),
        ]);
        let journal = [
            JournalBody { id: 1, name: "Sys 1", kind: "Planet", scan: &planet },
            JournalBody { id: 2, name: "Sys 2", kind: "Planet", scan: &planet },
        ];
        let c = compose(&journal, Some(&ext));
        assert_eq!(c.identity_conflicts.len(), 2);
        assert!(c.bodies.iter().all(|b| !b.scan.contains_key("ReserveLevel") && !b.scan.contains_key("StarType")));
    }

    #[test]
    fn unknown_journal_rows_take_external_identity() {
        let empty = Map::new();
        let ext = system(vec![ext_body(5, "Sys 5", ExternalKind::Planet, json!({"PlanetClass":"Rocky body"}))]);
        let journal = [JournalBody { id: 5, name: PLACEHOLDER_NAME, kind: "Unknown", scan: &empty }];
        let b = &compose(&journal, Some(&ext)).bodies[0];
        assert_eq!((b.name.as_str(), b.kind.as_str()), ("Sys 5", "Planet"));
        assert_eq!(b.provenance["@kind"], Source::External);
        assert_eq!(b.provenance["@name"], Source::External);
        assert!(!b.external_only, "a journal row exists, so the body is known to the player");
    }

    #[test]
    fn external_only_bodies_are_flagged() {
        let star = full_star();
        let ext = system(vec![ext_body(3, "Sys 3", ExternalKind::Planet, json!({"PlanetClass":"Water world"}))]);
        let journal = [JournalBody { id: 0, name: "Sys A", kind: "Star", scan: &star }];
        let c = compose(&journal, Some(&ext));
        let extra = c.bodies.iter().find(|b| b.id == 3).unwrap();
        assert!(extra.external_only);
        assert!(extra.provenance.values().all(|s| *s == Source::External));
        assert!(!c.bodies[0].external_only);
    }

    #[test]
    fn complete_system_needs_no_request() {
        let (star, planet) = (full_star(), full_planet());
        let journal = [
            JournalBody { id: 0, name: "Sys A", kind: "Star", scan: &star },
            JournalBody { id: 1, name: "Sys 1", kind: "Planet", scan: &planet },
        ];
        assert_eq!(missing_info(&journal, Some(2)), vec![]);
    }

    #[test]
    fn missing_info_reasons() {
        let star = full_star();
        let mut planet = full_planet();
        planet.remove("MeanAnomaly");
        planet.insert("Parents".into(), json!([{"Planet":7},{"Null":4},{"Star":0},{"Null":9}]));
        let empty = Map::new();
        let journal = [
            JournalBody { id: 0, name: "Sys A", kind: "Star", scan: &star },
            JournalBody { id: 1, name: "Sys 1", kind: "Planet", scan: &planet },
            JournalBody { id: 8, name: PLACEHOLDER_NAME, kind: "Unknown", scan: &empty },
        ];
        assert_eq!(
            missing_info(&journal, Some(5)),
            vec![
                MissingReason::BodiesMissing { recorded: 5, known: 2 },
                MissingReason::FieldsMissing { body_id: 1, fields: vec!["MeanAnomaly"] },
                MissingReason::FieldsMissing { body_id: 8, fields: vec![UNSCANNED] },
                // Planet 7 and barycentre 4 are missing; root barycentre 9 has no orbit.
                MissingReason::ParentMissing { body_id: 4 },
                MissingReason::ParentMissing { body_id: 7 },
            ]
        );
        assert_eq!(missing_info(&journal[..1], None), vec![MissingReason::BodyCountUnknown]);
    }

    /// Journal shapes from Graea Hypue TJ-Q d5-19 (2021): belt clusters carry
    /// no class and gas giants no AtmosphereType, and Spansh supplies neither.
    #[test]
    fn belt_clusters_and_gas_giant_atmospheres_are_not_missing() {
        let star = full_star();
        let belt = map(json!({"event":"Scan","Parents":[{"Ring":1},{"Star":0}],"ScanType":"AutoScan"}));
        let mut giant = full_planet();
        giant.insert("PlanetClass".into(), json!("Sudarsky class III gas giant"));
        giant.remove("AtmosphereType");
        let mut life = giant.clone();
        life.insert("PlanetClass".into(), json!("Gas giant with water based life"));
        let mut rocky = full_planet();
        rocky.remove("AtmosphereType");
        let journal = [
            JournalBody { id: 0, name: "Sys A", kind: "Star", scan: &star },
            JournalBody { id: 2, name: "Sys A Belt Cluster 1", kind: "Unknown", scan: &belt },
            JournalBody { id: 16, name: "Sys B Belt Cluster 12", kind: "Unknown", scan: &belt },
            JournalBody { id: 17, name: "Sys 2", kind: "Planet", scan: &giant },
            JournalBody { id: 28, name: "Sys 3", kind: "Planet", scan: &life },
            JournalBody { id: 19, name: "Sys 2 a", kind: "Planet", scan: &rocky },
            // Not a belt-cluster name: still a body with no recorded class.
            JournalBody { id: 30, name: "Sys Belt Cluster", kind: "Unknown", scan: &belt },
        ];
        assert_eq!(
            missing_info(&journal, Some(4)),
            vec![
                MissingReason::FieldsMissing { body_id: 19, fields: vec!["AtmosphereType"] },
                MissingReason::FieldsMissing { body_id: 30, fields: vec![UNSCANNED] },
            ]
        );
    }

    #[test]
    fn orbiting_stars_and_barycentres_need_orbits() {
        let mut companion = full_star();
        companion.insert("Parents".into(), json!([{"Null":1}]));
        let bary = map(json!({"SemiMajorAxis":1.0e9}));
        let journal = [
            JournalBody { id: 2, name: "Sys B", kind: "Star", scan: &companion },
            JournalBody { id: 1, name: "Sys 1", kind: "Barycentre", scan: &bary },
        ];
        let reasons = missing_info(&journal, Some(1));
        assert_eq!(
            reasons[0],
            MissingReason::FieldsMissing {
                body_id: 2,
                fields: vec![
                    "SemiMajorAxis",
                    "Eccentricity",
                    "OrbitalInclination",
                    "Periapsis",
                    "AscendingNode",
                    "OrbitalPeriod",
                    "MeanAnomaly"
                ]
            }
        );
        assert_eq!(
            reasons[1],
            MissingReason::FieldsMissing {
                body_id: 1,
                fields: vec![
                    "Eccentricity",
                    "OrbitalInclination",
                    "Periapsis",
                    "AscendingNode",
                    "OrbitalPeriod",
                    "MeanAnomaly"
                ]
            }
        );
    }

    #[test]
    fn numeric_agreement_is_relative() {
        assert!(values_agree(&json!(149_597_870_700.0), &json!(149_597_870_700.1)));
        assert!(!values_agree(&json!(1.0), &json!(1.001)));
        assert!(values_agree(&json!([{"a":1.0}]), &json!([{"a":1.0000000001}])));
        assert!(!values_agree(&json!({"a":1}), &json!({"a":1,"b":2})));
        assert!(!values_agree(&json!("x"), &json!(1)));
    }
}
