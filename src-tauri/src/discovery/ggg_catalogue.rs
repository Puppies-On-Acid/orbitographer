//! Issue #102: offline confirmed Green Gas Giant catalogue (EDGGG data, used
//! with the maintainer's permission; attribution to https://ed-ggg.github.io/edggg/).
//!
//! The catalogue publishes system and body DESIGNATIONS, galactic coordinates
//! and rounded characteristics, but no SystemAddress or BodyID. Identities are
//! therefore resolved only against the user's own journal catalogue: exact
//! (whitespace/case-normalised) system and full body name, corroborated by the
//! recorded StarPos and planet class, with recorded temperature/mass/radius
//! compared within the site's rounding. A contradiction is a `conflict`, never
//! a confirmation; unmatched entries never create bodies or systems. The data
//! is embedded at compile time (no network access at run time).
use super::evidence::DiscoveryEvidence;
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::LazyLock;

pub const CATALOGUED_FACET: &str = "discovery:ggg_catalogued";
const CATALOGUE_JSON: &str = include_str!("../../../src/data/ggg/edggg-catalogue.v1.json");
/// Galactic-position corroboration tolerance (light years).
const POSITION_TOLERANCE_LY: f64 = 0.5;

#[derive(Deserialize)]
struct CatalogueFile {
    schema: String,
    attribution: String,
    permission: String,
    source: CatalogueSource,
    entries: Vec<CatalogueEntry>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CatalogueSource {
    site: String,
    repository: String,
    commit: String,
    retrieved_at: String,
    pages: usize,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogueEntry {
    pub number: u32,
    pub system: String,
    pub body: String,
    pub planet_class: String,
    pub star_pos: [f64; 3],
    pub temperature_k: Option<f64>,
    #[serde(rename = "massEM")]
    pub mass_em: Option<f64>,
    pub radius_km: Option<f64>,
    pub page: String,
}

pub struct Catalogue {
    pub attribution: String,
    pub commit: String,
    pub entries: Vec<CatalogueEntry>,
}

const CLASS_KEYS: [&str; 11] = [
    "gas1",
    "gas2",
    "gas3",
    "gas4",
    "gas5",
    "waterLife",
    "ammoniaLife",
    "waterGiant",
    "waterGiantLife",
    "helium",
    "heliumRich",
];

fn normalise(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase()
}

/// Validated catalogue, or None (fail closed: no catalogue evidence at all).
fn parse(json: &str) -> Option<Catalogue> {
    let file: CatalogueFile = serde_json::from_str(json).ok()?;
    let source = &file.source;
    if file.schema != "ggg-catalogue-1"
        || file.entries.is_empty()
        || source.commit.len() != 40
        || !source.commit.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        || !file.attribution.contains(&source.site)
        || source.site != "https://ed-ggg.github.io/edggg/"
        || source.repository != "https://github.com/ed-ggg/edggg"
        || file.permission.trim().is_empty()
        || source.retrieved_at.len() != 20
        || source.pages != file.entries.len()
    {
        return None;
    }
    let mut seen = std::collections::BTreeSet::new();
    let mut numbers = std::collections::BTreeSet::new();
    for entry in &file.entries {
        let positive = |v: Option<f64>| v.is_none_or(|x| x.is_finite() && x > 0.0);
        if normalise(&entry.system).is_empty()
            || normalise(&entry.body).is_empty()
            || !CLASS_KEYS.contains(&entry.planet_class.as_str())
            || !entry.star_pos.iter().all(|v| v.is_finite())
            || !positive(entry.temperature_k)
            || !positive(entry.mass_em)
            || !positive(entry.radius_km)
            || entry.number == 0
            || !numbers.insert(entry.number)
            || entry.page != format!("https://ed-ggg.github.io/edggg/planets/ggg{}/", entry.number)
            || !seen.insert((normalise(&entry.system), normalise(&entry.body)))
        {
            return None;
        }
    }
    Some(Catalogue { attribution: file.attribution, commit: file.source.commit, entries: file.entries })
}

pub static CATALOGUE: LazyLock<Option<Catalogue>> = LazyLock::new(|| parse(CATALOGUE_JSON));

/// Short dataset identity for the facet backfill marker.
pub fn version() -> String {
    CATALOGUE.as_ref().map_or_else(|| "none".to_owned(), |c| "edggg-".to_owned() + &c.commit[..7.min(c.commit.len())])
}

/// Same class keys as the frontend environment taxonomy.
fn class_key(scan: &Value) -> Option<&'static str> {
    let class = scan["PlanetClass"].as_str()?;
    let compact: String =
        class.chars().filter(|c| !c.is_whitespace() && *c != '_' && *c != '-').flat_map(char::to_lowercase).collect();
    Some(match compact.as_str() {
        "classigasgiant" | "sudarskyclassigasgiant" => "gas1",
        "classiigasgiant" | "sudarskyclassiigasgiant" => "gas2",
        "classiiigasgiant" | "sudarskyclassiiigasgiant" => "gas3",
        "classivgasgiant" | "sudarskyclassivgasgiant" => "gas4",
        "classvgasgiant" | "sudarskyclassvgasgiant" => "gas5",
        "gasgiantwithwaterbasedlife" => "waterLife",
        "gasgiantwithammoniabasedlife" => "ammoniaLife",
        "watergiant" => "waterGiant",
        "watergiantwithlife" => "waterGiantLife",
        "heliumgasgiant" => "helium",
        "heliumrichgasgiant" => "heliumRich",
        _ => return None,
    })
}

/// One catalogue entry matched by name to a body of the user's catalogue.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GasCatalogueMatch {
    pub body_id: i64,
    pub number: u32,
    pub system: String,
    pub body: String,
    pub page: String,
    /// `confirmed` (name, recorded StarPos and class corroborate), `unverified`
    /// (name and class match but no recorded StarPos: shown, not counted) or
    /// `conflict` (same name, contradictory or ambiguous record).
    pub status: String,
    pub notes: Vec<String>,
    pub attribution: String,
}

