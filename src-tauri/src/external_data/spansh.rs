//! Spansh `GET /api/dump/{id64}` parsing and normalization into the journal
//! `Scan` vocabulary.
//!
//! Evidence (2026-12-13/15, `docs/development/issue-47-spansh-feasibility.md`
//! §4.1, §5.1, §5.2): the response is `{ "system": DumpSystem }`; every body
//! `id64` equals `(bodyId << 55) + system id64`; each unit factor below was
//! exact (to 10 significant figures) against the owner's journal Scans for
//! the same bodies; enum spellings below were paired against journal strings.
//! Enum inputs are restricted to the published `galaxy.schema.json` lists;
//! an unlisted value is reported as drift and leaves the field absent.

use serde_json::{json, Map, Value};

/// Journal `SemiMajorAxis` metres per Spansh AU.
pub const AU_METRES: f64 = 149_597_870_700.0;
/// Journal seconds per Spansh day (`orbitalPeriod`, `rotationalPeriod`).
pub const DAY_SECONDS: f64 = 86_400.0;
/// Journal metres per Spansh planet `radius` kilometre.
pub const KM_METRES: f64 = 1_000.0;
/// Elite's solar radius: journal star `Radius` metres per Spansh
/// `solarRadius` (exact on 11 stars; not the IAU 695,700 km).
pub const SOLAR_RADIUS_METRES: f64 = 695_500_000.0;
/// Journal `SurfaceGravity` m/s² per Spansh `gravity` g. Measured 9.807
/// exactly on 107 bodies; the CGPM 9.80665 would be wrong by 0.004 %.
pub const EARTH_GRAVITY: f64 = 9.807;
/// Journal `SurfacePressure` pascals per Spansh atmosphere.
pub const ATMOSPHERE_PASCALS: f64 = 101_325.0;
/// Bump when normalized output changes, so stored results can be re-derived.
pub const NORMALIZER_VERSION: u32 = 1;

/// Body ids are 9 bits: `id64 = (bodyId << 55) + systemAddress`.
const MAX_BODY_ID: u64 = 511;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExternalKind {
    Star,
    Planet,
    Barycentre,
}
impl ExternalKind {
    /// Same strings as the catalogue's `bodies.kind`.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Star => "Star",
            Self::Planet => "Planet",
            Self::Barycentre => "Barycentre",
        }
    }
}

