//! Issue #168: conservative, system-relative discovery screening.
//! Journal metres and seconds only. No visual orbit, inferred ring plane,
//! synthetic data or instantaneous encounter is used by the index.
mod evidence;
pub(crate) mod ggg_catalogue;
pub(crate) mod green_gas_giant;
pub use evidence::DiscoveryEvidence;
use evidence::{
    EclipseOverlap, EclipseSample, Evidence,
    Provenance::{Derived, Modeled, Recorded},
};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

const VERSION: &str = "4";
const MEASUREMENT_VERSION: &str = "1";
const CREATE_MEASUREMENT_INDEX: &str = "CREATE INDEX IF NOT EXISTS discovery_measurement_range
    ON discovery_measurements(facet,value1,system_address,body_id,value2,value3,value4)";
pub(crate) const FSD_SYSTEM_FACET: &str = "discovery:rel_full_fsd_materials";
const ECLIPSE_FACET: &str = "discovery:rel_multistar_eclipse";
const TROJAN_FACET: &str = "discovery:rel_trojan";
const MAX_ANCESTRY: usize = 128;
const MAX_COORBITAL_GROUP: usize = 256;
const TRIGGERS: [&str; 3] = ["discovery_dirty_insert", "discovery_dirty_update", "discovery_dirty_delete"];

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub(crate) enum Kind {
    Star,
    Planet,
    Barycentre,
    Unknown,
}
impl Kind {
    fn from_row(s: &str) -> Self {
        match s {
            "Star" => Self::Star,
            "Planet" => Self::Planet,
            "Barycentre" => Self::Barycentre,
            _ => Self::Unknown,
        }
    }
    fn physical(self) -> bool {
        matches!(self, Self::Star | Self::Planet)
    }
}

#[derive(Debug)]
pub(crate) struct Body {
    id: i64,
    pub(crate) kind: Kind,
    pub(crate) scan: Value,
}
impl Body {
    fn recorded(&self) -> bool {
        self.kind.physical() && self.scan["event"].as_str() == Some("Scan")
    }
    fn radius(&self) -> Option<f64> {
        positive(&self.scan, "Radius")
    }
    fn landable(&self) -> bool {
        self.kind == Kind::Planet && self.scan["Landable"].as_bool() == Some(true)
    }
}

fn number(scan: &Value, key: &str) -> Option<f64> {
    scan.get(key)?.as_f64().filter(|v| v.is_finite())
}
fn positive(scan: &Value, key: &str) -> Option<f64> {
    number(scan, key).filter(|v| (1e-100..=1e100).contains(v))
}
fn angle(scan: &Value, key: &str, bound: f64) -> Option<f64> {
    number(scan, key).filter(|v| v.abs() <= bound)
}
fn angle_gap(a: f64, b: f64) -> f64 {
    let d = (a - b).rem_euclid(360.0);
    d.min(360.0 - d)
}
fn relative_difference(a: f64, b: f64) -> f64 {
    (a - b).abs() / a.max(b)
}

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
struct Parent {
    id: i64,
    kind: Kind,
}

/// The first Parents entry is the actual orbit focus. Never skip a Null
/// barycentre to apply its outer parent's radius to a component orbit.
fn parents(body: &Body) -> Option<Vec<Parent>> {
    let Some(raw) = body.scan.get("Parents") else { return Some(Vec::new()) };
    let entries = raw.as_array()?;
    if entries.len() > MAX_ANCESTRY {
        return None;
    }
    let mut seen = BTreeSet::from([body.id]);
    let mut result = Vec::with_capacity(entries.len());
    for entry in entries {
        let object = entry.as_object()?;
        if object.len() != 1 {
            return None;
        }
        let (key, value) = object.iter().next()?;
        let kind = match key.as_str() {
            "Star" => Kind::Star,
            "Planet" => Kind::Planet,
            "Null" => Kind::Barycentre,
            _ => return None,
        };
        let id = value.as_i64()?;
        if !(0..=9_007_199_254_740_991).contains(&id) || !seen.insert(id) {
            return None;
        }
        result.push(Parent { id, kind });
    }
    Some(result)
}

/// Stricter than presentation topology: competing recorded ancestry paths
/// or kinds withhold discovery evidence. Inferred nodes count as possible
/// components but never provide physical measurements.
#[derive(Default)]
struct Topology {
    paths: BTreeMap<i64, Vec<Parent>>,
    links: BTreeMap<i64, BTreeSet<Parent>>,
    kinds: BTreeMap<i64, BTreeSet<Kind>>,
    children: BTreeMap<i64, BTreeSet<i64>>,
    malformed: BTreeSet<i64>,
}
impl Topology {
    fn new(bodies: &[Body]) -> Self {
        let mut tree = Self::default();
        for body in bodies {
            if body.kind != Kind::Unknown {
                tree.kinds.entry(body.id).or_default().insert(body.kind);
            }
            let Some(path) = parents(body) else {
                tree.malformed.insert(body.id);
                continue;
            };
            let mut child = body.id;
            for &parent in &path {
                tree.links.entry(child).or_default().insert(parent);
                tree.kinds.entry(parent.id).or_default().insert(parent.kind);
                tree.children.entry(parent.id).or_default().insert(child);
                child = parent.id;
            }
            tree.paths.insert(body.id, path);
        }
        tree
    }

    fn unambiguous(&self, id: i64) -> bool {
        !self.malformed.contains(&id) && self.kinds.get(&id).is_none_or(|kinds| kinds.len() == 1)
    }

    fn direct(&self, id: i64) -> Option<Parent> {
        let parent = *self.paths.get(&id)?.first()?;
        let mut current = id;
        let mut seen = BTreeSet::new();
        for _ in 0..=MAX_ANCESTRY {
            if !seen.insert(current) || !self.unambiguous(current) {
                return None;
            }
            match self.links.get(&current) {
                None => return Some(parent),
                Some(links) if links.len() == 1 => current = links.first()?.id,
                _ => return None,
            }
        }
        None
    }
}

#[derive(Clone, Copy)]
struct RadialOrbit {
    axis: f64,
    e: f64,
}
impl RadialOrbit {
    fn read(scan: &Value) -> Option<Self> {
        let axis = positive(scan, "SemiMajorAxis")?;
        let e = number(scan, "Eccentricity").filter(|e| (0.0..1.0).contains(e))?;
        Some(Self { axis, e })
    }
    fn peri(self) -> f64 {
        self.axis * (1.0 - self.e)
    }
    fn apo(self) -> f64 {
        self.axis * (1.0 + self.e)
    }
}

#[derive(Clone, Copy)]
struct Orbit {
    radial: RadialOrbit,
    period: f64,
    inclination: f64,
    node: f64,
    argument: f64,
}
impl Orbit {
    fn read(scan: &Value) -> Option<Self> {
        Some(Self {
            radial: RadialOrbit::read(scan)?,
            period: positive(scan, "OrbitalPeriod")?,
            inclination: angle(scan, "OrbitalInclination", 180.0)?,
            node: angle(scan, "AscendingNode", 360.0)?,
            argument: angle(scan, "Periapsis", 360.0)?,
        })
    }
    fn compatible_plane(self, other: Self, tolerance: f64) -> bool {
        angle_gap(self.inclination, other.inclination) <= tolerance && angle_gap(self.node, other.node) <= tolerance
    }
}

/// Preserve the MeanAnomaly observation epoch; an explicit null must not
/// borrow the newer merged Scan timestamp. Validate UTC using the importer.
struct Phase {
    day: i64,
    seconds: f64,
    mean: f64,
}
fn phase(scan: &Value) -> Option<Phase> {
    let mean = angle(scan, "MeanAnomaly", 360.0)?;
    let stamp = scan.get("MeanAnomalyTimestamp").unwrap_or_else(|| &scan["timestamp"]).as_str()?;
    let utc = crate::catalog::normalized_journal_utc(stamp)?;
    let year: i64 = utc[0..4].parse().ok()?;
    let month: usize = utc[5..7].parse().ok()?;
    let day: i64 = utc[8..10].parse().ok()?;
    let previous = year - 1;
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let before_month = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334][month - 1];
    let ordinal = previous * 365 + previous / 4 - previous / 100
        + previous / 400
        + before_month
        + day
        + i64::from(leap && month > 2);
    let hours: f64 = utc[11..13].parse().ok()?;
    let minutes: f64 = utc[14..16].parse().ok()?;
    let seconds: f64 = utc[17..29].parse().ok()?;
    Some(Phase { day: ordinal, seconds: hours * 3600.0 + minutes * 60.0 + seconds, mean })
}

/// Compare at the later recorded epoch, limited to ten orbital cycles.
/// This is a geometric screen, not proof of dynamical stability.
fn comparable_means(a: &Body, oa: Orbit, b: &Body, ob: Orbit) -> Option<(f64, f64)> {
    let a = phase(&a.scan)?;
    let b = phase(&b.scan)?;
    let delta = (b.day - a.day) as f64 * 86400.0 + b.seconds - a.seconds;
    if delta.abs() > 10.0 * oa.period.min(ob.period) {
        return None;
    }
    let ma = a.mean + (delta.max(0.0) / oa.period) * 360.0;
    let mb = b.mean + ((-delta).max(0.0) / ob.period) * 360.0;
    Some((ma, mb))
}

#[derive(Clone, Copy, Eq, PartialEq)]
enum BandKind {
    Ring,
    Belt,
}
#[derive(Clone, Copy)]
struct Band {
    inner: f64,
    outer: f64,
    kind: BandKind,
    index: usize,
}
fn band_kind(band: &Value) -> Option<BandKind> {
    let last = band["Name"].as_str()?.split_whitespace().last()?;
    if last.eq_ignore_ascii_case("Ring") {
        Some(BandKind::Ring)
    } else if last.eq_ignore_ascii_case("Belt") {
        Some(BandKind::Belt)
    } else {
        None
    }
}

fn bands(host: &Body, host_radius: f64) -> Vec<Band> {
    let Some(raw) = host.scan["Rings"].as_array() else { return Vec::new() };
    raw.iter()
        .enumerate()
        .filter_map(|(index, band)| {
            let kind = band_kind(band)?;
            let inner = positive(band, "InnerRad")?;
            let outer = positive(band, "OuterRad")?;
            (inner >= host_radius && outer > inner).then_some(Band { inner, outer, kind, index })
        })
        .collect()
}
/// Minimum separation between radial intervals, not a three-dimensional
/// encounter. The journal does not give the actual ring or belt plane.
fn radial_gap(orbit: RadialOrbit, band: Band) -> f64 {
    (band.inner - orbit.apo()).max(orbit.peri() - band.outer).max(0.0)
}

