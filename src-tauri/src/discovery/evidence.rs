//! Supporting evidence for the displayed system. The committed facet query
//! decides which entries are eligible, including configured thresholds.
use super::{band_kind, number, BandKind, Body};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Provenance {
    Recorded,
    Derived,
    Modeled,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Measurement {
    pub label: &'static str,
    pub value: f64,
    pub unit: &'static str,
    pub provenance: Provenance,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Participant {
    pub body_id: i64,
    pub role: &'static str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EclipseOverlap {
    pub source_id: i64,
    pub occluder_id: i64,
    pub source_radius_rad: f64,
    pub occluder_radius_rad: f64,
    pub separation_rad: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EclipseSample {
    pub utc_ms: i64,
    pub observer_id: i64,
    pub star_ids: Vec<i64>,
    pub overlaps: Vec<EclipseOverlap>,
    pub step_seconds: f64,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveryEvidence {
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub measurements: Vec<Measurement>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub participants: Vec<Participant>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pair: Option<[i64; 2]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub eclipse: Option<EclipseSample>,
}

impl DiscoveryEvidence {
    pub fn measure(mut self, label: &'static str, value: f64, unit: &'static str, provenance: Provenance) -> Self {
        if value.is_finite() {
            self.measurements.push(Measurement { label, value, unit, provenance });
        }
        self
    }

    pub fn relates(mut self, body_id: i64, role: &'static str) -> Self {
        self.participants.push(Participant { body_id, role });
        self
    }

    pub fn note(mut self, note: String) -> Self {
        self.note = Some(note);
        self
    }
}

#[derive(Default)]
pub(crate) struct Evidence {
    pub(super) wanted: BTreeMap<i64, BTreeSet<String>>,
    entries: BTreeMap<i64, BTreeMap<String, Vec<DiscoveryEvidence>>>,
}

impl Evidence {
    pub(super) fn wants(&self, id: i64, facet: &str) -> bool {
        self.wanted.get(&id).is_some_and(|facets| facets.contains(facet))
    }

    pub(super) fn add(&mut self, id: i64, facet: &str, value: DiscoveryEvidence) {
        self.entries.entry(id).or_default().entry(facet.to_owned()).or_default().push(value);
    }

    pub(super) fn has(&self, id: i64, facet: &str) -> bool {
        self.entries.get(&id).is_some_and(|facets| facets.contains_key(facet))
    }

    pub(super) fn add_pair(&mut self, a: i64, b: i64, facet: &str, mut build: impl FnMut() -> DiscoveryEvidence) {
        let members = [a.min(b), a.max(b)];
        // A dense co-orbital group could admit a quadratic number of pairs.
        // Retain representative pairs until every matching member has one.
        if members.iter().all(|id| self.has(*id, facet)) {
            return;
        }
        for id in members {
            if self.wants(id, facet) {
                let mut item = build();
                item.pair = Some(members);
                self.add(id, facet, item);
            }
        }
    }

    pub(crate) fn take(&mut self, id: i64, facet: &str) -> Vec<DiscoveryEvidence> {
        self.entries.get_mut(&id).and_then(|facets| facets.remove(facet)).unwrap_or_default()
    }
}

/// Direct case predicates still run solely in the indexed SQL. Display the
/// fields that supported those matches and reuse the indexed ring ratios.
pub(super) fn direct(body: &Body, facet: &str, ring_ratio: Option<f64>) -> Option<DiscoveryEvidence> {
    use Provenance::{Derived, Recorded};
    let scan = &body.scan;
    let measure = |key, label, unit, scale| {
        Some(DiscoveryEvidence::default().measure(label, number(scan, key)? * scale, unit, Recorded))
    };
    match facet {
        "discovery:wide_ring" | "discovery:taylor_ring" => {
            let ratio = ring_ratio?;
            let radius = number(scan, "Radius")?;
            let (relative, unit) = if facet == "discovery:taylor_ring" { (ratio * 100.0, "%") } else { (ratio, "×") };
            Some(
                DiscoveryEvidence::default()
                    .measure("Ring width", ratio * radius / 1000.0, "km", Derived)
                    .measure("Host radius", radius / 1000.0, "km", Recorded)
                    .measure("Width / host radius", relative, unit, Derived),
            )
        }
        "discovery:cold" => measure("SurfaceTemperature", "Surface temperature", "K", 1.0),
        "discovery:eccentric" | "discovery:eccentric_landable" => measure("Eccentricity", "Eccentricity", "", 1.0),
        "discovery:tiny" | "discovery:large_landable" => measure("Radius", "Radius", "km", 0.001),
        "discovery:high_g_landable" => measure("SurfaceGravity", "Surface gravity", "g", 1.0 / 9.80665),
        "discovery:fast_orbit" => measure("OrbitalPeriod", "Orbital period", "h", 1.0 / 3600.0),
        "discovery:rapid_rotation" => Some(
            DiscoveryEvidence::default()
                .measure("Absolute rotation period", number(scan, "RotationPeriod")?.abs() / 3600.0, "h", Derived)
                .note("The journal explicitly records this body as non-locked.".to_owned()),
        ),
        "discovery:extreme_tilt" => Some(DiscoveryEvidence::default().measure(
            "Absolute axial tilt",
            number(scan, "AxialTilt")?.abs().to_degrees(),
            "°",
            Derived,
        )),
        "discovery:retrograde" => measure("OrbitalInclination", "Signed orbital inclination", "°", 1.0),
        "discovery:ringed_landable" | "discovery:ringed_star" | "discovery:ringed_earth" | "discovery:ringed_water" => {
            let names = scan["Rings"]
                .as_array()?
                .iter()
                .filter(|entry| band_kind(entry) == Some(BandKind::Ring))
                .filter_map(|entry| entry["Name"].as_str())
                .collect::<Vec<_>>();
            if names.is_empty() {
                return None;
            }
            Some(
                DiscoveryEvidence::default()
                    .measure("Named rings", names.len() as f64, "", Derived)
                    .note(format!("Recorded rings: {}", names.join(", "))),
            )
        }
        _ => None,
    }
}