/// One normalized external body. `scan` uses journal field names and SI
/// units; it never holds journal event metadata (`timestamp`, `event`, ...).
#[derive(Debug, Clone, PartialEq)]
pub struct ExternalBody {
    pub body_id: i64,
    /// Exact `(bodyId << 55) + systemAddress`, kept as an integer.
    pub id64: u64,
    pub name: String,
    pub kind: ExternalKind,
    pub scan: Map<String, Value>,
    /// Spansh `updateTime` when it is a valid UTC timestamp.
    pub source_updated_at: Option<String>,
    /// A mean anomaly was present without a usable sample epoch, so neither
    /// `MeanAnomaly` nor `MeanAnomalyTimestamp` was emitted.
    pub phase_without_epoch: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ExternalSystem {
    pub address: u64,
    pub name: String,
    /// Spansh system `date` when it is a valid UTC timestamp.
    pub source_updated_at: Option<String>,
    /// Light years, Elite galactic frame (same as journal `StarPos`).
    pub coords: Option<[f64; 3]>,
    /// Spansh `bodyCount`: stars and planets, not barycentres.
    pub body_count: Option<u32>,
    pub bodies: Vec<ExternalBody>,
    pub drift: Vec<Drift>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DriftKind {
    /// A key the schema does not define (ignored).
    UnknownField,
    /// A value outside the schema's enum or this normalizer's tables.
    UnrecognisedValue,
    /// Wrong type, non-finite or outside the schema range.
    InvalidValue,
    /// A body whose required identity is missing or inconsistent (skipped).
    InvalidBody,
}

/// Schema drift or invalid data found while parsing. Never fatal for the
/// whole system; the affected field or body is left out.
#[derive(Debug, Clone, PartialEq)]
pub struct Drift {
    pub body_id: Option<i64>,
    pub field: String,
    pub kind: DriftKind,
}

#[derive(Debug, Clone, PartialEq)]
pub enum ParseError {
    NotJson,
    MissingSystemObject,
    MissingField(&'static str),
    InvalidAddress,
    AddressMismatch { expected: u64, found: u64 },
}

const SYSTEM_KEYS: &[&str] = &[
    "id64",
    "name",
    "coords",
    "allegiance",
    "government",
    "primaryEconomy",
    "secondaryEconomy",
    "security",
    "population",
    "bodyCount",
    "date",
    "bodies",
    "stations",
    "controllingFaction",
    "factions",
    "powerState",
    "powerConflictProgress",
    "powers",
    "timestamps",
    "controllingPower",
    "powerStateControlProgress",
    "powerStateReinforcement",
    "powerStateUndermining",
    "thargoidWar",
];

const BODY_KEYS: &[&str] = &[
    "id64",
    "bodyId",
    "name",
    "orbitalPeriod",
    "semiMajorAxis",
    "orbitalEccentricity",
    "orbitalInclination",
    "argOfPeriapsis",
    "meanAnomaly",
    "ascendingNode",
    "timestamps",
    "stations",
    "updateTime",
    "type",
    "subType",
    "distanceToArrival",
    "mainStar",
    "age",
    "spectralClass",
    "luminosity",
    "absoluteMagnitude",
    "solarMasses",
    "solarRadius",
    "surfaceTemperature",
    "rotationalPeriod",
    "rotationalPeriodTidallyLocked",
    "axialTilt",
    "parents",
    "isLandable",
    "gravity",
    "earthMasses",
    "radius",
    "surfacePressure",
    "volcanismType",
    "atmosphereType",
    "atmosphereComposition",
    "solidComposition",
    "terraformingState",
    "materials",
    "signals",
    "reserveLevel",
    "rings",
    "belts",
];

/// Spansh planet `subType` → journal `PlanetClass` (schema: 18 values).
const PLANET_CLASSES: &[(&str, &str)] = &[
    ("Ammonia world", "Ammonia world"),
    ("Class I gas giant", "Sudarsky class I gas giant"),
    ("Class II gas giant", "Sudarsky class II gas giant"),
    ("Class III gas giant", "Sudarsky class III gas giant"),
    ("Class IV gas giant", "Sudarsky class IV gas giant"),
    ("Class V gas giant", "Sudarsky class V gas giant"),
    ("Earth-like world", "Earthlike body"),
    ("Gas giant with ammonia-based life", "Gas giant with ammonia based life"),
    ("Gas giant with water-based life", "Gas giant with water based life"),
    ("Helium gas giant", "Helium gas giant"),
    ("Helium-rich gas giant", "Helium rich gas giant"),
    ("High metal content world", "High metal content body"),
    ("Icy body", "Icy body"),
    ("Metal-rich body", "Metal rich body"),
    ("Rocky Ice world", "Rocky ice body"),
    ("Rocky body", "Rocky body"),
    ("Water giant", "Water giant"),
    ("Water world", "Water world"),
];

/// Spansh star `subType` → exact journal `StarType` code (schema: 43 values).
const STAR_TYPES: &[(&str, &str)] = &[
    ("A (Blue-White super giant) Star", "A_BlueWhiteSuperGiant"),
    ("A (Blue-White) Star", "A"),
    ("B (Blue-White super giant) Star", "B_BlueWhiteSuperGiant"),
    ("B (Blue-White) Star", "B"),
    ("Black Hole", "H"),
    ("C Star", "C"),
    ("CJ Star", "CJ"),
    ("CN Star", "CN"),
    ("F (White super giant) Star", "F_WhiteSuperGiant"),
    ("F (White) Star", "F"),
    ("G (White-Yellow super giant) Star", "G_WhiteSuperGiant"),
    ("G (White-Yellow) Star", "G"),
    ("Herbig Ae/Be Star", "AeBe"),
    ("K (Yellow-Orange giant) Star", "K_OrangeGiant"),
    ("K (Yellow-Orange) Star", "K"),
    ("L (Brown dwarf) Star", "L"),
    ("M (Red dwarf) Star", "M"),
    ("M (Red giant) Star", "M_RedGiant"),
    ("M (Red super giant) Star", "M_RedSuperGiant"),
    ("MS-type Star", "MS"),
    ("Neutron Star", "N"),
    ("O (Blue-White) Star", "O"),
    ("S-type Star", "S"),
    ("Supermassive Black Hole", "SupermassiveBlackHole"),
    ("T (Brown dwarf) Star", "T"),
    ("T Tauri Star", "TTS"),
    ("White Dwarf (D) Star", "D"),
    ("White Dwarf (DA) Star", "DA"),
    ("White Dwarf (DAB) Star", "DAB"),
    ("White Dwarf (DAV) Star", "DAV"),
    ("White Dwarf (DAZ) Star", "DAZ"),
    ("White Dwarf (DB) Star", "DB"),
    ("White Dwarf (DBV) Star", "DBV"),
    ("White Dwarf (DBZ) Star", "DBZ"),
    ("White Dwarf (DC) Star", "DC"),
    ("White Dwarf (DCV) Star", "DCV"),
    ("White Dwarf (DQ) Star", "DQ"),
    ("Wolf-Rayet C Star", "WC"),
    ("Wolf-Rayet N Star", "WN"),
    ("Wolf-Rayet NC Star", "WNC"),
    ("Wolf-Rayet O Star", "WO"),
    ("Wolf-Rayet Star", "W"),
    ("Y (Brown dwarf) Star", "Y"),
];

/// Schema `Luminosity` (identical spelling in journals).
const LUMINOSITY: &[&str] = &[
    "I", "II", "III", "IIIa", "IIIab", "IIIb", "IIa", "IIab", "IIb", "IV", "IVa", "IVab", "IVb", "Ia", "Ia0", "Iab",
    "Ib", "O", "V", "VI", "VII", "Va", "Vab", "Vb", "Vz",
];

/// Schema `VolcanismType`. Journal form: lower case + " volcanism", and
/// "No volcanism" is the journal's empty string (paired on 10 values).
const VOLCANISM: &[&str] = &[
    "Carbon Dioxide Geysers",
    "Major Carbon Dioxide Geysers",
    "Major Metallic Magma",
    "Major Rocky Magma",
    "Major Silicate Vapour Geysers",
    "Major Water Geysers",
    "Major Water Magma",
    "Metallic Magma",
    "Minor Ammonia Magma",
    "Minor Carbon Dioxide Geysers",
    "Minor Metallic Magma",
    "Minor Methane Magma",
    "Minor Nitrogen Magma",
    "Minor Rocky Magma",
    "Minor Silicate Vapour Geysers",
    "Minor Water Geysers",
    "Minor Water Magma",
    "No volcanism",
    "Rocky Magma",
    "Silicate Vapour Geysers",
    "Water Geysers",
    "Water Magma",
];

/// Schema `AtmosphereType` (78 non-null values).
const ATMOSPHERES: &[&str] = &[
    "Ammonia",
    "Ammonia and Oxygen",
    "Ammonia-rich",
    "Argon",
    "Argon-rich",
    "Carbon dioxide",
    "Carbon dioxide-rich",
    "Helium",
    "Hot Argon",
    "Hot Argon-rich",
    "Hot Carbon dioxide",
    "Hot Carbon dioxide-rich",
    "Hot Metallic vapour",
    "Hot Silicate vapour",
    "Hot Sulphur dioxide",
    "Hot Water",
    "Hot Water-rich",
    "Hot thick Ammonia",
    "Hot thick Ammonia-rich",
    "Hot thick Argon",
    "Hot thick Argon-rich",
    "Hot thick Carbon dioxide",
    "Hot thick Carbon dioxide-rich",
    "Hot thick Metallic vapour",
    "Hot thick Methane",
    "Hot thick Methane-rich",
    "Hot thick Nitrogen",
    "Hot thick Silicate vapour",
    "Hot thick Sulphur dioxide",
    "Hot thick Water",
    "Hot thick Water-rich",
    "Hot thin Carbon dioxide",
    "Hot thin Metallic vapour",
    "Hot thin Silicate vapour",
    "Hot thin Sulphur dioxide",
    "Methane",
    "Methane-rich",
    "Neon-rich",
    "Nitrogen",
    "No atmosphere",
    "Oxygen",
    "Suitable for water-based life",
    "Sulphur dioxide",
    "Thick Ammonia",
    "Thick Ammonia and Oxygen",
    "Thick Ammonia-rich",
    "Thick Argon",
    "Thick Argon-rich",
    "Thick Carbon dioxide",
    "Thick Carbon dioxide-rich",
    "Thick Helium",
    "Thick Methane",
    "Thick Methane-rich",
    "Thick Nitrogen",
    "Thick No atmosphere",
    "Thick Suitable for water-based life",
    "Thick Sulphur dioxide",
    "Thick Water",
    "Thick Water-rich",
    "Thin Ammonia",
    "Thin Ammonia and Oxygen",
    "Thin Ammonia-rich",
    "Thin Argon",
    "Thin Argon-rich",
    "Thin Carbon dioxide",
    "Thin Carbon dioxide-rich",
    "Thin Helium",
    "Thin Methane",
    "Thin Methane-rich",
    "Thin Neon",
    "Thin Neon-rich",
    "Thin Nitrogen",
    "Thin Oxygen",
    "Thin Sulphur dioxide",
    "Thin Water",
    "Thin Water-rich",
    "Water",
    "Water-rich",
];

/// Atmosphere base → (journal `AtmosphereType`, journal description base).
/// A `None` description means the journal's text for that family is not
/// regular (Ammonia-and-Oxygen worlds record "thick  atmosphere" with a
/// blank gas; Earth-like text was never paired), so only the type is set.
const ATMOSPHERE_BASES: &[(&str, &str, Option<&str>)] = &[
    ("Ammonia and Oxygen", "AmmoniaOxygen", None),
    ("Suitable for water-based life", "EarthLike", None),
    ("Ammonia-rich", "AmmoniaRich", Some("ammonia rich")),
    ("Ammonia", "Ammonia", Some("ammonia")),
    ("Argon-rich", "ArgonRich", Some("argon rich")),
    ("Argon", "Argon", Some("argon")),
    ("Carbon dioxide-rich", "CarbonDioxideRich", Some("carbon dioxide rich")),
    ("Carbon dioxide", "CarbonDioxide", Some("carbon dioxide")),
    ("Helium", "Helium", Some("helium")),
    ("Metallic vapour", "MetallicVapour", Some("metallic vapour")),
    ("Methane-rich", "MethaneRich", Some("methane rich")),
    ("Methane", "Methane", Some("methane")),
    ("Neon-rich", "NeonRich", Some("neon rich")),
    ("Neon", "Neon", Some("neon")),
    ("Nitrogen", "Nitrogen", Some("nitrogen")),
    ("Oxygen", "Oxygen", Some("oxygen")),
    ("Silicate vapour", "SilicateVapour", Some("silicate vapour")),
    // The journal spells the description "sulfur" but the type "Sulphur".
    ("Sulphur dioxide", "SulphurDioxide", Some("sulfur dioxide")),
    ("Water-rich", "WaterRich", Some("water rich")),
    ("Water", "Water", Some("water")),
];

/// Schema `BodyTerraformingState` → journal `TerraformState`.
const TERRAFORM: &[(&str, &str)] = &[
    ("Not terraformable", ""),
    ("Terraformable", "Terraformable"),
    ("Terraformed", "Terraformed"),
    ("Terraforming", "Terraforming"),
];
/// Schema `ReserveLevel` → journal `ReserveLevel`.
const RESERVES: &[(&str, &str)] = &[
    ("Common", "CommonResources"),
    ("Depleted", "DepletedResources"),
    ("Low", "LowResources"),
    ("Major", "MajorResources"),
    ("Pristine", "PristineResources"),
];
/// Ring/belt `type` → journal `RingClass` (the journal misspells Metalic).
const RING_CLASSES: &[(&str, &str)] = &[
    ("Icy", "eRingClass_Icy"),
    ("Metal Rich", "eRingClass_MetalRich"),
    ("Metallic", "eRingClass_Metalic"),
    ("Rocky", "eRingClass_Rocky"),
];

fn lookup(table: &[(&'static str, &'static str)], key: &str) -> Option<&'static str> {
    table.iter().find(|(k, _)| *k == key).map(|(_, v)| *v)
}

/// Parse one `/api/dump/{id64}` response for the system the caller asked
/// for. The whole response is rejected only when the system identity is
/// unusable; body and field problems become [`Drift`].
pub fn parse_dump_response(raw: &str, expected_address: u64) -> Result<ExternalSystem, ParseError> {
    let root: Value = serde_json::from_str(raw).map_err(|_| ParseError::NotJson)?;
    let system = root.get("system").and_then(Value::as_object).ok_or(ParseError::MissingSystemObject)?;
    let address = system.get("id64").ok_or(ParseError::MissingField("id64"))?;
    // `as_u64` is exact for JSON integers and refuses floats and negatives.
    let address = address.as_u64().ok_or(ParseError::InvalidAddress)?;
    if address != expected_address {
        return Err(ParseError::AddressMismatch { expected: expected_address, found: address });
    }
    let name = system.get("name").and_then(Value::as_str).ok_or(ParseError::MissingField("name"))?.to_owned();
    let bodies = system.get("bodies").and_then(Value::as_array).ok_or(ParseError::MissingField("bodies"))?;

    let mut drift = Vec::new();
    for key in system.keys() {
        if !SYSTEM_KEYS.contains(&key.as_str()) {
            drift.push(Drift { body_id: None, field: key.clone(), kind: DriftKind::UnknownField });
        }
    }
    let source_updated_at = system.get("date").and_then(Value::as_str).and_then(utc);
    let coords = system.get("coords").and_then(|c| {
        let axis = |k| c.get(k).and_then(Value::as_f64).filter(|v| v.is_finite());
        Some([axis("x")?, axis("y")?, axis("z")?])
    });
    if system.get("coords").is_some() && coords.is_none() {
        drift.push(Drift { body_id: None, field: "coords".into(), kind: DriftKind::InvalidValue });
    }
    let body_count = system.get("bodyCount").and_then(Value::as_u64).and_then(|n| u32::try_from(n).ok());

    let mut out = Vec::with_capacity(bodies.len());
    let mut seen = std::collections::BTreeSet::new();
    for body in bodies {
        if let Some(parsed) = normalize_body(address, body, &mut drift) {
            if seen.insert(parsed.body_id) {
                out.push(parsed);
            } else {
                // Two records claim one BodyID: neither can be trusted.
                drift.push(Drift {
                    body_id: Some(parsed.body_id),
                    field: "bodyId".into(),
                    kind: DriftKind::InvalidBody,
                });
                out.retain(|b: &ExternalBody| b.body_id != parsed.body_id);
            }
        }
    }
    Ok(ExternalSystem { address, name, source_updated_at, coords, body_count, bodies: out, drift })
}

/// The original UTC string when the journal importer would accept it. The
/// catalogue stores journal timestamps verbatim, so external ones are kept
/// verbatim too and compared only in normalized form.
fn utc(raw: &str) -> Option<String> {
    crate::catalog::normalized_journal_utc(raw).map(|_| raw.to_owned())
}

/// Field reader that records invalid values as drift. `null` and absence
/// both mean "not available" and are not drift.
struct Reader<'a> {
    body: &'a Map<String, Value>,
    body_id: i64,
    drift: &'a mut Vec<Drift>,
}
impl Reader<'_> {
    fn flag(&mut self, field: &str, kind: DriftKind) {
        self.drift.push(Drift { body_id: Some(self.body_id), field: field.into(), kind });
    }
    fn present(&self, key: &str) -> Option<&Value> {
        self.body.get(key).filter(|v| !v.is_null())
    }
    /// A finite number within `[min, max]`.
    fn number(&mut self, key: &str, min: f64, max: f64) -> Option<f64> {
        let value = self.present(key)?;
        match value.as_f64() {
            Some(v) if v.is_finite() && v >= min && v <= max => Some(v),
            _ => {
                self.flag(key, DriftKind::InvalidValue);
                None
            }
        }
    }
    fn boolean(&mut self, key: &str) -> Option<bool> {
        let value = self.present(key)?;
        let parsed = value.as_bool();
        if parsed.is_none() {
            self.flag(key, DriftKind::InvalidValue);
        }
        parsed
    }
    fn text(&mut self, key: &str) -> Option<&str> {
        let value = self.body.get(key).filter(|v| !v.is_null())?;
        match value.as_str() {
            Some(s) => Some(s),
            None => {
                self.drift.push(Drift {
                    body_id: Some(self.body_id),
                    field: key.into(),
                    kind: DriftKind::InvalidValue,
                });
                None
            }
        }
    }
    /// An enum value mapped through `table`; unlisted values are drift.
    fn mapped(&mut self, key: &str, table: &[(&'static str, &'static str)]) -> Option<&'static str> {
        let raw = self.text(key)?.to_owned();
        let mapped = lookup(table, &raw);
        if mapped.is_none() {
            self.flag(key, DriftKind::UnrecognisedValue);
        }
        mapped
    }
}