type Matches = BTreeSet<(i64, &'static str)>;
fn add(matches: &mut Matches, body: &Body, facet: &'static str) {
    matches.insert((body.id, facet));
}

struct Analysis {
    matches: Matches,
    measurements: BTreeMap<(i64, &'static str), Vec<f64>>,
    include_fixed: bool,
    evidence: Option<Evidence>,
}

impl Analysis {
    fn wants(&self, id: i64, facet: &str) -> bool {
        self.evidence.as_ref().is_some_and(|evidence| evidence.wants(id, facet))
    }

    fn detail(&mut self, body: &Body, facet: &str, build: impl FnOnce() -> DiscoveryEvidence) {
        if let Some(evidence) = &mut self.evidence {
            if evidence.wants(body.id, facet) {
                evidence.add(body.id, facet, build());
            }
        }
    }

    fn measure(&mut self, body: &Body, facet: &'static str, values: &[f64]) {
        // The detail read already has its committed, configured membership.
        if self.evidence.is_some() || !values.iter().all(|value| value.is_finite()) {
            return;
        }
        self.measurements.insert((body.id, facet), values.to_vec());
        if self.include_fixed && crate::discovery_criteria::default_accepts(facet, values) {
            add(&mut self.matches, body, facet);
        }
    }
}

fn parent_discoveries(body: &Body, host: &Body, tree: &Topology, analysis: &mut Analysis) {
    if analysis.include_fixed && body.kind == Kind::Planet && host.kind == Kind::Planet {
        if host.landable() {
            let facet = "discovery:rel_landable_parent";
            add(&mut analysis.matches, body, facet);
            analysis.detail(body, facet, || DiscoveryEvidence::default().relates(host.id, "Landable parent"));
        }
        if let Some(outer) = tree.direct(host.id).filter(|p| p.kind == Kind::Planet) {
            let facet = "discovery:rel_nested_moon";
            add(&mut analysis.matches, body, facet);
            analysis.detail(body, facet, || {
                DiscoveryEvidence::default()
                    .relates(host.id, "Direct moon parent")
                    .relates(outer.id, "Outer planetary parent")
            });
        }
    }
    let Some((radius, host_radius, orbit)) = parent_geometry(body, host) else { return };
    let parent_ratio = orbit.peri() / host_radius;
    analysis.measure(body, "discovery:rel_close_parent", &[parent_ratio]);
    let approach = || {
        DiscoveryEvidence::default()
            .relates(host.id, "Orbital parent")
            .measure("Periapsis", orbit.peri() / 1000.0, "km", Derived)
            .measure("Parent radius", host_radius / 1000.0, "km", Recorded)
            .measure("Periapsis / parent radius", parent_ratio, "×", Derived)
            .measure("Orbital eccentricity", orbit.e, "", Recorded)
    };
    analysis.detail(body, "discovery:rel_close_parent", approach);
    let bands = bands(host, host_radius);
    for (kind, facet) in [(BandKind::Ring, "discovery:rel_close_ring"), (BandKind::Belt, "discovery:rel_close_belt")] {
        if let Some((band, clearance)) = nearest_band(orbit, radius, &bands, kind) {
            let ratio = clearance / radius;
            analysis.measure(body, facet, &[ratio]);
            analysis.detail(body, facet, || {
                band_evidence(host, band)
                    .measure("Radial clearance", clearance / 1000.0, "km", Derived)
                    .measure("Clearance / body radius", ratio, "×", Derived)
                    .measure("Periapsis", orbit.peri() / 1000.0, "km", Derived)
                    .measure("Apoapsis", orbit.apo() / 1000.0, "km", Derived)
            });
        }
    }
    if analysis.include_fixed && body.kind == Kind::Planet && host.kind == Kind::Planet {
        if let Some(ring) = bands
            .iter()
            .filter(|band| band.kind == BandKind::Ring && orbit.apo() + radius <= band.outer)
            .min_by(|a, b| a.outer.total_cmp(&b.outer))
        {
            let facet = "discovery:rel_shepherd";
            add(&mut analysis.matches, body, facet);
            analysis.detail(body, facet, || {
                band_evidence(host, *ring)
                    .measure("Apoapsis plus moon radius", (orbit.apo() + radius) / 1000.0, "km", Derived)
                    .measure(
                        "Margin to outer boundary",
                        (ring.outer - orbit.apo() - radius).max(0.0) / 1000.0,
                        "km",
                        Derived,
                    )
            });
        }
    }
    if body.landable() && bands.iter().any(|band| band.kind == BandKind::Ring) {
        if let Some(i) = angle(&body.scan, "OrbitalInclination", 180.0) {
            let plane_angle = i.abs().min(180.0 - i.abs());
            let facet = "discovery:rel_inclined_landable";
            analysis.measure(body, facet, &[parent_ratio, plane_angle]);
            analysis.detail(body, facet, || {
                approach().measure("Angle to journal reference plane", plane_angle, "°", Derived)
            });
        }
    }
}

/// Valid resolved orbit with no contradictory overlap of recorded bodies.
fn parent_geometry(body: &Body, host: &Body) -> Option<(f64, f64, RadialOrbit)> {
    let radius = body.radius()?;
    let host_radius = host.radius()?;
    let orbit = RadialOrbit::read(&body.scan)?;
    (orbit.peri() >= radius + host_radius).then_some((radius, host_radius, orbit))
}

fn nearest_band(orbit: RadialOrbit, radius: f64, bands: &[Band], kind: BandKind) -> Option<(Band, f64)> {
    bands
        .iter()
        .filter(|band| band.kind == kind)
        .map(|band| (*band, (radial_gap(orbit, *band) - radius).max(0.0)))
        .min_by(|(_, a), (_, b)| a.total_cmp(b))
}

fn band_evidence(host: &Body, band: Band) -> DiscoveryEvidence {
    let mut item = DiscoveryEvidence::default()
        .relates(host.id, "Band host")
        .measure("Inner band radius", band.inner / 1000.0, "km", Recorded)
        .measure("Outer band radius", band.outer / 1000.0, "km", Recorded);
    if let Some(name) = host.scan["Rings"][band.index]["Name"].as_str() {
        item = item.note(format!("Recorded band: {name}"));
    }
    item
}

/// Accept a conservative subset of two-body geometry from ADR-0020.
/// Both masses, if present, must agree with the barycentric axes. Circular
/// orbits need comparable phase; eccentric ones need opposed apsides and
/// cannot contradict comparable phase. Candidate, never a contact forecast.
fn binary_peri(a: &Body, b: &Body) -> Option<f64> {
    if a.kind != b.kind {
        return None;
    }
    let oa = Orbit::read(&a.scan)?;
    let ob = Orbit::read(&b.scan)?;
    if !oa.compatible_plane(ob, 1.0)
        || (oa.radial.e - ob.radial.e).abs() > 0.002
        || relative_difference(oa.period, ob.period) > 0.005
    {
        return None;
    }
    let circular = oa.radial.e.max(ob.radial.e) <= 0.01;
    let means = comparable_means(a, oa, b, ob);
    if circular {
        let (ma, mb) = means?;
        if (angle_gap(ma - oa.argument, mb - ob.argument) - 180.0).abs() > 2.0 {
            return None;
        }
    } else {
        if (angle_gap(oa.argument, ob.argument) - 180.0).abs() > 1.0 {
            return None;
        }
        if a.scan.get("MeanAnomaly").is_some() && b.scan.get("MeanAnomaly").is_some() {
            let (ma, mb) = means?;
            if angle_gap(ma, mb) > 2.0 {
                return None;
            }
        }
    }
    let mass_key = if a.kind == Kind::Star { "StellarMass" } else { "MassEM" };
    if let (Some(ma), Some(mb)) = (positive(&a.scan, mass_key), positive(&b.scan, mass_key)) {
        if relative_difference(oa.radial.axis * ma, ob.radial.axis * mb) > 0.15 {
            return None;
        }
    }
    let axis = oa.radial.axis + ob.radial.axis;
    let e = (oa.radial.e + ob.radial.e) * 0.5;
    Some(axis * (1.0 - e))
}

fn add_binary(a: &Body, b: &Body, peri: f64, analysis: &mut Analysis) {
    let (Some(ra), Some(rb)) = (a.radius(), b.radius()) else { return };
    let combined = ra + rb;
    let ratio = ra.min(rb) / ra.max(rb);
    for body in [a, b] {
        analysis.measure(body, "discovery:rel_close_binary", &[peri / combined]);
        analysis.measure(body, "discovery:rel_equal_binary", &[ratio]);
        if analysis.include_fixed && peri <= combined {
            add(&mut analysis.matches, body, "discovery:rel_contact_binary");
        }
    }
    if let Some(evidence) = &mut analysis.evidence {
        for facet in ["discovery:rel_close_binary", "discovery:rel_equal_binary", "discovery:rel_contact_binary"] {
            evidence.add_pair(a.id, b.id, facet, || {
                DiscoveryEvidence::default()
                    .measure("Minimum centre separation", peri / 1000.0, "km", Modeled)
                    .measure("Combined radii", combined / 1000.0, "km", Derived)
                    .measure("Separation / combined radii", peri / combined, "×", Modeled)
                    .measure("Smaller / larger radius", ratio * 100.0, "%", Derived)
            });
        }
    }
}

fn trojan_gap(a: &Body, oa: Orbit, b: &Body, ob: Orbit) -> Option<f64> {
    if relative_difference(oa.radial.axis, ob.radial.axis) > 0.01
        || relative_difference(oa.period, ob.period) > 0.01
        || !oa.compatible_plane(ob, 2.0)
    {
        return None;
    }
    let (ma, mb) = comparable_means(a, oa, b, ob)?;
    let gap = angle_gap(ma - oa.argument, mb - ob.argument);
    (50.0..=70.0).contains(&gap).then_some(gap)
}

fn uncommon_star(scan: &Value) -> bool {
    let Some(class) = scan["StarType"].as_str() else { return false };
    matches!(
        class.trim().to_ascii_uppercase().as_str(),
        "O" | "AEBE"
            | "N"
            | "H"
            | "SUPERMASSIVEBLACKHOLE"
            | "W"
            | "WN"
            | "WNC"
            | "WC"
            | "WO"
            | "CS"
            | "C"
            | "CN"
            | "CJ"
            | "CH"
            | "CHD"
            | "MS"
            | "S"
            | "D"
            | "DA"
            | "DAB"
            | "DAO"
            | "DAZ"
            | "DAV"
            | "DB"
            | "DBZ"
            | "DBV"
            | "DO"
            | "DOV"
            | "DQ"
            | "DC"
            | "DCV"
            | "DX"
    )
}

/// Explicit planetary Guardian site category. Do not inspect artifact names,
/// cargo, localized free text or unrelated Codex entries. Surface signals
/// identify a site category, not the precise ruins/structure subtype.
fn guardian_signal_count(signals: &Value) -> u64 {
    signals.as_array().map_or(0, |rows| {
        rows.iter()
            .filter(|row| {
                row["Type"].as_str().is_some_and(|kind| {
                    kind.eq_ignore_ascii_case("$SAA_SignalType_Guardian;") || kind.eq_ignore_ascii_case("Guardian")
                })
            })
            .filter_map(|row| row["Count"].as_u64())
            .max()
            .unwrap_or(0)
    })
}

/// Repeated observations of one category are not distinct sites.
pub(crate) fn guardian_count(scan: &Value) -> u64 {
    let mut count = guardian_signal_count(&scan["Signals"]).max(guardian_signal_count(&scan["FSSSignals"]));
    if let Some(observations) = scan["SAAObservations"].as_array() {
        for entry in observations {
            if entry["BodyName"]
                .as_str()
                .is_some_and(|name| !name.is_empty() && scan["BodyName"].as_str() == Some(name))
            {
                count = count.max(guardian_signal_count(&entry["Signals"]));
            }
        }
    }
    count
}

// Union of basic/standard/premium raw synthesis ingredients including
// carbon from older recipe versions. Exact names only; the stored scan is
// not a commander's inventory or a guarantee of material collection.
const FSD_MATERIALS: [&str; 8] =
    ["carbon", "vanadium", "germanium", "cadmium", "niobium", "arsenic", "yttrium", "polonium"];

pub(crate) fn fsd_mask(scan: &Value) -> u8 {
    let bit = |name: &str, value: &Value| -> u8 {
        if !value.as_f64().is_some_and(|p| p.is_finite() && p > 0.0 && p <= 100.0) {
            return 0;
        }
        FSD_MATERIALS.iter().position(|m| name.eq_ignore_ascii_case(m)).map_or(0, |i| 1_u8 << i)
    };
    match &scan["Materials"] {
        Value::Array(rows) => {
            rows.iter().fold(0, |mask, row| mask | row["Name"].as_str().map_or(0, |name| bit(name, &row["Percent"])))
        }
        // Older journal format uses an object keyed by material name.
        Value::Object(rows) => rows.iter().fold(0, |mask, (name, value)| mask | bit(name, value)),
        _ => 0,
    }
}

fn gas_giant(scan: &Value) -> bool {
    let Some(class) = scan["PlanetClass"].as_str() else { return false };
    let compact: String =
        class.chars().filter(|c| !c.is_whitespace() && *c != '_' && *c != '-').flat_map(char::to_lowercase).collect();
    matches!(
        compact.as_str(),
        "classigasgiant"
            | "classiigasgiant"
            | "classiiigasgiant"
            | "classivgasgiant"
            | "classvgasgiant"
            | "sudarskyclassigasgiant"
            | "sudarskyclassiigasgiant"
            | "sudarskyclassiiigasgiant"
            | "sudarskyclassivgasgiant"
            | "sudarskyclassvgasgiant"
            | "gasgiantwithwaterbasedlife"
            | "gasgiantwithammoniabasedlife"
            | "heliumgasgiant"
            | "heliumrichgasgiant"
    )
}

fn luminous_star(body: &Body) -> bool {
    body.kind == Kind::Star
        && body.radius().is_some()
        && positive(&body.scan, "SurfaceTemperature").is_some()
        && body.scan["StarType"].as_str().is_some_and(|kind| {
            !kind.is_empty() && !kind.eq_ignore_ascii_case("H") && !kind.eq_ignore_ascii_case("SupermassiveBlackHole")
        })
}

fn thermal_discoveries(body: &Body, host: &Body, single_star: bool, analysis: &mut Analysis) {
    if body.kind != Kind::Planet || !luminous_star(host) {
        return;
    }
    let Some((radius, host_radius, orbit)) = parent_geometry(body, host) else { return };
    if orbit.peri() <= radius + host_radius {
        return;
    }
    if gas_giant(&body.scan) {
        if let (Some(mass), Some(temperature), Some(period)) = (
            positive(&body.scan, "MassEM"),
            positive(&body.scan, "SurfaceTemperature"),
            positive(&body.scan, "OrbitalPeriod"),
        ) {
            let facet = "discovery:rel_hot_jupiter";
            analysis.measure(body, facet, &[mass, temperature, orbit.axis, period]);
            analysis.detail(body, facet, || {
                DiscoveryEvidence::default()
                    .relates(host.id, "Luminous parent")
                    .measure("Mass", mass, "Earth masses", Recorded)
                    .measure("Surface temperature", temperature, "K", Recorded)
                    .measure("Semimajor axis", orbit.axis / 149_597_870_700.0, "AU", Recorded)
                    .measure("Orbital period", period / 86400.0, "days", Recorded)
            });
        }
    }
    if single_star {
        let facet = "discovery:rel_temperature_variation";
        analysis.measure(body, facet, &[orbit.e]);
        analysis.detail(body, facet, || {
            DiscoveryEvidence::default()
                .relates(host.id, "Sole known luminous star")
                .measure("Orbital eccentricity", orbit.e, "", Recorded)
                .measure("Periapsis", orbit.peri() / 1000.0, "km", Derived)
                .measure("Apoapsis", orbit.apo() / 1000.0, "km", Derived)
                .measure("Periapsis / apoapsis irradiation", irradiation_ratio(orbit.e), "×", Modeled)
                .measure("Idealized equilibrium temperature ratio", irradiation_ratio(orbit.e).sqrt(), "×", Modeled)
        });
    }
}

fn irradiation_ratio(e: f64) -> f64 {
    ((1.0 + e) / (1.0 - e)).powi(2)
}

type Vec3 = [f64; 3];
fn minus(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
fn norm(v: Vec3) -> f64 {
    v[0].hypot(v[1]).hypot(v[2])
}

/// Bounded positive-only eclipse screen. Mirror the journal sign convention
/// in kepler.ts: negative ascending node and argument of periapsis.
/// A complete path to a common root is required, with measured phase on
/// every orbit leg. No illustrative positions or missing phase substitutes.
struct Worldline {
    root: i64,
    legs: Vec<(Orbit, Phase)>,
}
fn worldline(body: &Body, tree: &Topology, all: &BTreeMap<i64, &Body>) -> Option<Worldline> {
    let mut current = body.id;
    let mut legs = Vec::new();
    let mut seen = BTreeSet::new();
    for _ in 0..=MAX_ANCESTRY {
        if !seen.insert(current) || !tree.unambiguous(current) {
            return None;
        }
        if !tree.links.contains_key(&current) {
            let known_root = tree.kinds.get(&current)?.first()?;
            if *known_root == Kind::Barycentre
                || (*known_root == Kind::Star && all.get(&current).is_some_and(|b| b.recorded()))
            {
                return Some(Worldline { root: current, legs });
            }
            return None;
        }
        let parent = tree.direct(current)?;
        let node = all.get(&current)?;
        if !node.recorded() && node.kind != Kind::Barycentre {
            return None;
        }
        legs.push((Orbit::read(&node.scan)?, phase(&node.scan)?));
        current = parent.id;
    }
    None
}

fn elapsed_seconds(base: &Phase, observed: &Phase) -> f64 {
    (base.day - observed.day) as f64 * 86400.0 + base.seconds - observed.seconds
}
fn offset_at(orbit: Orbit, phase: &Phase, base: &Phase, delta: f64) -> Option<Vec3> {
    let dt = elapsed_seconds(base, phase) + delta;
    if dt.abs() > 10.0 * orbit.period || orbit.radial.e > 0.99 {
        return None;
    }
    let mean = (phase.mean.to_radians() + std::f64::consts::TAU * (dt % orbit.period) / orbit.period)
        .rem_euclid(std::f64::consts::TAU);
    // Exact circular shortcut; otherwise safeguarded Newton with bounded
    // monotone bisection fallback (e <= 0.99 in this screen).
    let eccentric = if orbit.radial.e == 0.0 {
        mean
    } else {
        let mut lo = 0.0;
        let mut hi = std::f64::consts::TAU;
        let mut x = if orbit.radial.e < 0.8 { mean } else { std::f64::consts::PI };
        for _ in 0..48 {
            let error = x - orbit.radial.e * x.sin() - mean;
            if error.abs() <= 1e-13 {
                break;
            }
            if error > 0.0 {
                hi = x;
            } else {
                lo = x;
            }
            let next = x - error / (1.0 - orbit.radial.e * x.cos());
            x = if next > lo && next < hi { next } else { (lo + hi) * 0.5 };
        }
        x
    };
    let x = orbit.radial.axis * (eccentric.cos() - orbit.radial.e);
    let y = orbit.radial.axis * (1.0 - orbit.radial.e * orbit.radial.e).sqrt() * eccentric.sin();
    let (sw, cw) = (-orbit.argument.to_radians()).sin_cos();
    let (sn, cn) = (-orbit.node.to_radians()).sin_cos();
    let (si, ci) = orbit.inclination.to_radians().sin_cos();
    let u = x * cw - y * sw;
    let v = x * sw + y * cw;
    Some([cn * u - sn * v * ci, sn * u + cn * v * ci, v * si])
}
fn position_at(line: &Worldline, base: &Phase, delta: f64) -> Option<Vec3> {
    let mut p = [0.0; 3];
    for (orbit, phase) in &line.legs {
        let q = offset_at(*orbit, phase, base, delta)?;
        for i in 0..3 {
            p[i] += q[i];
        }
    }
    p.iter().all(|v| v.is_finite()).then_some(p)
}

struct Disc {
    id: i64,
    vector: Vec3,
    distance: f64,
    radius: f64,
    star: bool,
}
fn disc(id: i64, relative: Vec3, radius: f64, receiver_radius: f64, star: bool) -> Option<Disc> {
    let distance = norm(relative);
    (distance > radius + receiver_radius).then_some(Disc { id, vector: relative, distance, radius, star })
}
fn occults(near: &Disc, far: &Disc) -> bool {
    // Conservative disjoint depth intervals and positive angular overlap
    // as seen from the receiver centre. Grazing equality is not positive.
    if near.distance + near.radius >= far.distance - far.radius {
        return false;
    }
    let cosine: f64 = (0..3).map(|i| (near.vector[i] / near.distance) * (far.vector[i] / far.distance)).sum();
    let half_angle_sum = (near.radius / near.distance).asin() + (far.radius / far.distance).asin();
    cosine > half_angle_sum.cos()
}

fn eclipse_candidates(bodies: &[Body], observed: &BTreeMap<i64, &Body>, tree: &Topology, analysis: &mut Analysis) {
    // Work bound per dirty system. An omitted or unsampled eclipse is
    // unknown, not a negative result. Very dense systems fail closed.
    let needed = |analysis: &Analysis, body: &Body| {
        body.kind == Kind::Planet
            && (analysis.evidence.is_none() || analysis.wants(body.id, ECLIPSE_FACET))
            && !analysis.matches.contains(&(body.id, ECLIPSE_FACET))
    };
    if !observed.values().any(|body| needed(analysis, body)) {
        return;
    }
    let stars = observed.values().filter(|b| luminous_star(b)).count();
    if !(2..=8).contains(&stars) || observed.len() > 64 {
        return;
    }
    let all: BTreeMap<_, _> = bodies.iter().map(|b| (b.id, b)).collect();
    let mut frames = BTreeMap::<i64, Vec<(&Body, Worldline)>>::new();
    for &body in observed.values() {
        if body.radius().is_none() || (body.kind == Kind::Star && !luminous_star(body)) {
            continue;
        }
        if let Some(line) = worldline(body, tree, &all) {
            frames.entry(line.root).or_default().push((body, line));
        }
    }
    for frame in frames.values() {
        if frame.iter().filter(|(body, _)| luminous_star(body)).count() < 2 {
            continue;
        }
        let Some(base) = frame
            .iter()
            .flat_map(|(_, line)| line.legs.iter().map(|(_, p)| p))
            .max_by(|a, b| a.day.cmp(&b.day).then(a.seconds.total_cmp(&b.seconds)))
        else {
            continue;
        };
        let window =
            frame.iter().flat_map(|(_, line)| line.legs.iter().map(|(o, _)| o.period)).fold(2_592_000.0_f64, f64::min);
        // Sample the latest recorded phase epoch and 32 evenly spaced
        // points over the shortest known period (capped at 30 days).
        // A positive geometry is evidence; this is not a complete search.
        for step in 0..=32 {
            if frame.iter().all(|(body, _)| !needed(analysis, body)) {
                break;
            }
            let delta = window * f64::from(step) / 32.0;
            let positions: Vec<_> = frame
                .iter()
                .filter_map(|(body, line)| Some((*body, position_at(line, base, delta)?, body.radius()?)))
                .collect();
            for &(receiver, position, radius) in &positions {
                if !needed(analysis, receiver) {
                    continue;
                }
                let discs: Vec<_> = positions
                    .iter()
                    .filter(|(other, _, _)| other.id != receiver.id)
                    .filter_map(|(other, p, r)| disc(other.id, minus(*p, position), *r, radius, luminous_star(other)))
                    .collect();
                if discs.iter().filter(|d| d.star).count() < 2 {
                    continue;
                }
                let mut eclipsed = 0;
                let mut mutual = false;
                let capture = analysis.wants(receiver.id, ECLIPSE_FACET);
                let mut overlaps = Vec::new();
                for far in discs.iter().filter(|d| d.star) {
                    let mut hidden = false;
                    for near in &discs {
                        if occults(near, far) {
                            hidden = true;
                            mutual |= near.star;
                            if capture {
                                overlaps.push((near, far));
                            }
                        }
                    }
                    eclipsed += usize::from(hidden);
                }
                if mutual || eclipsed >= 2 {
                    add(&mut analysis.matches, receiver, ECLIPSE_FACET);
                    analysis.detail(receiver, ECLIPSE_FACET, || DiscoveryEvidence {
                        eclipse: Some(EclipseSample {
                            // Gregorian ordinal 719,163 is 1970-01-01.
                            utc_ms: (base.day - 719_163) * 86_400_000
                                + ((base.seconds + delta) * 1000.0).round() as i64,
                            observer_id: receiver.id,
                            star_ids: discs.iter().filter(|disc| disc.star).map(|disc| disc.id).collect(),
                            overlaps: overlaps.into_iter().map(|(near, far)| eclipse_overlap(near, far)).collect(),
                            step_seconds: window / 32.0,
                        }),
                        ..DiscoveryEvidence::default()
                    });
                }
            }
        }
    }
}

fn eclipse_overlap(near: &Disc, far: &Disc) -> EclipseOverlap {
    let a = near.vector.map(|value| value / near.distance);
    let b = far.vector.map(|value| value / far.distance);
    let cross = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    let dot: f64 = a.iter().zip(b).map(|(x, y)| x * y).sum();
    EclipseOverlap {
        source_id: far.id,
        occluder_id: near.id,
        source_radius_rad: (far.radius / far.distance).asin(),
        occluder_radius_rad: (near.radius / near.distance).asin(),
        separation_rad: norm(cross).atan2(dot),
    }
}

fn advanced_discoveries(bodies: &[Body], observed: &BTreeMap<i64, &Body>, tree: &Topology, analysis: &mut Analysis) {
    let single_star = observed.values().filter(|b| b.kind == Kind::Star).count() == 1
        && tree.kinds.values().filter(|k| k.contains(&Kind::Star)).count() == 1;
    let mut materials = 0_u8;
    let mut contributor = None;
    for &body in observed.values() {
        if analysis.include_fixed && body.kind == Kind::Planet {
            let count = guardian_count(&body.scan);
            if count > 0 {
                let facet = "discovery:rel_guardian_site";
                add(&mut analysis.matches, body, facet);
                analysis.detail(body, facet, || {
                    DiscoveryEvidence::default().measure(
                        "Highest recorded Guardian signal count",
                        count as f64,
                        "",
                        Recorded,
                    )
                });
            }
        }
        if analysis.include_fixed && body.landable() {
            let mask = fsd_mask(&body.scan);
            if mask != 0 {
                materials |= mask;
                // One real contributing body as a navigation anchor for the
                // system-wide match, not a claim that it contains all eight.
                contributor.get_or_insert(body);
            }
        }
        if let Some(parent) = tree.direct(body.id) {
            if let Some(&host) = observed.get(&parent.id).filter(|h| h.kind == parent.kind) {
                thermal_discoveries(body, host, single_star, analysis);
            }
        }
    }
    if materials == u8::MAX {
        if let Some(body) = contributor {
            add(&mut analysis.matches, body, FSD_SYSTEM_FACET);
            analysis.detail(body, FSD_SYSTEM_FACET, || {
                DiscoveryEvidence::default()
                    .measure(
                        "Recorded ingredients across landable worlds",
                        f64::from(materials.count_ones()),
                        "of 8",
                        Derived,
                    )
                    .note(FSD_MATERIALS.join(", "))
            });
        }
    }
    if analysis.include_fixed {
        eclipse_candidates(bodies, observed, tree, analysis);
    }
}

/// Shared conservative pair eligibility; records do not apply discovery cutoffs.
fn compatible_binaries<'a>(observed: &BTreeMap<i64, &'a Body>, tree: &Topology) -> Vec<(&'a Body, &'a Body, f64)> {
    let mut pairs = Vec::new();
    let stars: Vec<_> = observed.values().copied().filter(|b| b.kind == Kind::Star).collect();
    for (&parent_id, children) in &tree.children {
        if children.len() != 2 || !tree.unambiguous(parent_id) {
            continue;
        }
        let mut ids = children.iter();
        let (Some(&a), Some(&b)) =
            (ids.next().and_then(|id| observed.get(id)), ids.next().and_then(|id| observed.get(id)))
        else {
            continue;
        };
        let expected = Some(Parent { id: parent_id, kind: Kind::Barycentre });
        if tree.direct(a.id) == expected && tree.direct(b.id) == expected {
            if let Some(peri) = binary_peri(a, b) {
                pairs.push((a, b, peri));
            }
        }
    }
    // Direct star-star orbit, only for an otherwise unambiguous two-star
    // system. Never pair stars by a shared name or common distant ancestor.
    if stars.len() == 2 && tree.kinds.values().filter(|k| k.contains(&Kind::Star)).count() == 2 {
        for &child in &stars {
            if let Some(parent) = tree.direct(child.id).filter(|p| p.kind == Kind::Star) {
                if let Some(&host) = observed.get(&parent.id).filter(|h| !tree.links.contains_key(&h.id)) {
                    if let Some(orbit) = RadialOrbit::read(&child.scan) {
                        pairs.push((host, child, orbit.peri()));
                    }
                }
            }
        }
    }
    pairs
}

fn analyze_discoveries(bodies: &[Body], include_fixed: bool, evidence: Option<Evidence>) -> Analysis {
    let tree = Topology::new(bodies);
    let observed: BTreeMap<_, _> = bodies.iter().filter(|body| body.recorded()).map(|b| (b.id, b)).collect();
    let mut analysis = Analysis { matches: Matches::new(), measurements: BTreeMap::new(), include_fixed, evidence };
    let mut coorbital = BTreeMap::<i64, Vec<(&Body, Orbit)>>::new();
    let stars: Vec<_> = observed.values().copied().filter(|b| b.kind == Kind::Star).collect();
    let mut arrivals = stars.iter().filter(|b| number(&b.scan, "DistanceFromArrivalLS") == Some(0.0));
    let arrival = arrivals.next().filter(|_| arrivals.next().is_none());
    for &body in observed.values() {
        if let Some(anchor) = arrival.filter(|_| {
            include_fixed && body.kind == Kind::Star && tree.unambiguous(body.id) && uncommon_star(&body.scan)
        }) {
            if let Some(distance) = number(&body.scan, "DistanceFromArrivalLS").filter(|distance| *distance > 0.0) {
                let facet = "discovery:rel_uncommon_secondary";
                add(&mut analysis.matches, body, facet);
                analysis.detail(body, facet, || {
                    DiscoveryEvidence::default()
                        .relates(anchor.id, "Arrival star")
                        .measure("Distance from arrival", distance, "ls", Recorded)
                        .note(format!("Recorded spectral type: {}", body.scan["StarType"].as_str().unwrap_or_default()))
                });
            }
        }
        let Some(parent) = tree.direct(body.id) else { continue };
        if let Some(&host) = observed.get(&parent.id).filter(|host| host.kind == parent.kind) {
            parent_discoveries(body, host, &tree, &mut analysis);
            if include_fixed && body.kind == Kind::Planet {
                if let Some(orbit) = Orbit::read(&body.scan).filter(|o| o.radial.e <= 0.05) {
                    coorbital.entry(host.id).or_default().push((body, orbit));
                }
            }
        }
    }
    for (a, b, peri) in compatible_binaries(&observed, &tree) {
        add_binary(a, b, peri, &mut analysis);
    }
    for (&host, group) in &mut coorbital {
        // Bound worst-case malformed/dense systems; no candidate is a
        // negative assertion. Sort first so dissimilar axes never pair.
        if group.len() > MAX_COORBITAL_GROUP {
            continue;
        }
        group.sort_by(|a, b| a.1.radial.axis.total_cmp(&b.1.radial.axis));
        for (i, &(a, oa)) in group.iter().enumerate() {
            for &(b, ob) in &group[i + 1..] {
                if relative_difference(oa.radial.axis, ob.radial.axis) > 0.01 {
                    break;
                }
                if let Some(gap) = trojan_gap(a, oa, b, ob) {
                    add(&mut analysis.matches, a, TROJAN_FACET);
                    add(&mut analysis.matches, b, TROJAN_FACET);
                    if let Some(evidence) = &mut analysis.evidence {
                        evidence.add_pair(a.id, b.id, TROJAN_FACET, || {
                            DiscoveryEvidence::default()
                                .relates(host, "Shared orbital parent")
                                .measure("Aligned-epoch longitude separation", gap, "°", Modeled)
                                .measure(
                                    "Relative semimajor-axis difference",
                                    100.0 * relative_difference(oa.radial.axis, ob.radial.axis),
                                    "%",
                                    Derived,
                                )
                                .measure(
                                    "Relative period difference",
                                    100.0 * relative_difference(oa.period, ob.period),
                                    "%",
                                    Derived,
                                )
                                .measure(
                                    "Inclination difference",
                                    angle_gap(oa.inclination, ob.inclination),
                                    "°",
                                    Derived,
                                )
                                .measure("Ascending-node difference", angle_gap(oa.node, ob.node), "°", Derived)
                        });
                    }
                }
            }
        }
    }
    advanced_discoveries(bodies, &observed, &tree, &mut analysis);
    analysis
}

#[cfg(test)]
fn analyze(bodies: &[Body]) -> Matches {
    analyze_discoveries(bodies, true, None).matches
}

/// Mark writes transactionally (including journal SAVEPOINT rollback).
/// Separate from per-body A1 triggers; work is drained once per affected
/// system before publishing the import transaction, never per scan/frame.
pub fn ensure(
    conn: &Connection,
    body_facets_rebuilt: bool,
    report: &mut dyn FnMut(crate::catalog::StartupProgress),
) -> rusqlite::Result<()> {
    use crate::catalog::StartupProgress;
    report(StartupProgress::stage("Preparing discovery indexes", false));
    let existed: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='discovery_dirty_systems')",
        [],
        |row| row.get(0),
    )?;
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS discovery_dirty_systems (
           system_address TEXT PRIMARY KEY
         ) WITHOUT ROWID;
         CREATE TABLE IF NOT EXISTS discovery_measurements (
           system_address TEXT NOT NULL,
           body_id INTEGER NOT NULL,
           facet TEXT NOT NULL,
           value1 REAL NOT NULL,
           value2 REAL,
           value3 REAL,
           value4 REAL,
           PRIMARY KEY(system_address,body_id,facet)
         ) WITHOUT ROWID;",
    )?;
    conn.execute(CREATE_MEASUREMENT_INDEX, [])?;
    green_gas_giant::ensure_table(conn)?;
    let version: Option<String> = conn
        .query_row("SELECT value FROM settings WHERE key='discovery_relationship_version'", [], |r| r.get(0))
        .optional()?;
    let triggers: i64 = conn.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type='trigger' AND name IN (?1,?2,?3)",
        params![TRIGGERS[0], TRIGGERS[1], TRIGGERS[2]],
        |row| row.get(0),
    )?;
    if !existed || version.as_deref() != Some(VERSION) || triggers != TRIGGERS.len() as i64 || body_facets_rebuilt {
        report(StartupProgress::stage("Preparing system discovery rebuild", true));
        conn.execute_batch(
            "DROP TRIGGER IF EXISTS discovery_dirty_insert;
             DROP TRIGGER IF EXISTS discovery_dirty_update;
             DROP TRIGGER IF EXISTS discovery_dirty_delete;
             CREATE TRIGGER discovery_dirty_insert AFTER INSERT ON bodies BEGIN
               INSERT INTO discovery_dirty_systems VALUES(NEW.system_address)
                 ON CONFLICT(system_address) DO NOTHING;
             END;
             CREATE TRIGGER discovery_dirty_update AFTER UPDATE ON bodies BEGIN
               INSERT INTO discovery_dirty_systems VALUES(OLD.system_address)
                 ON CONFLICT(system_address) DO NOTHING;
               INSERT INTO discovery_dirty_systems VALUES(NEW.system_address)
                 ON CONFLICT(system_address) DO NOTHING;
             END;
             CREATE TRIGGER discovery_dirty_delete AFTER DELETE ON bodies BEGIN
               INSERT INTO discovery_dirty_systems VALUES(OLD.system_address)
                 ON CONFLICT(system_address) DO NOTHING;
             END;
             DELETE FROM body_facets WHERE facet GLOB 'discovery:rel_*';
             INSERT OR IGNORE INTO discovery_dirty_systems SELECT DISTINCT system_address FROM bodies;",
        )?;
        conn.execute(
            "INSERT INTO settings(key,value) VALUES('discovery_relationship_version',?1)
             ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            [VERSION],
        )?;
    }
    report(StartupProgress::stage("Checking pending system discoveries", false));
    refresh_dirty(conn, &mut |done, total| report(StartupProgress::systems(done, total)))?;
    // Issue #102: GGG facets have their own marker so adding them does not
    // force a full relationship rebuild; the backfill reads giants only.
    green_gas_giant::backfill(conn, report)
}

