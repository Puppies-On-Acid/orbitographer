//! Optional check against real Spansh responses and the owner's journals.
//!
//! Set `ORBITOGRAPHER_SPANSH_SAMPLES` to a private folder holding
//! `GET /api/dump/{id64}` responses saved verbatim (`*.json`) and
//! `journal-scans.jsonl` (the journal `Scan`/`ScanBaryCentre` lines for
//! those systems). Neither may be committed: Spansh data has no stated
//! redistribution terms and journals are personal. Without the variable the
//! test skips with a reason.

use std::collections::BTreeMap;
use std::path::Path;

use serde_json::{Map, Value};

use super::compose::{compose, JournalBody};
use super::spansh::{parse_dump_response, DriftKind};

const VARIABLE: &str = "ORBITOGRAPHER_SPANSH_SAMPLES";

/// (SystemAddress, BodyID) → (name, catalogue kind, merged journal fields).
type JournalRows = BTreeMap<(u64, i64), (String, String, Map<String, Value>)>;

/// Merge journal events per body the way the catalogue does for this
/// purpose: later non-null values win, and a recorded MeanAnomaly carries
/// its own event's timestamp as `MeanAnomalyTimestamp`.
fn journal_bodies(path: &Path) -> JournalRows {
    let mut out = JournalRows::new();
    for line in std::fs::read_to_string(path).expect("journal-scans.jsonl").lines() {
        let Ok(Value::Object(event)) = serde_json::from_str::<Value>(line) else { continue };
        let (Some(address), Some(id)) =
            (event.get("SystemAddress").and_then(Value::as_u64), event.get("BodyID").and_then(Value::as_i64))
        else {
            continue;
        };
        let kind = if event.get("event").and_then(Value::as_str) == Some("ScanBaryCentre") {
            "Barycentre"
        } else if event.contains_key("StarType") {
            "Star"
        } else if event.contains_key("PlanetClass") {
            "Planet"
        } else {
            "Unknown"
        };
        let entry = out.entry((address, id)).or_insert_with(|| ("Unknown body".into(), "Unknown".into(), Map::new()));
        if let Some(name) = event.get("BodyName").and_then(Value::as_str) {
            entry.0 = name.into();
        }
        if kind != "Unknown" {
            entry.1 = kind.into();
        }
        for (key, value) in &event {
            if !value.is_null() && !matches!(key.as_str(), "SystemAddress" | "BodyID") {
                entry.2.insert(key.clone(), value.clone());
            }
        }
        if event.contains_key("MeanAnomaly") {
            entry.2.insert("MeanAnomalyTimestamp".into(), event["timestamp"].clone());
        }
    }
    out
}

#[test]
fn owner_samples_agree_with_journals() {
    let Some(folder) = std::env::var_os(VARIABLE) else {
        eprintln!("skipped: {VARIABLE} is not set (private Spansh samples and journal lines)");
        return;
    };
    let folder = Path::new(&folder);
    let journal = journal_bodies(&folder.join("journal-scans.jsonl"));
    let (mut systems, mut compared, mut filled, mut external_only) = (0, 0, 0, 0);
    let mut problems = Vec::new();
    let (mut filled_keys, mut unknown_fields) = (BTreeMap::<String, usize>::new(), BTreeMap::<String, usize>::new());
    let mut entries: Vec<_> = std::fs::read_dir(folder).expect("sample folder").flatten().map(|e| e.path()).collect();
    entries.sort();
    for path in entries.into_iter().filter(|p| p.extension().is_some_and(|e| e == "json")) {
        let raw = std::fs::read_to_string(&path).unwrap();
        let address = serde_json::from_str::<Value>(&raw).unwrap()["system"]["id64"].as_u64().unwrap();
        let system = parse_dump_response(&raw, address).expect("sample parses");
        systems += 1;
        for drift in &system.drift {
            if drift.kind == DriftKind::UnknownField {
                *unknown_fields.entry(drift.field.clone()).or_default() += 1;
            } else {
                problems.push(format!("{}: drift {:?}", path.display(), drift));
            }
        }
        let rows: Vec<_> = journal.iter().filter(|((a, _), _)| *a == address).collect();
        let bodies: Vec<JournalBody<'_>> =
            rows.iter().map(|((_, id), (name, kind, scan))| JournalBody { id: *id, name, kind, scan }).collect();
        let composition = compose(&bodies, Some(&system));
        for conflict in &composition.identity_conflicts {
            problems.push(format!("{}: identity {:?}", system.name, conflict));
        }
        for body in &composition.bodies {
            if body.external_only {
                external_only += 1;
                continue;
            }
            for conflict in &body.conflicts {
                problems.push(format!("{}: {} {:?}", system.name, body.name, conflict));
            }
            if let Some(ext) = system.bodies.iter().find(|b| b.body_id == body.id) {
                let journal_scan = &rows.iter().find(|((_, id), _)| *id == body.id).unwrap().1 .2;
                compared += ext.scan.keys().filter(|k| journal_scan.contains_key(*k)).count();
            }
            for (key, source) in &body.provenance {
                if *source == super::compose::Source::External {
                    filled += 1;
                    *filled_keys.entry(key.clone()).or_default() += 1;
                }
            }
        }
    }
    eprintln!(
        "{systems} systems, {compared} journal/Spansh field pairs compared, {filled} journal gaps filled, \
         {external_only} external-only bodies\nfilled: {filled_keys:?}\nunknown schema fields: {unknown_fields:?}"
    );
    assert!(systems > 0, "no *.json samples in {}", folder.display());
    assert!(problems.is_empty(), "{}", problems.join("\n"));
}