const ANY: f64 = f64::INFINITY;

fn normalize_body(system: u64, raw: &Value, drift: &mut Vec<Drift>) -> Option<ExternalBody> {
    let invalid = |drift: &mut Vec<Drift>, body_id: Option<i64>, field: &str| {
        drift.push(Drift { body_id, field: field.into(), kind: DriftKind::InvalidBody });
        None
    };
    let Some(body) = raw.as_object() else {
        return invalid(drift, None, "bodies[]");
    };
    let Some(body_id) = body.get("bodyId").and_then(Value::as_u64).filter(|id| *id <= MAX_BODY_ID) else {
        return invalid(drift, None, "bodyId");
    };
    let id = body_id as i64;
    // The identity formula holds for every body of every sample; a record
    // that breaks it belongs to another system or is corrupt.
    let expected = (body_id << 55).checked_add(system);
    let Some(id64) = body.get("id64").and_then(Value::as_u64).filter(|v| Some(*v) == expected) else {
        return invalid(drift, Some(id), "id64");
    };
    let Some(name) = body.get("name").and_then(Value::as_str).filter(|n| !n.trim().is_empty()) else {
        return invalid(drift, Some(id), "name");
    };
    let kind = match body.get("type").and_then(Value::as_str) {
        Some("Star") => ExternalKind::Star,
        Some("Planet") => ExternalKind::Planet,
        Some("Barycentre") => ExternalKind::Barycentre,
        _ => return invalid(drift, Some(id), "type"),
    };
    for key in body.keys() {
        if !BODY_KEYS.contains(&key.as_str()) {
            drift.push(Drift { body_id: Some(id), field: key.clone(), kind: DriftKind::UnknownField });
        }
    }

    let mut r = Reader { body, body_id: id, drift };
    let mut scan = Map::new();
    let source_updated_at = r.present("updateTime").and_then(Value::as_str).and_then(utc);

    // Orbit (all kinds). Sign conventions equal the journal's (verified).
    if let Some(v) = r.number("semiMajorAxis", 0.0, ANY) {
        scan.insert("SemiMajorAxis".into(), json!(v * AU_METRES));
    }
    if let Some(v) = r.number("orbitalEccentricity", 0.0, 1.0) {
        scan.insert("Eccentricity".into(), json!(v));
    }
    if let Some(v) = r.number("orbitalInclination", -180.0, 180.0) {
        scan.insert("OrbitalInclination".into(), json!(v));
    }
    if let Some(v) = r.number("argOfPeriapsis", 0.0, 360.0) {
        scan.insert("Periapsis".into(), json!(v));
    }
    if let Some(v) = r.number("ascendingNode", -180.0, 180.0) {
        scan.insert("AscendingNode".into(), json!(v));
    }
    if let Some(v) = r.number("orbitalPeriod", -ANY, ANY) {
        scan.insert("OrbitalPeriod".into(), json!(v * DAY_SECONDS));
    }
    // Phase: the angle and its own sample time travel together or not at all.
    // `timestamps.meanAnomaly` is the originating Scan's timestamp (§5.2);
    // `updateTime` is never a substitute.
    let mut phase_without_epoch = false;
    if let Some(mean) = r.number("meanAnomaly", 0.0, 360.0) {
        let epoch = body.get("timestamps").and_then(|t| t.get("meanAnomaly")).and_then(Value::as_str).and_then(utc);
        match epoch {
            Some(epoch) => {
                scan.insert("MeanAnomaly".into(), json!(mean));
                scan.insert("MeanAnomalyTimestamp".into(), Value::String(epoch));
            }
            None => phase_without_epoch = true,
        }
    }
    if let Some(parents) = r.present("parents").cloned() {
        match normalize_parents(&parents) {
            Some(p) => {
                scan.insert("Parents".into(), p);
            }
            None => r.flag("parents", DriftKind::InvalidValue),
        }
    }

    if kind != ExternalKind::Barycentre {
        if let Some(v) = r.number("distanceToArrival", 0.0, ANY) {
            scan.insert("DistanceFromArrivalLS".into(), json!(v));
        }
        if let Some(v) = r.number("surfaceTemperature", 0.0, ANY) {
            scan.insert("SurfaceTemperature".into(), json!(v));
        }
        if let Some(v) = r.number("rotationalPeriod", -ANY, ANY) {
            scan.insert("RotationPeriod".into(), json!(v * DAY_SECONDS));
        }
        if let Some(v) = r.number("axialTilt", -ANY, ANY) {
            scan.insert("AxialTilt".into(), json!(v)); // radians in both
        }
        if let Some(rings) = normalize_rings(&mut r) {
            scan.insert("Rings".into(), rings);
        }
    }

    match kind {
        ExternalKind::Star => normalize_star(&mut r, &mut scan),
        ExternalKind::Planet => normalize_planet(&mut r, &mut scan),
        ExternalKind::Barycentre => {}
    }

    Some(ExternalBody { body_id: id, id64, name: name.to_owned(), kind, scan, source_updated_at, phase_without_epoch })
}