pub(crate) fn load_bodies(conn: &Connection, address: &str) -> rusqlite::Result<Vec<Body>> {
    let mut stmt = conn.prepare_cached("SELECT body_id,kind,scan_json FROM bodies WHERE system_address=?1")?;
    let rows = stmt.query_map([address], |row| {
        let raw: String = row.get(2)?;
        let kind: String = row.get(1)?;
        Ok(Body {
            id: row.get(0)?,
            kind: Kind::from_row(&kind),
            scan: serde_json::from_str(&raw).unwrap_or(Value::Null),
        })
    })?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
}

/// A single displayed system, in the same read snapshot as the indexed
/// matches. Classification and ingestion never serialize this evidence.
pub(crate) fn details<'a>(
    conn: &Connection,
    address: &str,
    matches: impl Iterator<Item = (i64, &'a str)>,
) -> rusqlite::Result<Evidence> {
    let mut evidence = Evidence::default();
    for (id, facet) in matches {
        evidence.wanted.entry(id).or_default().insert(facet.to_owned());
    }
    if !evidence.wanted.is_empty() {
        let bodies = load_bodies(conn, address)?;
        let mut stmt = conn.prepare_cached(
            "SELECT body_id,facet,value1 FROM discovery_measurements WHERE system_address=?1
             AND facet IN ('discovery:wide_ring','discovery:taylor_ring')",
        )?;
        let ratios: BTreeMap<(i64, String), f64> = stmt
            .query_map([address], |row| Ok(((row.get(0)?, row.get(1)?), row.get(2)?)))?
            .collect::<rusqlite::Result<_>>()?;
        let mut has_relationships = false;
        let observations: BTreeMap<i64, green_gas_giant::GasObservation> =
            green_gas_giant::observations(conn, address)?.into_iter().map(|item| (item.body_id, item)).collect();
        let catalogue = ggg_catalogue::matches(conn, address)?;
        for body in &bodies {
            let Some(facets) = evidence.wanted.get(&body.id) else { continue };
            let wants_catalogue = facets.contains(ggg_catalogue::CATALOGUED_FACET);
            let gas: Vec<_> = facets
                .iter()
                .filter(|facet| {
                    facet.starts_with("discovery:ggg_") && facet.as_str() != ggg_catalogue::CATALOGUED_FACET
                })
                .filter_map(|facet| {
                    green_gas_giant::evidence(body, facet, &observations).map(|item| (facet.clone(), item))
                })
                .collect();
            for (facet, item) in gas {
                evidence.add(body.id, &facet, item);
            }
            if wants_catalogue {
                for item in catalogue.iter().filter(|m| m.body_id == body.id && m.status == "confirmed") {
                    evidence.add(body.id, ggg_catalogue::CATALOGUED_FACET, ggg_catalogue::evidence(item));
                }
            }
            let Some(facets) = evidence.wanted.get(&body.id) else { continue };
            let direct: Vec<_> = facets
                .iter()
                .filter_map(|facet| {
                    has_relationships |= facet.starts_with("discovery:rel_");
                    let ratio = ratios.get(&(body.id, facet.clone())).copied();
                    evidence::direct(body, facet, ratio).map(|item| (facet.clone(), item))
                })
                .collect();
            for (facet, item) in direct {
                evidence.add(body.id, &facet, item);
            }
        }
        if has_relationships {
            evidence = analyze_discoveries(&bodies, true, Some(evidence)).evidence.expect("requested evidence");
        }
    }
    Ok(evidence)
}