fn has_table(conn: &Connection, name: &str) -> rusqlite::Result<bool> {
    conn.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1)", [name], |r| r.get(0))
}

/// Matches for one system of the user's catalogue (empty when none).
pub fn matches(conn: &Connection, address: &str) -> rusqlite::Result<Vec<GasCatalogueMatch>> {
    let Some(catalogue) = CATALOGUE.as_ref() else { return Ok(Vec::new()) };
    // Minimal schemas (unit tests, partial migrations) cannot name a system.
    if !has_table(conn, "systems")? {
        return Ok(Vec::new());
    }
    let Some(name): Option<String> =
        conn.query_row("SELECT name FROM systems WHERE address=?1", [address], |r| r.get(0)).optional()?
    else {
        return Ok(Vec::new());
    };
    let system = normalise(&name);
    let entries: Vec<_> = catalogue.entries.iter().filter(|e| normalise(&e.system) == system).collect();
    if entries.is_empty() {
        return Ok(Vec::new());
    }
    let position: Option<[f64; 3]> = if !has_table(conn, "system_coordinates")? {
        None
    } else {
        conn.query_row("SELECT x,y,z FROM system_coordinates WHERE system_address=?1", [address], |r| {
            Ok([r.get(0)?, r.get(1)?, r.get(2)?])
        })
        .optional()?
    };
    let mut stmt =
        conn.prepare_cached("SELECT body_id,name,kind,scan_json FROM bodies WHERE system_address=?1 ORDER BY body_id")?;
    let bodies = stmt
        .query_map([address], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, Option<String>>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut found = Vec::new();
    for entry in entries {
        let full = normalise(&(entry.system.clone() + " " + &entry.body));
        let named: Vec<_> =
            bodies.iter().filter(|(_, n, _, _)| n.as_deref().is_some_and(|n| normalise(n) == full)).collect();
        let Some(&&(id, _, ref kind, ref raw)) = named.first() else { continue };
        let scan: Value = serde_json::from_str(raw).unwrap_or(Value::Null);
        let mut conflicts = Vec::new();
        let mut notes = Vec::new();
        if named.len() > 1 {
            conflicts.push(format!("{} scanned bodies share this name; the identity is ambiguous", named.len()));
        }
        if kind != "Planet" || scan["event"].as_str() != Some("Scan") {
            conflicts.push("the matching body has no recorded planet Scan".to_owned());
        }
        match class_key(&scan) {
            Some(key) if key == entry.planet_class => notes.push("planet class matches".to_owned()),
            Some(key) => conflicts.push(format!("recorded class {key} differs from catalogued {}", entry.planet_class)),
            None => conflicts.push("recorded planet class is not a giant class".to_owned()),
        }
        match position {
            Some(p) => {
                let d = ((p[0] - entry.star_pos[0]).powi(2)
                    + (p[1] - entry.star_pos[1]).powi(2)
                    + (p[2] - entry.star_pos[2]).powi(2))
                .sqrt();
                if d <= POSITION_TOLERANCE_LY {
                    notes.push(format!("recorded StarPos within {d:.2} ly of the catalogue position"));
                } else {
                    conflicts.push(format!("recorded StarPos is {d:.3} ly from the catalogue position"));
                }
            }
            None => notes.push("no recorded StarPos to corroborate the position".to_owned()),
        }
        let compare = |label: &str,
                       recorded: Option<f64>,
                       catalogued: Option<f64>,
                       rounding: f64,
                       conflicts: &mut Vec<String>,
                       notes: &mut Vec<String>| {
            if let (Some(r), Some(c)) = (recorded, catalogued) {
                let diff = (r - c).abs();
                if diff > rounding.max(0.01 * c) {
                    conflicts.push(format!("recorded {label} {r} differs from catalogued {c}"));
                } else if diff > rounding {
                    notes.push(format!("recorded {label} {r} vs catalogued {c} (beyond site rounding, within 1 %)"));
                }
            }
        };
        let number = |key: &str| scan[key].as_f64().filter(|v| v.is_finite() && *v > 0.0);
        for key in ["SurfaceTemperature", "MassEM", "Radius"] {
            if scan.get(key).is_some_and(|v| !v.is_null()) && number(key).is_none() {
                conflicts.push(format!("recorded {key} is present but not a finite positive number"));
            }
        }
        compare("temperature", number("SurfaceTemperature"), entry.temperature_k, 1.0, &mut conflicts, &mut notes);
        compare(
            "mass",
            number("MassEM"),
            entry.mass_em,
            5e-5 * entry.mass_em.unwrap_or(0.0) + 1e-4,
            &mut conflicts,
            &mut notes,
        );
        compare("radius (km)", number("Radius").map(|r| r / 1000.0), entry.radius_km, 1.0, &mut conflicts, &mut notes);
        // A confirmation needs the recorded StarPos; a name-and-class match
        // without it is shown as unverified, never counted.
        let status = if !conflicts.is_empty() {
            "conflict"
        } else if position.is_some() {
            "confirmed"
        } else {
            "unverified"
        };
        let mut all = conflicts;
        all.extend(notes);
        found.push(GasCatalogueMatch {
            body_id: id,
            number: entry.number,
            system: entry.system.clone(),
            body: entry.body.clone(),
            page: entry.page.clone(),
            status: status.to_owned(),
            notes: all,
            attribution: catalogue.attribution.clone(),
        });
    }
    Ok(found)
}

/// Facets for identity-corroborated catalogue matches.
pub(super) fn facets(conn: &Connection, address: &str) -> rusqlite::Result<Vec<(i64, &'static str)>> {
    Ok(matches(conn, address)?
        .into_iter()
        .filter(|m| m.status == "confirmed")
        .map(|m| (m.body_id, CATALOGUED_FACET))
        .collect())
}

/// Addresses of local systems whose name matches a catalogue system (backfill).
pub(super) fn candidate_systems(conn: &Connection) -> rusqlite::Result<Vec<String>> {
    let Some(catalogue) = CATALOGUE.as_ref() else { return Ok(Vec::new()) };
    if !has_table(conn, "systems")? {
        return Ok(Vec::new());
    }
    // Normalise in Rust exactly like `matches` (SQL lower/trim differ).
    let names: std::collections::BTreeSet<String> = catalogue.entries.iter().map(|e| normalise(&e.system)).collect();
    let mut stmt = conn.prepare("SELECT address,name FROM systems ORDER BY address")?;
    let mut out = Vec::new();
    for row in stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))? {
        let (address, name) = row?;
        if names.contains(&normalise(&name)) {
            out.push(address);
        }
    }
    Ok(out)
}