fn normalize_star(r: &mut Reader<'_>, scan: &mut Map<String, Value>) {
    let star_type = r.mapped("subType", STAR_TYPES);
    if let Some(code) = star_type {
        scan.insert("StarType".into(), json!(code));
    }
    // "F8" → 8, "DA4" → 4, "N0" → 0. Only a single trailing digit counts.
    if let Some(raw) = r.text("spectralClass").map(str::to_owned) {
        let digits: String = raw.chars().rev().take_while(char::is_ascii_digit).collect();
        match digits.parse::<u8>() {
            Ok(d) if digits.len() == 1 && raw.len() > 1 => {
                scan.insert("Subclass".into(), json!(d));
            }
            _ => r.flag("spectralClass", DriftKind::UnrecognisedValue),
        }
    }
    if let Some(raw) = r.text("luminosity").map(str::to_owned) {
        if LUMINOSITY.contains(&raw.as_str()) {
            scan.insert("Luminosity".into(), json!(raw));
        } else {
            r.flag("luminosity", DriftKind::UnrecognisedValue);
        }
    }
    if let Some(v) = r.number("solarMasses", 0.0, ANY) {
        scan.insert("StellarMass".into(), json!(v));
    }
    if let Some(v) = r.number("solarRadius", 0.0, ANY) {
        scan.insert("Radius".into(), json!(v * SOLAR_RADIUS_METRES));
    }
    if let Some(v) = r.number("absoluteMagnitude", -ANY, ANY) {
        scan.insert("AbsoluteMagnitude".into(), json!(v));
    }
    if let Some(value) = r.present("age") {
        match value.as_u64() {
            Some(age) => {
                scan.insert("Age_MY".into(), json!(age));
            }
            None => r.flag("age", DriftKind::InvalidValue),
        }
    }
    // `rotationalPeriodTidallyLocked` is ignored for stars: Spansh writes
    // `false` where the journal Scan has no TidalLock at all (7 stars).
}