/// Numeric measurements independent of discovery thresholds. Ring
/// clearances are radial interval bounds, never predicted 3D encounters.
fn relationship_records(bodies: &[Body]) -> Vec<(i64, &'static str, f64)> {
    let tree = Topology::new(bodies);
    let observed: BTreeMap<_, _> = bodies.iter().filter(|body| body.recorded()).map(|b| (b.id, b)).collect();
    let single_star = observed.values().filter(|b| b.kind == Kind::Star).count() == 1
        && tree.kinds.values().filter(|k| k.contains(&Kind::Star)).count() == 1;
    let mut rows = Vec::new();
    let mut add = |id, metric, value: f64| {
        if value.is_finite() && value >= 0.0 {
            rows.push((id, metric, value));
        }
    };
    for &body in observed.values() {
        let Some(radius) = body.radius() else { continue };
        let star = body.kind == Kind::Star;
        let ring_widths = bands(body, radius)
            .into_iter()
            .filter(|band| band.kind == BandKind::Ring)
            .map(|band| (band.outer - band.inner) / radius);
        if let Some(widest) = ring_widths.clone().reduce(f64::max) {
            add(body.id, if star { "star_rel_ring_width_max" } else { "world_rel_ring_width_max" }, widest);
        }
        if let Some(narrowest) = ring_widths.reduce(f64::min) {
            add(body.id, if star { "star_rel_ring_width_min" } else { "world_rel_ring_width_min" }, narrowest);
        }
        let Some(parent) = tree.direct(body.id) else { continue };
        let Some(&host) = observed.get(&parent.id).filter(|h| h.kind == parent.kind) else { continue };
        let Some((_, host_radius, orbit)) = parent_geometry(body, host) else { continue };
        let peri = orbit.peri();
        add(body.id, if star { "star_rel_parent_ratio" } else { "world_rel_parent_ratio" }, peri / host_radius);
        let host_bands = bands(host, host_radius);
        for (kind, world_metric, star_metric) in [
            (BandKind::Ring, "world_rel_ring_clearance", "star_rel_ring_clearance"),
            (BandKind::Belt, "world_rel_belt_clearance", "star_rel_belt_clearance"),
        ] {
            if let Some((_, clearance)) = nearest_band(orbit, radius, &host_bands, kind) {
                add(body.id, if star { star_metric } else { world_metric }, clearance);
            }
        }
        if !star && single_star && luminous_star(host) && peri > radius + host_radius {
            add(body.id, "world_rel_irradiation_ratio", irradiation_ratio(orbit.e));
        }
    }
    for (a, b, peri) in compatible_binaries(&observed, &tree) {
        let (Some(ra), Some(rb)) = (a.radius(), b.radius()) else { continue };
        // One row for the pair; the smaller exact BodyID is the navigation anchor.
        let anchor = a.id.min(b.id);
        let star = a.kind == Kind::Star;
        add(anchor, if star { "star_rel_binary_periapsis" } else { "world_rel_binary_periapsis" }, peri);
        add(
            anchor,
            if star { "star_rel_binary_radius_ratio" } else { "world_rel_binary_radius_ratio" },
            ra.min(rb) / ra.max(rb),
        );
    }
    rows
}