pub(super) fn evidence(item: &GasCatalogueMatch) -> DiscoveryEvidence {
    DiscoveryEvidence::default().note(format!(
        "Confirmed Green Gas Giant #{} in the EDGGG catalogue ({}), matched by name to this scanned body; {}. {}",
        item.number,
        item.page,
        item.notes.join("; "),
        item.attribution
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bundled_catalogue_is_valid_and_deterministic() {
        let catalogue = CATALOGUE.as_ref().expect("bundled catalogue validates");
        assert_eq!(catalogue.entries.len(), 72);
        assert!(catalogue.attribution.contains("https://ed-ggg.github.io/edggg/"));
        assert_eq!(version(), "edggg-ac1c449");
        assert!(catalogue.entries.iter().any(|e| e.planet_class == "gas2"), "randomized-regime class II GGGs are kept");
    }

    #[test]
    fn invalid_catalogues_fail_closed() {
        assert!(parse("{}").is_none());
        let good: Value = serde_json::from_str(CATALOGUE_JSON).unwrap();
        for corrupt in [
            ("planetClass", Value::from("rockyBody")),
            ("starPos", serde_json::json!([0.0, f64::NAN.to_string(), 0.0])),
            ("page", Value::from("https://example.com/x")),
            ("radiusKm", Value::from(-1.0)),
        ] {
            let mut copy = good.clone();
            copy["entries"][0][corrupt.0] = corrupt.1;
            assert!(parse(&copy.to_string()).is_none(), "{}", corrupt.0);
        }
        let mut duplicate = good.clone();
        let first = duplicate["entries"][0].clone();
        duplicate["entries"].as_array_mut().unwrap().push(first);
        assert!(parse(&duplicate.to_string()).is_none(), "duplicate identity");
        assert_eq!(normalise("  Shaulai   DL-P d5-274  7 "), "shaulai dl-p d5-274 7");
    }
}