fn normalize_planet(r: &mut Reader<'_>, scan: &mut Map<String, Value>) {
    if let Some(class) = r.mapped("subType", PLANET_CLASSES) {
        scan.insert("PlanetClass".into(), json!(class));
    }
    if let Some(v) = r.number("radius", 0.0, ANY) {
        scan.insert("Radius".into(), json!(v * KM_METRES));
    }
    if let Some(v) = r.number("earthMasses", 0.0, ANY) {
        scan.insert("MassEM".into(), json!(v));
    }
    if let Some(v) = r.number("gravity", 0.0, ANY) {
        scan.insert("SurfaceGravity".into(), json!(v * EARTH_GRAVITY));
    }
    if let Some(v) = r.number("surfacePressure", 0.0, ANY) {
        scan.insert("SurfacePressure".into(), json!(v * ATMOSPHERE_PASCALS));
    }
    if let Some(v) = r.boolean("isLandable") {
        scan.insert("Landable".into(), json!(v));
    }
    if let Some(v) = r.boolean("rotationalPeriodTidallyLocked") {
        scan.insert("TidalLock".into(), json!(v));
    }
    if let Some(raw) = r.text("volcanismType").map(str::to_owned) {
        if !VOLCANISM.contains(&raw.as_str()) {
            r.flag("volcanismType", DriftKind::UnrecognisedValue);
        } else if raw == "No volcanism" {
            scan.insert("Volcanism".into(), json!(""));
        } else {
            scan.insert("Volcanism".into(), json!(format!("{} volcanism", raw.to_lowercase())));
        }
    }
    // A Spansh `null` atmosphere is NOT "no atmosphere": samples show null
    // both for airless worlds and for worlds whose atmosphere Spansh lost.
    if let Some(raw) = r.text("atmosphereType").map(str::to_owned) {
        match atmosphere(&raw) {
            Some((kind, description)) => {
                scan.insert("AtmosphereType".into(), json!(kind));
                if let Some(text) = description {
                    scan.insert("Atmosphere".into(), json!(text));
                }
            }
            None => r.flag("atmosphereType", DriftKind::UnrecognisedValue),
        }
    }
    if let Some(list) = percent_list(r, "atmosphereComposition", gas_name) {
        scan.insert("AtmosphereComposition".into(), list);
    }
    if let Some(list) = percent_list(r, "materials", |s| Some(s.to_lowercase())) {
        scan.insert("Materials".into(), list);
    }
    if let Some(value) = r.present("solidComposition").cloned() {
        // Spansh percent → journal fraction of 1.
        let parts = value.as_object().and_then(|o| {
            let mut out = Map::new();
            for (k, v) in o {
                if !matches!(k.as_str(), "Ice" | "Rock" | "Metal") {
                    return None;
                }
                let pct = v.as_f64().filter(|p| p.is_finite() && (0.0..=100.0).contains(p))?;
                out.insert(k.clone(), json!(pct / 100.0));
            }
            Some(out)
        });
        match parts {
            Some(p) if !p.is_empty() => {
                scan.insert("Composition".into(), Value::Object(p));
            }
            _ => r.flag("solidComposition", DriftKind::InvalidValue),
        }
    }
    if let Some(state) = r.mapped("terraformingState", TERRAFORM) {
        scan.insert("TerraformState".into(), json!(state));
    }
    if let Some(level) = r.mapped("reserveLevel", RESERVES) {
        scan.insert("ReserveLevel".into(), json!(level));
    }
}

/// Journal `AtmosphereType` and, where its spelling is regular, the journal
/// `Atmosphere` description. `None` for values outside the schema list.
fn atmosphere(raw: &str) -> Option<(&'static str, Option<String>)> {
    if !ATMOSPHERES.contains(&raw) {
        return None;
    }
    if raw == "No atmosphere" {
        return Some(("None", Some(String::new())));
    }
    let (prefix, base) = ["Hot thick ", "Hot thin ", "Hot ", "Thick ", "Thin "]
        .iter()
        .find_map(|p| raw.strip_prefix(p).map(|rest| (p.to_lowercase(), rest)))
        .unwrap_or((String::new(), raw));
    // "Thick No atmosphere" is in the schema but has no meaningful mapping.
    let (_, kind, description) = ATMOSPHERE_BASES.iter().find(|(b, _, _)| *b == base)?;
    Some((kind, description.map(|d| format!("{prefix}{d} atmosphere"))))
}

/// Spansh gas name → journal `AtmosphereComposition` name: words joined in
/// title case ("Sulphur dioxide" → "SulphurDioxide"; paired on 13 gases).
fn gas_name(raw: &str) -> Option<String> {
    let mut out = String::new();
    for word in raw.split_whitespace() {
        let mut chars = word.chars();
        let first = chars.next()?;
        out.extend(first.to_uppercase());
        out.push_str(chars.as_str());
    }
    (!out.is_empty()).then_some(out)
}