/// Recompute dependent rows after per-body records are current, inside
/// the system-summary transaction. Existing radius records supply scope/class.
pub(crate) fn refresh_relationship_records(conn: &Connection, address: &str, bodies: &[Body]) -> rusqlite::Result<()> {
    conn.execute(
        "DELETE FROM record_metrics WHERE system_address=?1 AND
         (metric GLOB 'world_rel_*' OR metric GLOB 'star_rel_*')",
        [address],
    )?;
    let mut insert = conn.prepare_cached(
        "INSERT INTO record_metrics(system_address,body_id,metric,value,body_scope,planet_class)
         SELECT system_address,body_id,?3,?4,body_scope,planet_class FROM record_metrics
         WHERE system_address=?1 AND body_id=?2 AND metric=?5",
    )?;
    for (id, metric, value) in relationship_records(bodies) {
        let radius_metric = if metric.starts_with("star_") { "star_radius" } else { "world_radius" };
        insert.execute(params![address, id, metric, value, radius_metric])?;
    }
    Ok(())
}

pub(crate) fn measurements_ready(conn: &Connection) -> rusqlite::Result<bool> {
    let version: Option<String> = conn
        .query_row("SELECT value FROM settings WHERE key='discovery_measurement_version'", [], |row| row.get(0))
        .optional()?;
    Ok(version.as_deref() == Some(MEASUREMENT_VERSION))
}

