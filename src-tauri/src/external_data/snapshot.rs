//! Apply stored community data to one journal snapshot.
//!
//! Only `get_system`'s returned copy changes. The catalogue, personal
//! records and discovery are computed natively from journal tables and
//! never see these values. Journal-known bodies gain only the fields their
//! journal record lacks; bodies known only to Spansh are counted here but not
//! added to the snapshot (counts, forecasts, eclipses and lighting iterate
//! snapshot bodies, so drawing them needs its own reviewed change).

use serde::Serialize;
use serde_json::Value;

use super::compose::{compose, missing_info, JournalBody, MissingReason, Source, UNSCANNED};
use super::store::{Stored, PROVIDER};
use crate::catalog::{BodyRecord, SystemSnapshot};

/// Per-body provenance, present only when community data changed or
/// questioned this body.
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BodyCommunity {
    /// Scan keys (plus `@name`/`@kind`) whose values came from community data.
    pub filled: Vec<String>,
    /// Journal values kept where the community value disagrees.
    pub conflicts: Vec<CommunityConflict>,
    /// The whole body is known only from community data (P2b): never
    /// scanned, visited or discovered by the player.
    #[serde(skip_serializing_if = "is_false")]
    pub community_only: bool,
}

fn is_false(value: &bool) -> bool {
    !*value
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CommunityConflict {
    pub key: String,
    pub journal: Value,
    pub community: Value,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CommunityIdentityConflict {
    pub body_id: i64,
    pub journal_name: String,
    pub community_name: String,
    pub journal_kind: String,
    pub community_kind: String,
}

/// Present on a snapshot only while community data is enabled.
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SystemCommunity {
    pub provider: String,
    /// `stored`, `notFound` (the provider has no record) or `none`.
    pub status: String,
    pub retrieved_at: Option<String>,
    pub source_updated_at: Option<String>,
    pub filled_fields: u32,
    pub conflicts: u32,
    /// Bodies the stored record lists that the journal does not (not drawn).
    pub community_only_bodies: u32,
    pub identity_conflicts: Vec<CommunityIdentityConflict>,
    /// The journal record lacks information community data could supply
    /// (the same test that decides whether a fetch is justified).
    pub missing_info: bool,
    /// What is missing, grouped by kind with body counts, so its size does
    /// not grow with the system (one line per kind in the overview).
    pub missing: MissingSummary,
    /// The journals never recorded this system; everything in
    /// it comes from community data (absent = false).
    #[serde(skip_serializing_if = "is_false")]
    pub community_only_system: bool,
}

#[derive(Serialize, Debug, Clone, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct MissingSummary {
    /// No FSS body count is recorded, so completeness cannot be shown.
    pub body_count_unknown: bool,
    /// FSS stars and planets recorded versus those with journal records.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bodies_missing: Option<MissingBodies>,
    /// Referenced parents (stars, planets, inner barycentres) with no record.
    pub parents_missing: u32,
    /// Bodies known only from signals or references, with no Scan.
    pub unscanned_bodies: u32,
    /// Per journal field, how many bodies lack it; most frequent first.
    pub fields: Vec<MissingField>,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MissingBodies {
    pub recorded: u32,
    pub known: u32,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MissingField {
    pub field: String,
    pub bodies: u32,
}

fn summarize(reasons: &[MissingReason]) -> MissingSummary {
    let mut summary = MissingSummary::default();
    let mut fields: std::collections::BTreeMap<&'static str, u32> = std::collections::BTreeMap::new();
    for reason in reasons {
        match reason {
            MissingReason::BodyCountUnknown => summary.body_count_unknown = true,
            MissingReason::BodiesMissing { recorded, known } => {
                summary.bodies_missing = Some(MissingBodies { recorded: *recorded, known: *known });
            }
            MissingReason::ParentMissing { .. } => summary.parents_missing += 1,
            MissingReason::FieldsMissing { fields: missing, .. } => {
                for field in missing {
                    if *field == UNSCANNED {
                        summary.unscanned_bodies += 1;
                    } else {
                        *fields.entry(field).or_default() += 1;
                    }
                }
            }
        }
    }
    let mut fields: Vec<MissingField> =
        fields.into_iter().map(|(field, bodies)| MissingField { field: field.into(), bodies }).collect();
    // Stable: equal counts keep alphabetical order from the map.
    fields.sort_by_key(|f| std::cmp::Reverse(f.bodies));
    summary.fields = fields;
    summary
}

/// Apply `stored` (if any) to `snapshot`. Journal values are never replaced.
/// Compose a system the journals never recorded. Every stored
/// body becomes community-only (P2b path); the journal-completeness test does
/// not apply, so `missingInfo` is false and nothing triggers a fetch.
pub fn apply_community_only(snapshot: &mut SystemSnapshot, stored: &Stored) {
    debug_assert!(snapshot.bodies.is_empty());
    apply(snapshot, Some(stored));
    if let Some(community) = snapshot.community.as_mut() {
        community.community_only_system = true;
        community.missing_info = false;
        community.missing = MissingSummary::default();
    }
}

pub fn apply(snapshot: &mut SystemSnapshot, stored: Option<&Stored>) {
    let empty = serde_json::Map::new();
    let composition_and_missing = {
        let journal: Vec<JournalBody<'_>> = snapshot
            .bodies
            .iter()
            .map(|b| JournalBody { id: b.id, name: &b.name, kind: &b.kind, scan: b.scan.as_object().unwrap_or(&empty) })
            .collect();
        let missing = missing_info(&journal, snapshot.recorded_body_count);
        let composition = match stored {
            Some(Stored::Found { system, .. }) => Some(compose(&journal, Some(system))),
            _ => None,
        };
        (composition, missing)
    };
    let (composition, missing) = composition_and_missing;
    let mut summary = SystemCommunity {
        provider: PROVIDER.into(),
        status: match stored {
            Some(Stored::Found { .. }) => "stored",
            Some(Stored::NotFound { .. }) => "notFound",
            None => "none",
        }
        .into(),
        retrieved_at: match stored {
            Some(Stored::Found { retrieved_at, .. } | Stored::NotFound { retrieved_at }) => Some(retrieved_at.clone()),
            None => None,
        },
        source_updated_at: match stored {
            Some(Stored::Found { system, .. }) => system.source_updated_at.clone(),
            _ => None,
        },
        filled_fields: 0,
        conflicts: 0,
        community_only_bodies: 0,
        identity_conflicts: Vec::new(),
        missing_info: !missing.is_empty(),
        missing: summarize(&missing),
        community_only_system: false,
    };
    if let Some(composition) = composition {
        for conflict in composition.identity_conflicts {
            summary.identity_conflicts.push(CommunityIdentityConflict {
                body_id: conflict.body_id,
                journal_name: conflict.journal_name,
                community_name: conflict.external_name,
                journal_kind: conflict.journal_kind,
                community_kind: conflict.external_kind,
            });
        }
        for composed in composition.bodies {
            if composed.external_only {
                summary.community_only_bodies += 1;
                let filled = composed.provenance.into_keys().collect();
                snapshot.community_bodies.push(BodyRecord {
                    id: composed.id,
                    name: composed.name,
                    kind: composed.kind,
                    scan: Value::Object(composed.scan),
                    community: Some(BodyCommunity { filled, conflicts: Vec::new(), community_only: true }),
                });
                continue;
            }
            let Some(record) = snapshot.bodies.iter_mut().find(|b| b.id == composed.id) else { continue };
            let filled: Vec<String> = composed
                .provenance
                .iter()
                .filter(|(_, source)| **source == Source::External)
                .map(|(key, _)| key.clone())
                .collect();
            if filled.is_empty() && composed.conflicts.is_empty() {
                continue;
            }
            summary.filled_fields += filled.len() as u32;
            summary.conflicts += composed.conflicts.len() as u32;
            if !filled.is_empty() {
                record.name = composed.name;
                record.kind = composed.kind;
                record.scan = Value::Object(composed.scan);
            }
            record.community = Some(BodyCommunity {
                filled,
                conflicts: composed
                    .conflicts
                    .into_iter()
                    .map(|c| CommunityConflict { key: c.key, journal: c.journal, community: c.external })
                    .collect(),
                community_only: false,
            });
        }
    }
    snapshot.community = Some(summary);
}

#[cfg(test)]
mod tests {
    use super::super::store::Store;
    use super::*;
    use serde_json::json;

    const ADDRESS: u64 = 9_370_295_291;

    fn body(id: i64, name: &str, kind: &str, scan: Value) -> BodyRecord {
        BodyRecord { id, name: name.into(), kind: kind.into(), scan, community: None }
    }

    fn snapshot(bodies: Vec<BodyRecord>, count: Option<u32>) -> SystemSnapshot {
        SystemSnapshot::for_tests(ADDRESS.to_string(), "Sys".into(), bodies, count)
    }

    fn stored() -> Stored {
        let store = Store::in_memory();
        store
            .put_found(
                &json!({"system": {"id64": ADDRESS, "name": "Sys", "date": "2026-12-09T22:50:33Z", "bodies": [
                    {"id64": (1u64 << 55) + ADDRESS, "bodyId": 1, "name": "Sys 1", "type": "Planet",
                     "updateTime": "2026-12-09T22:47:00Z", "radius": 1000.0, "reserveLevel": "Pristine",
                     "earthMasses": 0.5},
                    {"id64": (17u64 << 55) + ADDRESS, "bodyId": 17, "name": "Sys 17 barycentre", "type": "Barycentre",
                     "updateTime": "2026-12-09T22:47:50Z", "semiMajorAxis": 1.0},
                    {"id64": (5u64 << 55) + ADDRESS, "bodyId": 5, "name": "Sys 5", "type": "Planet",
                     "updateTime": "2026-12-09T22:47:00Z"}
                ]}}),
                "2026-12-15T10:00:00Z",
            )
            .unwrap();
        store.get(ADDRESS).unwrap().unwrap()
    }

    #[test]
    fn fills_gaps_reports_conflicts_and_counts_community_only_bodies() {
        let mut snap = snapshot(
            vec![
                body(1, "Sys 1", "Planet", json!({"event":"Scan","Radius":1_000_000.0,"MassEM":0.4})),
                body(17, "Unknown body", "Barycentre", json!({"event":"ScanBaryCentre"})),
            ],
            Some(3),
        );
        apply(&mut snap, Some(&stored()));
        let community = snap.community.as_ref().unwrap();
        assert_eq!(community.status, "stored");
        assert_eq!(community.retrieved_at.as_deref(), Some("2026-12-15T10:00:00Z"));
        assert_eq!(community.source_updated_at.as_deref(), Some("2026-12-09T22:50:33Z"));
        assert_eq!(community.community_only_bodies, 1);
        assert!(community.missing_info);
        let planet = &snap.bodies[0];
        assert_eq!(planet.scan["MassEM"], json!(0.4), "journal kept");
        assert_eq!(planet.scan["ReserveLevel"], json!("PristineResources"), "gap filled");
        let pc = planet.community.as_ref().unwrap();
        assert_eq!(pc.filled, vec!["ReserveLevel"]);
        assert_eq!(pc.conflicts[0].key, "MassEM");
        let bary = &snap.bodies[1];
        assert_eq!(bary.name, "Sys 17 barycentre");
        assert!(bary.community.as_ref().unwrap().filled.contains(&"@name".to_string()));
        assert_eq!(community.conflicts, 1);
        assert_eq!(snap.bodies.len(), 2, "community-only bodies stay out of the journal list");
        // P2b: they travel separately, in journal shape, marked community-only.
        assert_eq!(snap.community_bodies.len(), 1);
        let extra = &snap.community_bodies[0];
        assert_eq!((extra.id, extra.name.as_str(), extra.kind.as_str()), (5, "Sys 5", "Planet"));
        assert!(extra.scan.get("event").is_none(), "never shaped like a player's Scan event");
        let ec = extra.community.as_ref().unwrap();
        assert!(ec.community_only && ec.conflicts.is_empty());
        assert!(ec.filled.contains(&"@name".to_string()) && ec.filled.contains(&"@kind".to_string()));
        let json = serde_json::to_value(&snap).unwrap();
        assert_eq!(json["communityBodies"][0]["community"]["communityOnly"], json!(true));
        assert!(json["bodies"][0]["community"].get("communityOnly").is_none());
    }

    #[test]
    fn untouched_bodies_carry_no_community_block() {
        let scan = json!({"event":"Scan","Radius":1_000_000.0,"MassEM":0.5,"ReserveLevel":"PristineResources"});
        let mut snap = snapshot(vec![body(1, "Sys 1", "Planet", scan.clone())], Some(1));
        apply(&mut snap, Some(&stored()));
        assert_eq!(snap.bodies[0].scan, scan);
        assert_eq!(snap.bodies[0].community, None);
    }

    #[test]
    fn without_a_stored_record_the_snapshot_is_unchanged_apart_from_status() {
        let scan = json!({"event":"Scan","Radius":1.0});
        let mut snap = snapshot(vec![body(1, "Sys 1", "Planet", scan.clone())], None);
        apply(&mut snap, None);
        assert_eq!(snap.bodies[0].scan, scan);
        let community = snap.community.unwrap();
        assert_eq!((community.status.as_str(), community.retrieved_at), ("none", None));
        assert!(community.missing.body_count_unknown);
        let mut snap = snapshot(vec![], Some(0));
        apply(&mut snap, Some(&Stored::NotFound { retrieved_at: "2026-12-15T00:00:00Z".into() }));
        assert!(serde_json::to_value(&snap).unwrap().get("communityBodies").is_none(), "omitted when empty");
        let community = snap.community.unwrap();
        assert_eq!(community.status, "notFound");
        assert!(!community.missing_info);
    }

    #[test]
    fn missing_reasons_are_grouped_by_kind_with_body_counts() {
        let reasons = [
            MissingReason::BodiesMissing { recorded: 14, known: 9 },
            MissingReason::FieldsMissing { body_id: 7, fields: vec!["AscendingNode", "MeanAnomaly"] },
            MissingReason::FieldsMissing { body_id: 17, fields: vec!["MeanAnomaly"] },
            MissingReason::FieldsMissing { body_id: 8, fields: vec![UNSCANNED] },
            MissingReason::FieldsMissing { body_id: 9, fields: vec![UNSCANNED] },
            MissingReason::ParentMissing { body_id: 27 },
            MissingReason::ParentMissing { body_id: 37 },
        ];
        let summary = summarize(&reasons);
        assert_eq!(
            summary,
            MissingSummary {
                body_count_unknown: false,
                bodies_missing: Some(MissingBodies { recorded: 14, known: 9 }),
                parents_missing: 2,
                unscanned_bodies: 2,
                fields: vec![
                    MissingField { field: "MeanAnomaly".into(), bodies: 2 },
                    MissingField { field: "AscendingNode".into(), bodies: 1 },
                ],
            }
        );
        let json = serde_json::to_value(&summary).unwrap();
        assert_eq!(json["fields"][0], serde_json::json!({"field":"MeanAnomaly","bodies":2}));
        assert!(serde_json::to_value(MissingSummary::default()).unwrap().get("bodiesMissing").is_none());
    }
}