/// A `{name: percent}` map → journal `[{Name, Percent}]`, largest first.
fn percent_list(r: &mut Reader<'_>, key: &str, rename: impl Fn(&str) -> Option<String>) -> Option<Value> {
    let value = r.present(key)?.clone();
    let list = value.as_object().and_then(|o| {
        let mut rows = Vec::with_capacity(o.len());
        for (k, v) in o {
            let pct = v.as_f64().filter(|p| p.is_finite() && (0.0..=100.0).contains(p))?;
            rows.push((rename(k)?, pct));
        }
        rows.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        Some(rows)
    });
    match list {
        Some(rows) if !rows.is_empty() => {
            Some(Value::Array(rows.into_iter().map(|(n, p)| json!({"Name": n, "Percent": p})).collect()))
        }
        _ => {
            r.flag(key, DriftKind::InvalidValue);
            None
        }
    }
}

/// Spansh `parents` already use the journal shape (`[{"Null":0}]`, paired
/// on every sample body); accept only one-key objects with integer ids.
fn normalize_parents(value: &Value) -> Option<Value> {
    let list = value.as_array()?;
    for entry in list {
        let o = entry.as_object()?;
        let (kind, id) = o.iter().next()?;
        if o.len() != 1 || !matches!(kind.as_str(), "Null" | "Star" | "Planet" | "Ring") {
            return None;
        }
        id.as_u64().filter(|id| *id <= MAX_BODY_ID)?;
    }
    Some(value.clone())
}

/// Spansh `rings` then `belts` → journal `Rings` (the journal lists belts
/// in `Rings` too). One invalid entry drops the whole list: a partial ring
/// system would misrepresent the body.
fn normalize_rings(r: &mut Reader<'_>) -> Option<Value> {
    let mut out = Vec::new();
    let mut any = false;
    for key in ["rings", "belts"] {
        let Some(list) = r.present(key).cloned() else { continue };
        any = true;
        let parsed = list.as_array().and_then(|items| {
            items
                .iter()
                .map(|ring| {
                    let o = ring.as_object()?;
                    let name = o.get("name")?.as_str()?;
                    let class = lookup(RING_CLASSES, o.get("type")?.as_str()?)?;
                    let num = |k: &str| o.get(k)?.as_f64().filter(|v| v.is_finite() && *v >= 0.0);
                    let (mass, inner, outer) = (num("mass")?, num("innerRadius")?, num("outerRadius")?);
                    (outer >= inner).then(|| {
                        json!({"Name": name, "RingClass": class, "MassMT": mass, "InnerRad": inner, "OuterRad": outer})
                    })
                })
                .collect::<Option<Vec<_>>>()
        });
        match parsed {
            Some(rows) => out.extend(rows),
            None => {
                r.flag(key, DriftKind::InvalidValue);
                return None;
            }
        }
    }
    (any && !out.is_empty()).then_some(Value::Array(out))
}

#[cfg(test)]
mod tests {
    use super::*;

    const SYSTEM: u64 = 9_370_295_291;

    fn id64(body_id: u64, system: u64) -> u64 {
        (body_id << 55) + system
    }