/// Backfill measurements from cached scans in bounded address batches. The
/// legacy facets and Galactic Records can keep serving their committed indexes
/// during this one-time upgrade. None reports the final unmeasured index build.
pub(crate) fn backfill_measurements(
    conn: &Connection,
    progress: &mut dyn FnMut(Option<(u64, u64)>),
) -> rusqlite::Result<bool> {
    if measurements_ready(conn)? {
        return Ok(false);
    }
    let total =
        conn.query_row("SELECT COUNT(DISTINCT system_address) FROM bodies", [], |row| row.get::<_, i64>(0))? as u64;
    if total > 0 {
        progress(Some((0, total)));
        conn.execute_batch("DROP INDEX IF EXISTS discovery_measurement_range; DELETE FROM discovery_measurements;")?;
        let mut batch = conn.prepare_cached(
            "SELECT DISTINCT system_address FROM bodies WHERE system_address>?1 ORDER BY system_address LIMIT 128",
        )?;
        let mut after = String::new();
        let mut done = 0_u64;
        while done < total {
            let addresses =
                batch.query_map([&after], |row| row.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
            let (Some(first), Some(last)) = (addresses.first(), addresses.last()) else { break };
            crate::catalog::insert_direct_discovery_measurements(conn, first, last)?;
            for address in &addresses {
                let analysis = analyze_discoveries(&load_bodies(conn, address)?, false, None);
                insert_relationship_measurements(conn, address, analysis)?;
            }
            done += addresses.len() as u64;
            after.clone_from(last);
            progress(Some((done, total)));
        }
        progress(None);
        conn.execute(CREATE_MEASUREMENT_INDEX, [])?;
    }
    conn.execute(
        "INSERT INTO settings(key,value) VALUES('discovery_measurement_version',?1)
         ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        [MEASUREMENT_VERSION],
    )?;
    Ok(true)
}

fn refresh(conn: &Connection, address: &str) -> rusqlite::Result<()> {
    let bodies = load_bodies(conn, address)?;
    let mut analysis = analyze_discoveries(&bodies, true, None);
    let confirmed = green_gas_giant::confirmed_bodies(conn, address)?;
    analysis.matches.extend(green_gas_giant::matches(&bodies, &confirmed));
    analysis.matches.extend(ggg_catalogue::facets(conn, address)?);
    conn.prepare_cached("DELETE FROM body_facets WHERE system_address=?1 AND facet GLOB 'discovery:rel_*'")?
        .execute([address])?;
    // Issue #102: GGG facets live outside the relationship glob, so builds
    // that predate them never delete them; this build refreshes both.
    conn.prepare_cached("DELETE FROM body_facets WHERE system_address=?1 AND facet GLOB 'discovery:ggg_*'")?
        .execute([address])?;
    conn.prepare_cached("DELETE FROM discovery_measurements WHERE system_address=?1")?.execute([address])?;
    crate::catalog::insert_direct_discovery_measurements(conn, address, address)?;
    let mut insert =
        conn.prepare_cached("INSERT OR IGNORE INTO body_facets(system_address,body_id,facet) VALUES(?1,?2,?3)")?;
    for (id, facet) in &analysis.matches {
        insert.execute(params![address, id, facet])?;
    }
    insert_relationship_measurements(conn, address, analysis)
}

fn insert_relationship_measurements(conn: &Connection, address: &str, analysis: Analysis) -> rusqlite::Result<()> {
    let mut insert = conn.prepare_cached("INSERT INTO discovery_measurements VALUES(?1,?2,?3,?4,?5,?6,?7)")?;
    for ((id, facet), values) in analysis.measurements {
        insert.execute(params![address, id, facet, values[0], values.get(1), values.get(2), values.get(3)])?;
    }
    Ok(())
}

/// Caller owns a write transaction. Migration, source writes, queue drain
/// and the version marker commit together. Process bounded address batches.
pub fn refresh_dirty(conn: &Connection, progress: &mut dyn FnMut(u64, u64)) -> rusqlite::Result<()> {
    // SQLite COUNT(*) is a nonnegative signed 64-bit integer.
    let total = conn.query_row("SELECT COUNT(*) FROM discovery_dirty_systems", [], |r| r.get::<_, i64>(0))? as u64;
    if total == 0 {
        return Ok(());
    }
    progress(0, total);
    let mut done = 0_u64;
    loop {
        let addresses = {
            let mut stmt = conn.prepare_cached(
                "SELECT system_address FROM discovery_dirty_systems ORDER BY system_address LIMIT 128",
            )?;
            let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
            rows.collect::<rusqlite::Result<Vec<_>>>()?
        };
        if addresses.is_empty() {
            break;
        }
        for address in addresses {
            refresh(conn, &address)?;
            conn.prepare_cached("DELETE FROM discovery_dirty_systems WHERE system_address=?1")?.execute([&address])?;
            done += 1;
            if done.is_multiple_of(32) || done == total {
                progress(done, total);
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn body(id: i64, kind: Kind, mut scan: Value) -> Body {
        scan["event"] = json!("Scan");
        Body { id, kind, scan }
    }

    #[test]
    fn radial_candidates_respect_focus_radius_and_band_kind() {
        let host = body(
            1,
            Kind::Planet,
            json!({"Radius":1000,"Landable":true,"Parents":[{"Star":0}],
                "Rings":[{"Name":"Test A Ring","InnerRad":1700,"OuterRad":2000},
                         {"Name":"Test B Belt","InnerRad":2600,"OuterRad":2800}]}),
        );
        let moon = body(
            2,
            Kind::Planet,
            json!({"Radius":100,"Landable":true,"SemiMajorAxis":2200,"Eccentricity":0.0,
                "OrbitalInclination":20,"Parents":[{"Planet":1},{"Star":0}]}),
        );
        let sub = body(
            3,
            Kind::Planet,
            json!({"Radius":10,"SemiMajorAxis":300,"Eccentricity":0.0,
                "Parents":[{"Planet":2},{"Planet":1},{"Star":0}]}),
        );
        let binary_component = body(
            4,
            Kind::Planet,
            json!({"Radius":10,"SemiMajorAxis":100,"Eccentricity":0.0,
                "Parents":[{"Null":8},{"Planet":1},{"Star":0}]}),
        );
        let found = analyze(&[host, moon, sub, binary_component]);
        for facet in [
            "discovery:rel_close_parent",
            "discovery:rel_close_ring",
            "discovery:rel_close_belt",
            "discovery:rel_inclined_landable",
            "discovery:rel_landable_parent",
        ] {
            assert!(found.contains(&(2, facet)), "{facet}: {found:?}");
        }
        assert!(found.contains(&(3, "discovery:rel_nested_moon")));
        assert!(!found.contains(&(2, "discovery:rel_shepherd")), "nearby outside moon is not enclosed");
        assert!(!found.iter().any(|(id, _)| *id == 4));
    }

    #[test]
    fn shepherd_candidates_require_full_radial_enclosure_not_edge_proximity() {
        let host = body(
            1,
            Kind::Planet,
            json!({"Radius":1000,"Parents":[{"Star":0}],
                "Rings":[{"Name":"Test A Ring","InnerRad":1700,"OuterRad":2000},
                         {"Name":"Test B Ring","InnerRad":5000,"OuterRad":6000},
                         {"Name":"Test C Belt","InnerRad":9000,"OuterRad":10000},
                         {"Name":"Invalid Ring","InnerRad":11000,"OuterRad":10000}]}),
        );
        let moon = |id, axis: f64, e: f64| {
            body(
                id,
                Kind::Planet,
                json!({"Radius":100,"SemiMajorAxis":axis,"Eccentricity":e,
                    "Parents":[{"Planet":1},{"Star":0}]}),
            )
        };
        let found = analyze(&[
            host,
            moon(2, 1400.0, 0.0),  // inner cavity
            moon(3, 1850.0, 0.0),  // within recorded ring bounds
            moon(4, 3500.0, 0.0),  // gap between rings
            moon(5, 5000.0, 0.1),  // eccentric, fully enclosed
            moon(6, 5900.0, 0.0),  // inclusive outer surface boundary
            moon(7, 5901.0, 0.0),  // surface extends outside
            moon(8, 6200.0, 0.0),  // nearby but outside: old false positive
            moon(9, 5500.0, 0.2),  // periapsis inside, apoapsis outside
            moon(10, 9500.0, 0.0), // belt cannot enclose a shepherd moon
            moon(11, 1150.0, 0.1), // overlaps physical parent
        ]);
        let shepherd_ids: Vec<_> =
            found.iter().filter(|(_, facet)| *facet == "discovery:rel_shepherd").map(|(id, _)| *id).collect();
        assert_eq!(shepherd_ids, vec![2, 3, 4, 5, 6]);
        assert!(found.contains(&(8, "discovery:rel_close_ring")), "ordinary close-ring discovery is retained");
    }

    #[test]
    fn missing_conflicting_and_cyclic_ancestry_never_becomes_a_close_pass() {
        let a = body(1, Kind::Planet, json!({"Radius":100,"Parents":[{"Planet":2}]}));
        let b = body(
            2,
            Kind::Planet,
            json!({"Radius":100,"SemiMajorAxis":250,"Eccentricity":0.0,"Parents":[{"Planet":1}]}),
        );
        let c = body(
            3,
            Kind::Planet,
            json!({"Radius":10,"SemiMajorAxis":250,"Eccentricity":0.0,"Parents":[{"Planet":99}]}),
        );
        assert!(analyze(&[a, b, c]).is_empty());
    }

    fn orbit_scan(axis: f64, mean: f64, parent: Value) -> Value {
        json!({"Radius":1000,"MassEM":1.0,"SemiMajorAxis":axis,"Eccentricity":0.0,
            "OrbitalPeriod":10000,"OrbitalInclination":0,"AscendingNode":0,"Periapsis":0,
            "MeanAnomaly":mean,"MeanAnomalyTimestamp":"2026-12-03T00:00:00Z","Parents":parent})
    }

    #[test]
    fn barycentric_candidates_require_exclusive_compatible_pair() {
        let a = body(1, Kind::Planet, orbit_scan(1000.0, 0.0, json!([{"Null":0}])));
        let b = body(2, Kind::Planet, orbit_scan(1000.0, 180.0, json!([{"Null":0}])));
        let found = analyze(&[a, b]);
        for id in [1, 2] {
            for facet in ["discovery:rel_close_binary", "discovery:rel_contact_binary", "discovery:rel_equal_binary"] {
                assert!(found.contains(&(id, facet)));
            }
        }
        let a = body(1, Kind::Planet, orbit_scan(1000.0, 0.0, json!([{"Null":0}])));
        let b = body(2, Kind::Planet, orbit_scan(1000.0, 180.0, json!([{"Null":0}])));
        let inferred_third = body(4, Kind::Planet, json!({"Parents":[{"Planet":3},{"Null":0}]}));
        assert!(analyze(&[a, b, inferred_third]).is_empty());
        let a = body(1, Kind::Planet, orbit_scan(1000.0, 0.0, json!([{"Null":0}])));
        let b = body(2, Kind::Planet, orbit_scan(1000.0, 0.0, json!([{"Null":0}])));
        assert!(analyze(&[a, b]).is_empty());
    }

    #[test]
    fn numeric_pair_and_irradiation_records_do_not_require_discovery_thresholds() {
        let a = body(1, Kind::Planet, orbit_scan(100000.0, 0.0, json!([{"Null":0}])));
        let b = body(2, Kind::Planet, orbit_scan(100000.0, 180.0, json!([{"Null":0}])));
        let rows = relationship_records(&[b, a]);
        assert_eq!(rows.iter().filter(|(_, metric, _)| *metric == "world_rel_binary_periapsis").count(), 1);
        assert!(rows.contains(&(1, "world_rel_binary_periapsis", 200000.0)));
        assert!(rows.contains(&(1, "world_rel_binary_radius_ratio", 1.0)));

        let star = body(0, Kind::Star, json!({"Radius":1000,"SurfaceTemperature":5500,"StarType":"G"}));
        let planet = body(
            3,
            Kind::Planet,
            json!({
                "Radius":100,"SemiMajorAxis":10000,"Eccentricity":0.2,"Parents":[{"Star":0}]
            }),
        );
        let rows = relationship_records(&[star, planet]);
        let (_, _, ratio) = rows.iter().find(|(_, metric, _)| *metric == "world_rel_irradiation_ratio").unwrap();
        assert!((*ratio - 2.25).abs() < 1e-12);
    }

    #[test]
    fn trojan_screen_uses_the_observation_epoch_and_not_just_similar_axes() {
        let host = body(0, Kind::Star, json!({"Radius":1000}));
        let a = body(1, Kind::Planet, orbit_scan(100000.0, 0.0, json!([{"Star":0}])));
        let mut b = body(2, Kind::Planet, orbit_scan(100000.0, 96.0, json!([{"Star":0}])));
        b.scan["MeanAnomalyTimestamp"] = json!("2026-12-03T00:16:40Z");
        // At the later epoch A has advanced 36 degrees, B is at 96.
        let found = analyze(&[host, a, b]);
        assert!(found.contains(&(1, "discovery:rel_trojan")));
        assert!(found.contains(&(2, "discovery:rel_trojan")));

        let host = body(0, Kind::Star, json!({"Radius":1000}));
        let a = body(1, Kind::Planet, orbit_scan(100000.0, 0.0, json!([{"Star":0}])));
        let mut b = body(2, Kind::Planet, orbit_scan(100000.0, 60.0, json!([{"Star":0}])));
        b.scan["MeanAnomalyTimestamp"] = Value::Null;
        b.scan["timestamp"] = json!("2026-12-03T00:00:00Z");
        assert!(!analyze(&[host, a, b]).iter().any(|(_, facet)| *facet == "discovery:rel_trojan"));
    }

    #[test]
    fn secondary_star_requires_exact_type_and_unique_arrival_star() {
        let main = body(0, Kind::Star, json!({"StarType":"G","DistanceFromArrivalLS":0}));
        let secondary = body(1, Kind::Star, json!({"StarType":"DOV","DistanceFromArrivalLS":400}));
        let unknown = body(2, Kind::Star, json!({"StarType":"DOV","DistanceFromArrivalLS":"400"}));
        let ordinary = body(3, Kind::Star, json!({"StarType":"M","DistanceFromArrivalLS":400}));
        assert_eq!(
            analyze(&[main, secondary, unknown, ordinary]),
            BTreeSet::from([(1, "discovery:rel_uncommon_secondary")])
        );
    }

    // The outer catalog UPSERT can override a trigger's INSERT OR IGNORE
    // conflict policy. Explicit ON CONFLICT DO NOTHING is required.
    #[test]
    fn advanced_materials_aggregate_exact_positive_landable_evidence() {
        let first = body(
            2,
            Kind::Planet,
            json!({"Landable":true,"Materials":[{"Name":"Carbon","Percent":2},
                {"Name":"Vanadium","Percent":1},{"Name":"Germanium","Percent":3},{"Name":"Cadmium","Percent":1}]}),
        );
        let other = body(
            3,
            Kind::Planet,
            json!({"Landable":true,"Materials":{"niobium":1,"arsenic":2,"yttrium":1,"polonium":0.1}}),
        );
        assert_eq!(fsd_mask(&first.scan), 15);
        assert_eq!(fsd_mask(&other.scan), 240);
        assert!(analyze(&[first, other]).contains(&(2, "discovery:rel_full_fsd_materials")));
        let almost = body(
            4,
            Kind::Planet,
            json!({"Landable":true,"Materials":{"carbon":1,"vanadium":1,"germanium":1,"cadmium":1,
                "niobium":1,"arsenic":1,"yttrium":1,"polonium":0,"polonium sample":1}}),
        );
        let inaccessible = body(5, Kind::Planet, json!({"Landable":false,"Materials":{"polonium":1}}));
        assert!(!analyze(&[almost, inaccessible]).iter().any(|(_, f)| *f == "discovery:rel_full_fsd_materials"));
    }

    #[test]
    fn guardian_requires_positive_exact_site_signals_not_artifacts_or_rings() {
        let fss = body(1, Kind::Planet, json!({"FSSSignals":[{"Type":"$SAA_SignalType_Guardian;","Count":2}]}));
        let saa = body(
            2,
            Kind::Planet,
            json!({"BodyName":"Test 2","SAAObservations":[{"BodyName":"Test 2","Signals":[{"Type":"Guardian","Count":1}]}]}),
        );
        let rejected = body(
            3,
            Kind::Planet,
            json!({"BodyName":"Test 3","FSSSignals":[{"Type":"Guardian Relic","Count":4},
                {"Type":"$SAA_SignalType_Guardian;","Count":0}],
                "SAAObservations":[{"BodyName":"Test 3 A Ring","Signals":[{"Type":"Guardian","Count":1}]}]}),
        );
        assert_eq!(
            analyze(&[fss, saa, rejected]),
            BTreeSet::from([(1, "discovery:rel_guardian_site"), (2, "discovery:rel_guardian_site")])
        );
    }

    #[test]
    fn thermal_candidates_require_recorded_stellar_focus_and_physical_inputs() {
        let star = body(0, Kind::Star, json!({"Radius":1e8,"SurfaceTemperature":5800,"StarType":"G"}));
        let hot = body(
            1,
            Kind::Planet,
            json!({"Radius":7e7,"MassEM":100,"PlanetClass":"Sudarsky class IV gas giant","SurfaceTemperature":1000,
                "SemiMajorAxis":1e10,"Eccentricity":0.0,"OrbitalPeriod":864000,"Parents":[{"Star":0}]}),
        );
        let seasonal =
            body(2, Kind::Planet, json!({"Radius":1e6,"SemiMajorAxis":1e11,"Eccentricity":0.6,"Parents":[{"Star":0}]}));
        let cold = body(
            3,
            Kind::Planet,
            json!({"Radius":7e7,"MassEM":100,"PlanetClass":"Class IV gas giant","SurfaceTemperature":999,
                "SemiMajorAxis":1e10,"Eccentricity":0.0,"OrbitalPeriod":864000,"Parents":[{"Star":0}]}),
        );
        let found = analyze(&[star, hot, seasonal, cold]);
        assert!(found.contains(&(1, "discovery:rel_hot_jupiter")));
        assert!(found.contains(&(2, "discovery:rel_temperature_variation")));
        assert!(!found.contains(&(3, "discovery:rel_hot_jupiter")));
        let star = body(0, Kind::Star, json!({"Radius":1e8,"SurfaceTemperature":5800,"StarType":"G"}));
        let uncertain =
            body(2, Kind::Planet, json!({"Radius":1e6,"SemiMajorAxis":1e11,"Eccentricity":0.6,"Parents":[{"Star":0}]}));
        let second = body(3, Kind::Star, json!({"StarType":"M"}));
        assert!(!analyze(&[star, uncertain, second]).contains(&(2, "discovery:rel_temperature_variation")));
    }

    #[test]
    fn multistar_eclipse_requires_resolved_same_frame_physical_geometry() {
        let root = || body(0, Kind::Star, json!({"Radius":100,"SurfaceTemperature":5800,"StarType":"G"}));
        let companion = || {
            let mut scan = orbit_scan(10000.0, 0.0, json!([{"Star":0}]));
            scan["Radius"] = json!(100);
            scan["SurfaceTemperature"] = json!(4000);
            scan["StarType"] = json!("K");
            body(1, Kind::Star, scan)
        };
        let observer = || body(2, Kind::Planet, orbit_scan(20000.0, 0.0, json!([{"Star":0}])));
        let found = analyze(&[root(), companion(), observer()]);
        assert!(found.contains(&(2, "discovery:rel_multistar_eclipse")));
        let mut missing = observer();
        missing.scan["MeanAnomalyTimestamp"] = Value::Null;
        assert!(!analyze(&[root(), companion(), missing]).contains(&(2, "discovery:rel_multistar_eclipse")));
        let unrelated = body(1, Kind::Star, json!({"Radius":100,"SurfaceTemperature":4000,"StarType":"K"}));
        assert!(!analyze(&[root(), unrelated, observer()]).contains(&(2, "discovery:rel_multistar_eclipse")));
        let a = disc(1, [1000.0, 0.0, 0.0], 10.0, 1.0, true).unwrap();
        let b = disc(2, [2000.0, 1000.0, 0.0], 10.0, 1.0, true).unwrap();
        assert!(!occults(&a, &b));
        assert!(!occults(&b, &a));
    }

    #[test]
    fn dirty_queue_deduplicates_catalog_upserts_and_tracks_address_changes() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE bodies(system_address TEXT,body_id INTEGER,kind TEXT,scan_json TEXT,
              PRIMARY KEY(system_address,body_id));
             CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
             CREATE TABLE body_facets(system_address TEXT,body_id INTEGER,facet TEXT,
              PRIMARY KEY(system_address,body_id,facet));",
        )
        .unwrap();
        let tx = conn.transaction().unwrap();
        ensure(&tx, false, &mut |_| {}).unwrap();
        // Repeated insert/update in a single transaction, including a
        // previously dirty address and OLD == NEW on the UPDATE trigger.
        let address = "18446744073709551615";
        for id in [1, 2, 1, 2] {
            tx.execute(
                "INSERT INTO bodies VALUES(?1,?2,'Planet','{}')
                 ON CONFLICT(system_address,body_id) DO UPDATE SET scan_json=excluded.scan_json",
                params![address, id],
            )
            .unwrap();
        }
        let dirty_count =
            || tx.query_row("SELECT COUNT(*) FROM discovery_dirty_systems", [], |r| r.get::<_, i64>(0)).unwrap();
        assert_eq!(dirty_count(), 1);
        tx.execute("UPDATE bodies SET system_address='42' WHERE body_id=1", []).unwrap();
        assert_eq!(dirty_count(), 2);
        tx.execute("DELETE FROM bodies WHERE body_id=1", []).unwrap();
        assert_eq!(dirty_count(), 2);
        tx.execute_batch(
            "SAVEPOINT journal;
             INSERT INTO bodies VALUES('99',3,'Planet','{}');
             ROLLBACK TO journal;
             RELEASE journal;",
        )
        .unwrap();
        assert_eq!(dirty_count(), 2);
        refresh_dirty(&tx, &mut |_, _| {}).unwrap();
        assert_eq!(dirty_count(), 0);
        tx.commit().unwrap();
    }

    #[test]
    fn dirty_queue_backfill_and_late_parent_are_atomic_and_do_not_erase_a1() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE bodies(system_address TEXT,body_id INTEGER,kind TEXT,scan_json TEXT,
              PRIMARY KEY(system_address,body_id));
             CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
             CREATE TABLE body_facets(system_address TEXT,body_id INTEGER,facet TEXT,
              PRIMARY KEY(system_address,body_id,facet));",
        )
        .unwrap();
        let address = "18446744073709551615";
        conn.execute(
            "INSERT INTO bodies VALUES(?1,2,'Planet',?2)",
            params![
                address,
                json!({"event":"Scan","Parents":[{"Planet":1}],"Radius":100,
                "SemiMajorAxis":2200,"Eccentricity":0})
                .to_string()
            ],
        )
        .unwrap();
        conn.execute("INSERT INTO body_facets VALUES(?1,2,'discovery:tiny')", [address]).unwrap();
        let tx = conn.transaction().unwrap();
        ensure(&tx, false, &mut |_| {}).unwrap();
        tx.commit().unwrap();
        let tx = conn.transaction().unwrap();
        tx.execute(
            "INSERT INTO bodies VALUES(?1,1,'Planet',?2)",
            params![
                address,
                json!({"event":"Scan","Radius":1000,
                "Rings":[{"Name":"Test A Ring","InnerRad":1700,"OuterRad":2000}]})
                .to_string()
            ],
        )
        .unwrap();
        refresh_dirty(&tx, &mut |_, _| {}).unwrap();
        let count: i64 = tx
            .query_row(
                "SELECT COUNT(*) FROM body_facets WHERE system_address=?1 AND body_id=2
             AND facet IN ('discovery:tiny','discovery:rel_close_ring')",
                [address],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(count, 2);
        tx.commit().unwrap();

        let tx = conn.transaction().unwrap();
        tx.execute("DELETE FROM bodies WHERE system_address=?1 AND body_id=1", [address]).unwrap();
        refresh_dirty(&tx, &mut |_, _| {}).unwrap();
        let remaining: i64 = tx
            .query_row(
                "SELECT COUNT(*) FROM body_facets WHERE system_address=?1 AND facet GLOB 'discovery:rel_*'",
                [address],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(remaining, 0);
        tx.rollback().unwrap();
        let restored: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM body_facets WHERE system_address=?1 AND facet='discovery:rel_close_ring'",
                [address],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(restored, 1);

        // A damaged trigger is repaired and the historical relationship
        // facets are rebuilt from cached scans, preserving the A1 facet.
        let tx = conn.transaction().unwrap();
        tx.execute_batch("DROP TRIGGER discovery_dirty_update;").unwrap();
        ensure(&tx, false, &mut |_| {}).unwrap();
        let repaired: i64 = tx
            .query_row(
                "SELECT COUNT(*) FROM body_facets WHERE system_address=?1 AND body_id=2
                 AND facet IN ('discovery:tiny','discovery:rel_close_ring')",
                [address],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(repaired, 2);
        tx.commit().unwrap();

        // A v2 index may contain the old edge-proximity false positive.
        // Version migration must replace it even with no new journal scan.
        let tx = conn.transaction().unwrap();
        tx.execute("UPDATE settings SET value='2' WHERE key='discovery_relationship_version'", []).unwrap();
        tx.execute("INSERT INTO body_facets VALUES(?1,2,'discovery:rel_shepherd')", [address]).unwrap();
        ensure(&tx, false, &mut |_| {}).unwrap();
        let obsolete: i64 = tx
            .query_row(
                "SELECT COUNT(*) FROM body_facets WHERE system_address=?1 AND facet='discovery:rel_shepherd'",
                [address],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(obsolete, 0);
        let preserved: i64 = tx
            .query_row(
                "SELECT COUNT(*) FROM body_facets WHERE system_address=?1 AND body_id=2
                 AND facet IN ('discovery:tiny','discovery:rel_close_ring')",
                [address],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(preserved, 2);
        tx.commit().unwrap();
    }
}