    /// Raw JSON text so integer ids are written exactly (no f64 detour).
    fn response(system: u64, bodies: &str) -> String {
        format!(
            r#"{{"system":{{"id64":{system},"name":"Test System","coords":{{"x":1.5,"y":-2.0,"z":3.25}},
            "date":"2026-12-09T22:50:33Z","bodyCount":2,"stations":[],"factions":[],"bodies":[{bodies}]}}}}"#
        )
    }

    fn planet(body_id: u64, extra: &str) -> String {
        format!(
            r#"{{"id64":{},"bodyId":{body_id},"name":"Test System {body_id}","type":"Planet",
            "updateTime":"2026-12-09T22:47:00Z","stations":[]{extra}}}"#,
            id64(body_id, SYSTEM)
        )
    }

    fn parse(bodies: &str) -> ExternalSystem {
        parse_dump_response(&response(SYSTEM, bodies), SYSTEM).expect("parses")
    }

    #[test]
    fn rejects_unusable_system_identity() {
        assert_eq!(parse_dump_response("not json", SYSTEM), Err(ParseError::NotJson));
        assert_eq!(parse_dump_response(r#"[{"id64":1}]"#, SYSTEM), Err(ParseError::MissingSystemObject));
        assert_eq!(
            parse_dump_response(&response(SYSTEM + 1, ""), SYSTEM),
            Err(ParseError::AddressMismatch { expected: SYSTEM, found: SYSTEM + 1 })
        );
        let float_id = r#"{"system":{"id64":9370295291.0,"name":"x","bodies":[]}}"#;
        assert_eq!(parse_dump_response(float_id, SYSTEM), Err(ParseError::InvalidAddress));
        let no_bodies = r#"{"system":{"id64":9370295291,"name":"x"}}"#;
        assert_eq!(parse_dump_response(no_bodies, SYSTEM), Err(ParseError::MissingField("bodies")));
    }

    #[test]
    fn keeps_exact_ids_above_two_to_the_53() {
        let big_system: u64 = 9_007_199_254_740_995; // 2^53 + 3
        let body = id64(511, big_system); // ≈ 1.8e19, near u64::MAX
        let raw = format!(
            r#"{{"system":{{"id64":{big_system},"name":"Big","bodies":[
            {{"id64":{body},"bodyId":511,"name":"Big 1","type":"Planet","updateTime":"2026-01-01T00:00:00Z"}}]}}}}"#
        );
        let s = parse_dump_response(&raw, big_system).unwrap();
        assert_eq!(s.address, big_system);
        assert_eq!(s.bodies[0].id64, body);
        assert_eq!(s.bodies[0].body_id, 511);
        // A value one off (what f64 rounding would produce) breaks identity.
        let off = raw.replace(&body.to_string(), &(body - 1).to_string());
        let s = parse_dump_response(&off, big_system).unwrap();
        assert!(s.bodies.is_empty());
        assert_eq!(s.drift[0], Drift { body_id: Some(511), field: "id64".into(), kind: DriftKind::InvalidBody });
    }

    #[test]
    fn system_fields_and_unknown_keys() {
        let raw = response(SYSTEM, "").replace(r#""stations":[]"#, r#""stations":[],"futureField":1"#);
        let s = parse_dump_response(&raw, SYSTEM).unwrap();
        assert_eq!(s.name, "Test System");
        assert_eq!(s.coords, Some([1.5, -2.0, 3.25]));
        assert_eq!(s.body_count, Some(2));
        assert_eq!(s.source_updated_at.as_deref(), Some("2026-12-09T22:50:33Z"));
        assert_eq!(s.drift, vec![Drift { body_id: None, field: "futureField".into(), kind: DriftKind::UnknownField }]);
    }

    #[test]
    fn converts_planet_units_with_measured_constants() {
        let s = parse(&planet(
            3,
            r#","semiMajorAxis":2.0,"orbitalPeriod":10.0,"orbitalEccentricity":0.1,"orbitalInclination":-5.5,
            "argOfPeriapsis":350.0,"ascendingNode":-170.0,"radius":3000.5,"earthMasses":0.25,"gravity":0.5,
            "surfacePressure":2.0,"rotationalPeriod":1.5,"axialTilt":-0.3,"surfaceTemperature":180.0,
            "distanceToArrival":12.5,"isLandable":true,"rotationalPeriodTidallyLocked":false,
            "subType":"High metal content world","parents":[{"Planet":1},{"Null":0}]"#,
        ));
        let scan = &s.bodies[0].scan;
        assert_eq!(scan["SemiMajorAxis"], json!(2.0 * 149_597_870_700.0));
        assert_eq!(scan["OrbitalPeriod"], json!(864_000.0));
        assert_eq!(scan["Eccentricity"], json!(0.1));
        assert_eq!(scan["OrbitalInclination"], json!(-5.5));
        assert_eq!(scan["Periapsis"], json!(350.0));
        assert_eq!(scan["AscendingNode"], json!(-170.0));
        assert_eq!(scan["Radius"], json!(3_000_500.0));
        assert_eq!(scan["MassEM"], json!(0.25));
        assert_eq!(scan["SurfaceGravity"], json!(0.5 * 9.807));
        assert_eq!(scan["SurfacePressure"], json!(202_650.0));
        assert_eq!(scan["RotationPeriod"], json!(129_600.0));
        assert_eq!(scan["AxialTilt"], json!(-0.3));
        assert_eq!(scan["SurfaceTemperature"], json!(180.0));
        assert_eq!(scan["DistanceFromArrivalLS"], json!(12.5));
        assert_eq!(scan["Landable"], json!(true));
        assert_eq!(scan["TidalLock"], json!(false));
        assert_eq!(scan["PlanetClass"], json!("High metal content body"));
        assert_eq!(scan["Parents"], json!([{"Planet":1},{"Null":0}]));
        assert!(!scan.contains_key("MeanAnomaly"));
        assert!(s.drift.is_empty(), "{:?}", s.drift);
    }

    #[test]
    fn converts_star_fields() {
        let star = format!(
            r#"{{"id64":{},"bodyId":0,"name":"Test System A","type":"Star","updateTime":"2026-12-09T22:46:15Z",
            "subType":"White Dwarf (DA) Star","spectralClass":"DA4","luminosity":"VII","solarMasses":0.6,
            "solarRadius":0.0125,"absoluteMagnitude":11.2,"age":1200,"surfaceTemperature":14000.0,
            "rotationalPeriodTidallyLocked":false,"mainStar":true,
            "belts":[{{"name":"Test System A A Belt","type":"Metallic","mass":1.0e12,"innerRadius":1.0e9,"outerRadius":2.0e9}}]}}"#,
            id64(0, SYSTEM)
        );
        let s = parse(&star);
        let scan = &s.bodies[0].scan;
        assert_eq!(s.bodies[0].kind, ExternalKind::Star);
        assert_eq!(scan["StarType"], json!("DA"));
        assert_eq!(scan["Subclass"], json!(4));
        assert_eq!(scan["Luminosity"], json!("VII"));
        assert_eq!(scan["StellarMass"], json!(0.6));
        assert_eq!(scan["Radius"], json!(0.0125 * 695_500_000.0));
        assert_eq!(scan["Age_MY"], json!(1200));
        assert!(!scan.contains_key("TidalLock"), "Spansh writes a default false for stars");
        assert_eq!(scan["Rings"][0]["RingClass"], json!("eRingClass_Metalic"));
        assert_eq!(scan["Rings"][0]["InnerRad"], json!(1.0e9));
    }

    #[test]
    fn phase_needs_its_own_epoch() {
        let paired =
            parse(&planet(1, r#","meanAnomaly":12.5,"timestamps":{"meanAnomaly":"2026-12-09T22:46:50Z"}"#)).bodies;
        assert_eq!(paired[0].scan["MeanAnomaly"], json!(12.5));
        assert_eq!(paired[0].scan["MeanAnomalyTimestamp"], json!("2026-12-09T22:46:50Z"));
        assert!(!paired[0].phase_without_epoch);
        // updateTime is present but must never stand in for the epoch.
        for extra in [
            r#","meanAnomaly":12.5"#,
            r#","meanAnomaly":12.5,"timestamps":{"distanceToArrival":"2026-12-09T22:46:50Z"}"#,
            r#","meanAnomaly":12.5,"timestamps":{"meanAnomaly":"yesterday"}"#,
        ] {
            let b = &parse(&planet(1, extra)).bodies[0];
            assert!(!b.scan.contains_key("MeanAnomaly") && !b.scan.contains_key("MeanAnomalyTimestamp"));
            assert!(b.phase_without_epoch);
        }
    }

    #[test]
    fn atmosphere_null_is_unknown_and_names_follow_journal() {
        let b = &parse(&planet(1, r#","atmosphereType":null,"volcanismType":null"#)).bodies[0];
        assert!(!b.scan.contains_key("AtmosphereType") && !b.scan.contains_key("Atmosphere"));
        assert!(!b.scan.contains_key("Volcanism"));
        let cases = [
            ("No atmosphere", "None", Some("")),
            ("Hot thick Silicate vapour", "SilicateVapour", Some("hot thick silicate vapour atmosphere")),
            ("Sulphur dioxide", "SulphurDioxide", Some("sulfur dioxide atmosphere")),
            ("Thin Carbon dioxide-rich", "CarbonDioxideRich", Some("thin carbon dioxide rich atmosphere")),
            ("Thick Ammonia and Oxygen", "AmmoniaOxygen", None),
            ("Suitable for water-based life", "EarthLike", None),
        ];
        for (raw, kind, text) in cases {
            let b = &parse(&planet(1, &format!(r#","atmosphereType":"{raw}""#))).bodies[0];
            assert_eq!(b.scan["AtmosphereType"], json!(kind), "{raw}");
            assert_eq!(b.scan.get("Atmosphere").and_then(Value::as_str), text, "{raw}");
        }
        for raw in ["Thick No atmosphere", "Plasma", "thin methane"] {
            let s = parse(&planet(1, &format!(r#","atmosphereType":"{raw}""#)));
            assert!(!s.bodies[0].scan.contains_key("AtmosphereType"), "{raw}");
            assert_eq!(s.drift[0].kind, DriftKind::UnrecognisedValue);
        }
    }

    #[test]
    fn enum_fields_map_or_drift() {
        let s = parse(&planet(
            1,
            r#","volcanismType":"Major Silicate Vapour Geysers","terraformingState":"Not terraformable",
            "reserveLevel":"Pristine","subType":"Rocky Ice world""#,
        ));
        let scan = &s.bodies[0].scan;
        assert_eq!(scan["Volcanism"], json!("major silicate vapour geysers volcanism"));
        assert_eq!(scan["TerraformState"], json!(""));
        assert_eq!(scan["ReserveLevel"], json!("PristineResources"));
        assert_eq!(scan["PlanetClass"], json!("Rocky ice body"));
        let none = parse(&planet(1, r#","volcanismType":"No volcanism""#));
        assert_eq!(none.bodies[0].scan["Volcanism"], json!(""));
        let bad = parse(&planet(1, r#","subType":"Rogue planet","volcanismType":"Lava""#));
        assert!(!bad.bodies[0].scan.contains_key("PlanetClass"));
        assert_eq!(bad.drift.len(), 2);
    }

    #[test]
    fn composition_lists_use_journal_shapes() {
        let b = &parse(&planet(
            1,
            r#","solidComposition":{"Ice":0.0,"Rock":70.0,"Metal":30.0},
            "atmosphereComposition":{"Nitrogen":20.0,"Carbon dioxide":80.0},
            "materials":{"Iron":20.5,"Nickel":15.0,"Germanium":2.0}"#,
        ))
        .bodies[0];
        assert_eq!(b.scan["Composition"], json!({"Ice":0.0,"Rock":0.7,"Metal":0.3}));
        assert_eq!(
            b.scan["AtmosphereComposition"],
            json!([{"Name":"CarbonDioxide","Percent":80.0},{"Name":"Nitrogen","Percent":20.0}])
        );
        assert_eq!(b.scan["Materials"][0], json!({"Name":"iron","Percent":20.5}));
        assert_eq!(b.scan["Materials"][2], json!({"Name":"germanium","Percent":2.0}));
    }

    #[test]
    fn invalid_values_are_left_out_not_clamped() {
        let s = parse(&planet(
            1,
            r#","orbitalEccentricity":1.5,"argOfPeriapsis":-1,"radius":"big","isLandable":"yes",
            "parents":[{"Moon":1}],"rings":[{"name":"r","type":"Icy","mass":1,"innerRadius":5,"outerRadius":2}]"#,
        ));
        let scan = &s.bodies[0].scan;
        for key in ["Eccentricity", "Periapsis", "Radius", "Landable", "Parents", "Rings"] {
            assert!(!scan.contains_key(key), "{key}");
        }
        assert!(s.drift.iter().all(|d| d.kind == DriftKind::InvalidValue), "{:?}", s.drift);
        assert_eq!(s.drift.len(), 6);
    }

    #[test]
    fn barycentres_keep_only_orbit_and_phase() {
        let raw = format!(
            r#"{{"id64":{},"bodyId":17,"name":"Test System 17","type":"Barycentre","updateTime":"2026-12-09T22:47:50Z",
            "semiMajorAxis":4.56,"orbitalEccentricity":0.002,"orbitalInclination":0.46,"argOfPeriapsis":25.8,
            "ascendingNode":171.5,"orbitalPeriod":6528.0,"meanAnomaly":159.26,"timestamps":{{"meanAnomaly":"2026-12-09T22:47:50Z"}},
            "surfaceTemperature":10.0}}"#,
            id64(17, SYSTEM)
        );
        let b = &parse(&raw).bodies[0];
        assert_eq!(b.kind, ExternalKind::Barycentre);
        let mut keys: Vec<_> = b.scan.keys().cloned().collect();
        keys.sort();
        assert_eq!(
            keys,
            [
                "AscendingNode",
                "Eccentricity",
                "MeanAnomaly",
                "MeanAnomalyTimestamp",
                "OrbitalInclination",
                "OrbitalPeriod",
                "Periapsis",
                "SemiMajorAxis"
            ]
        );
    }

    #[test]
    fn duplicate_and_malformed_bodies_are_dropped() {
        let bodies = format!(
            "{},{},{},{}",
            planet(2, ""),
            planet(2, ""),
            planet(4, "").replace(r#""type":"Planet""#, r#""type":"Comet""#),
            r#"{"bodyId":900,"id64":1,"name":"x","type":"Planet"}"#
        );
        let s = parse(&bodies);
        assert!(s.bodies.is_empty());
        let invalid: Vec<_> = s.drift.iter().map(|d| (d.body_id, d.field.as_str())).collect();
        assert_eq!(invalid, [(Some(2), "bodyId"), (Some(4), "type"), (None, "bodyId")]);
    }

    #[test]
    fn normalizer_version_is_pinned() {
        // P2 stores this with every fetch result so stored data can be
        // re-derived; bump it whenever the normalized output changes.
        assert_eq!(NORMALIZER_VERSION, 1);
    }

    #[test]
    fn tables_cover_every_schema_value() {
        assert_eq!(PLANET_CLASSES.len(), 18);
        assert_eq!(STAR_TYPES.len(), 43);
        assert_eq!(LUMINOSITY.len(), 25);
        assert_eq!(VOLCANISM.len(), 22);
        assert_eq!(ATMOSPHERES.len(), 78);
        // Every schema atmosphere maps except the meaningless "Thick No atmosphere".
        let unmapped: Vec<_> = ATMOSPHERES.iter().filter(|a| atmosphere(a).is_none()).collect();
        assert_eq!(unmapped, [&"Thick No atmosphere"]);
        // Journal AtmosphereType vocabulary observed in the owner's journals.
        let journal_types = [
            "Ammonia",
            "AmmoniaOxygen",
            "AmmoniaRich",
            "Argon",
            "ArgonRich",
            "CarbonDioxide",
            "CarbonDioxideRich",
            "EarthLike",
            "Helium",
            "MetallicVapour",
            "Methane",
            "MethaneRich",
            "Neon",
            "NeonRich",
            "Nitrogen",
            "None",
            "Oxygen",
            "SilicateVapour",
            "SulphurDioxide",
            "Water",
            "WaterRich",
        ];
        for a in ATMOSPHERES {
            if let Some((kind, _)) = atmosphere(a) {
                assert!(journal_types.contains(&kind), "{a} -> {kind}");
            }
        }
    }
}
