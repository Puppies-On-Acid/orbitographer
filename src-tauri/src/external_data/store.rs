//! The local community-data store (Spansh results).
//!
//! A SEPARATE SQLite file, never the journal catalogue: clearing it is a file
//! delete, and no statement here can reach journal bodies, records or
//! discovery tables. One row per system address holds either the stored
//! Spansh system (`found`) or a stored "Spansh has no such system"
//! (`not-found`). A stored row is never re-requested on revisit (owner
//! decision 2026-12-13); only an explicit refresh or clear replaces it.
//!
//! The payload is the Spansh `system` object with stations, markets and
//! faction data removed (they are 90 %+ of a response and unused), kept in
//! Spansh's own vocabulary so a later normalizer version can re-derive it.
//! Integers stay exact: serde_json keeps JSON integers as `u64`.

use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{Map, Value};

use super::spansh::{parse_dump_response, ExternalSystem, ParseError, NORMALIZER_VERSION};

/// Stored beside the journal catalogue (the folder the user chose).
pub const FILE_NAME: &str = "community-data.sqlite";
pub const PROVIDER: &str = "spansh";
/// Largest accepted import or response, before reduction.
pub const MAX_PAYLOAD_BYTES: usize = 64 * 1024 * 1024;
/// A dump-file import is a handful of systems, not a galaxy extract.
pub const MAX_IMPORT_SYSTEMS: usize = 500;

/// System keys the normalizer reads; everything else is dropped before
/// storage. Body `stations` and `signals` are dropped for the same reason.
const KEEP_SYSTEM_KEYS: &[&str] = &["id64", "name", "coords", "date", "bodyCount", "bodies"];
const DROP_BODY_KEYS: &[&str] = &["stations", "signals"];

#[derive(Debug, Clone, PartialEq)]
pub enum Stored {
    Found { system: ExternalSystem, retrieved_at: String, normalizer_version: u32 },
    NotFound { retrieved_at: String },
}

#[derive(Debug, PartialEq)]
pub enum StoreError {
    Database(String),
    TooLarge,
    Invalid(ParseError),
    NoSystems,
    TooManySystems,
}
impl std::fmt::Display for StoreError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Database(e) => write!(f, "community data store: {e}"),
            Self::TooLarge => write!(f, "the file is larger than {} MiB", MAX_PAYLOAD_BYTES / (1024 * 1024)),
            Self::Invalid(e) => write!(f, "not a usable Spansh system: {e:?}"),
            Self::NoSystems => write!(f, "the file contains no Spansh system"),
            Self::TooManySystems => write!(f, "the file contains more than {MAX_IMPORT_SYSTEMS} systems"),
        }
    }
}
impl From<rusqlite::Error> for StoreError {
    fn from(error: rusqlite::Error) -> Self {
        Self::Database(error.to_string())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Usage {
    pub systems: u64,
    pub bytes: u64,
}

pub struct Store {
    conn: Connection,
}

impl Store {
    pub fn open(path: &Path) -> Result<Self, StoreError> {
        let conn = Connection::open(path)?;
        Self::init(conn)
    }

    #[cfg(test)]
    pub fn in_memory() -> Self {
        Self::init(Connection::open_in_memory().unwrap()).unwrap()
    }

    fn init(conn: Connection) -> Result<Self, StoreError> {
        conn.busy_timeout(std::time::Duration::from_secs(2))?;
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS systems (
               system_address TEXT PRIMARY KEY,
               provider TEXT NOT NULL,
               outcome TEXT NOT NULL CHECK(outcome IN ('found','not-found')),
               retrieved_at TEXT NOT NULL,
               normalizer_version INTEGER NOT NULL,
               payload TEXT,
               payload_bytes INTEGER NOT NULL DEFAULT 0
             ) WITHOUT ROWID;",
        )?;
        Ok(Self { conn })
    }

    /// Store one system from a `{ "system": DumpSystem }` value, replacing any
    /// earlier row. The system is validated by the same parser that reads it.
    pub fn put_found(&self, response: &Value, retrieved_at: &str) -> Result<ExternalSystem, StoreError> {
        let system = response.get("system").and_then(Value::as_object).ok_or(StoreError::NoSystems)?;
        let address =
            system.get("id64").and_then(Value::as_u64).ok_or(StoreError::Invalid(ParseError::InvalidAddress))?;
        let payload = serde_json::to_string(&serde_json::json!({ "system": reduce(system) }))
            .map_err(|e| StoreError::Database(e.to_string()))?;
        let parsed = parse_dump_response(&payload, address).map_err(StoreError::Invalid)?;
        self.conn.execute(
            "INSERT INTO systems(system_address,provider,outcome,retrieved_at,normalizer_version,payload,payload_bytes)
             VALUES(?1,?2,'found',?3,?4,?5,?6)
             ON CONFLICT(system_address) DO UPDATE SET provider=excluded.provider, outcome='found',
               retrieved_at=excluded.retrieved_at, normalizer_version=excluded.normalizer_version,
               payload=excluded.payload, payload_bytes=excluded.payload_bytes",
            params![address.to_string(), PROVIDER, retrieved_at, NORMALIZER_VERSION, payload, payload.len() as i64],
        )?;
        Ok(parsed)
    }

    /// Remember that the provider has no record of this system (P3 uses it
    /// after a successful empty answer; never after a failed request).
    pub fn put_not_found(&self, address: u64, retrieved_at: &str) -> Result<(), StoreError> {
        self.conn.execute(
            "INSERT INTO systems(system_address,provider,outcome,retrieved_at,normalizer_version,payload,payload_bytes)
             VALUES(?1,?2,'not-found',?3,?4,NULL,0)
             ON CONFLICT(system_address) DO UPDATE SET outcome='not-found', retrieved_at=excluded.retrieved_at,
               normalizer_version=excluded.normalizer_version, payload=NULL, payload_bytes=0",
            params![address.to_string(), PROVIDER, retrieved_at, NORMALIZER_VERSION],
        )?;
        Ok(())
    }

    /// The stored state of one system. A payload that no longer parses (for
    /// example after a hand edit) reads as absent rather than failing.
    pub fn get(&self, address: u64) -> Result<Option<Stored>, StoreError> {
        let row: Option<(String, String, Option<String>, u32)> = self
            .conn
            .query_row(
                "SELECT outcome,retrieved_at,payload,normalizer_version FROM systems WHERE system_address=?1",
                [address.to_string()],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .optional()?;
        Ok(row.and_then(|(outcome, retrieved_at, payload, normalizer_version)| match outcome.as_str() {
            "not-found" => Some(Stored::NotFound { retrieved_at }),
            _ => {
                let system = parse_dump_response(payload.as_deref()?, address).ok()?;
                Some(Stored::Found { system, retrieved_at, normalizer_version })
            }
        }))
    }

    /// Stored *found* systems whose name contains `query`
    /// (case-insensitive for ASCII, `%`/`_` taken literally), by name; used
    /// by the system picker's offline search. Never touches the network.
    pub fn find_by_name(&self, query: &str, limit: usize) -> Result<Vec<(u64, String)>, StoreError> {
        let query = query.trim();
        if query.is_empty() || limit == 0 {
            return Ok(Vec::new());
        }
        let escaped: String =
            query.chars().flat_map(|c| if matches!(c, '%' | '_' | '\\') { vec!['\\', c] } else { vec![c] }).collect();
        let mut statement = self.conn.prepare(
            "SELECT system_address, json_extract(payload,'$.system.name') AS name FROM systems
             WHERE outcome='found' AND name LIKE '%' || ?1 || '%' ESCAPE '\\'
             ORDER BY name COLLATE NOCASE, system_address LIMIT ?2",
        )?;
        let rows = statement.query_map(params![escaped, limit as i64], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (address, name) = row?;
            if let (Ok(address), Some(name)) = (address.parse::<u64>(), name) {
                out.push((address, name));
            }
        }
        Ok(out)
    }

    /// Merge another store file into this one, keeping the
    /// newer answer (by `retrieved_at`, UTC text) for each system; used when
    /// the user moves the store into a folder that already holds one, so
    /// moving back and forth never loses data. Returns rows taken.
    pub fn merge_from(&self, other: &Path) -> Result<u64, StoreError> {
        self.conn.execute("ATTACH DATABASE ?1 AS source", [other.to_string_lossy()])?;
        let merged = self.conn.execute(
            "INSERT INTO main.systems(system_address,provider,outcome,retrieved_at,normalizer_version,payload,payload_bytes)
             SELECT s.system_address,s.provider,s.outcome,s.retrieved_at,s.normalizer_version,s.payload,s.payload_bytes
             FROM source.systems s
             WHERE NOT EXISTS (SELECT 1 FROM main.systems m
                               WHERE m.system_address=s.system_address AND m.retrieved_at>=s.retrieved_at)
             ON CONFLICT(system_address) DO UPDATE SET provider=excluded.provider, outcome=excluded.outcome,
               retrieved_at=excluded.retrieved_at, normalizer_version=excluded.normalizer_version,
               payload=excluded.payload, payload_bytes=excluded.payload_bytes",
            [],
        );
        let detached = self.conn.execute("DETACH DATABASE source", []);
        let merged = merged?;
        detached?;
        Ok(merged as u64)
    }

    /// Which of these addresses have a stored *found* answer.
    pub fn found_addresses(&self, addresses: &[u64]) -> Result<std::collections::HashSet<u64>, StoreError> {
        let mut statement = self.conn.prepare("SELECT 1 FROM systems WHERE system_address=?1 AND outcome='found'")?;
        let mut found = std::collections::HashSet::new();
        for address in addresses {
            if statement.exists([address.to_string()])? {
                found.insert(*address);
            }
        }
        Ok(found)
    }

    pub fn usage(&self) -> Result<Usage, StoreError> {
        let (systems, bytes): (i64, i64) =
            self.conn.query_row("SELECT count(*), COALESCE(sum(payload_bytes),0) FROM systems", [], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })?;
        Ok(Usage { systems: systems.max(0) as u64, bytes: bytes.max(0) as u64 })
    }

    pub fn clear(&self) -> Result<(), StoreError> {
        self.conn.execute("DELETE FROM systems", [])?;
        self.conn.execute_batch("VACUUM")?;
        Ok(())
    }

    /// Optional user limit: drop the oldest retrievals until the stored
    /// payloads fit. Returns how many systems were removed; each is fetched
    /// or imported again on its next visit if it still has missing info.
    pub fn enforce_limit(&self, max_bytes: u64) -> Result<u64, StoreError> {
        let mut removed = 0;
        while self.usage()?.bytes > max_bytes {
            let changed = self.conn.execute(
                "DELETE FROM systems WHERE system_address=(
                   SELECT system_address FROM systems WHERE payload_bytes>0
                   ORDER BY retrieved_at ASC, system_address ASC LIMIT 1)",
                [],
            )?;
            if changed == 0 {
                break;
            }
            removed += 1;
        }
        Ok(removed)
    }
}

fn reduce(system: &Map<String, Value>) -> Map<String, Value> {
    let mut out = Map::new();
    for key in KEEP_SYSTEM_KEYS {
        if let Some(value) = system.get(*key) {
            out.insert((*key).into(), value.clone());
        }
    }
    if let Some(Value::Array(bodies)) = out.get_mut("bodies") {
        for body in bodies.iter_mut() {
            if let Some(body) = body.as_object_mut() {
                for key in DROP_BODY_KEYS {
                    body.remove(*key);
                }
            }
        }
    }
    out
}

/// Split an imported file into `{ "system": … }` responses. Accepts the
/// `/api/dump/{id64}` response itself, a bare system object, or a JSON
/// array of systems (the dump-file shape). Nothing else is guessed.
pub fn import_responses(raw: &str) -> Result<Vec<Value>, StoreError> {
    if raw.len() > MAX_PAYLOAD_BYTES {
        return Err(StoreError::TooLarge);
    }
    let root: Value = serde_json::from_str(raw).map_err(|_| StoreError::Invalid(ParseError::NotJson))?;
    let systems: Vec<Value> = match root {
        Value::Object(ref o) if o.contains_key("system") => vec![root],
        Value::Object(o) if o.contains_key("id64") && o.contains_key("bodies") => {
            vec![serde_json::json!({ "system": Value::Object(o) })]
        }
        Value::Array(items) => items.into_iter().map(|s| serde_json::json!({ "system": s })).collect(),
        _ => return Err(StoreError::NoSystems),
    };
    if systems.is_empty() {
        return Err(StoreError::NoSystems);
    }
    if systems.len() > MAX_IMPORT_SYSTEMS {
        return Err(StoreError::TooManySystems);
    }
    Ok(systems)
}

/// Current UTC time as `YYYY-MM-DDTHH:MM:SSZ` (journal format) without a
/// date-time dependency.
pub fn utc_now() -> String {
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    utc_from_unix(secs)
}

/// Civil date from days since 1970-01-01 (Howard Hinnant's algorithm).
pub fn utc_from_unix(secs: u64) -> String {
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!("{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z", rem / 3600, rem % 3600 / 60, rem % 60)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ADDRESS: u64 = 9_370_295_291;

    fn response(bodies: usize) -> Value {
        let bodies: Vec<Value> = (1..=bodies as u64)
            .map(|id| {
                serde_json::json!({
                    "id64": (id << 55) + ADDRESS, "bodyId": id, "name": format!("Sys {id}"), "type": "Planet",
                    "updateTime": "2026-12-09T22:47:00Z", "radius": 1000.0,
                    "stations": [{"name": "big market", "id": 1, "updateTime": "x"}], "signals": {"signals": {}}
                })
            })
            .collect();
        serde_json::json!({ "system": {
            "id64": ADDRESS, "name": "Sys", "date": "2026-12-09T22:50:33Z", "bodyCount": bodies.len(),
            "factions": [{"name": "Somebody"}], "stations": [{"name": "Orbis"}], "bodies": bodies
        }})
    }

    #[test]
    fn stores_reduced_payload_and_reads_it_back_exactly() {
        let store = Store::in_memory();
        let parsed = store.put_found(&response(3), "2026-12-15T10:00:00Z").unwrap();
        assert_eq!(parsed.bodies.len(), 3);
        let payload: String = store.conn.query_row("SELECT payload FROM systems", [], |r| r.get(0)).unwrap();
        assert!(!payload.contains("market") && !payload.contains("factions") && !payload.contains("Orbis"));
        assert!(payload.contains(&((3u64 << 55) + ADDRESS).to_string()), "exact 64-bit body id kept");
        match store.get(ADDRESS).unwrap() {
            Some(Stored::Found { system, retrieved_at, normalizer_version }) => {
                assert_eq!(system, parsed);
                assert_eq!(retrieved_at, "2026-12-15T10:00:00Z");
                assert_eq!(normalizer_version, NORMALIZER_VERSION);
            }
            other => panic!("{other:?}"),
        }
        assert_eq!(store.get(ADDRESS + 1).unwrap(), None);
    }

    #[test]
    fn replacing_and_not_found_rows() {
        let store = Store::in_memory();
        store.put_found(&response(2), "2026-12-15T10:00:00Z").unwrap();
        store.put_found(&response(4), "2026-12-15T11:00:00Z").unwrap();
        assert_eq!(store.usage().unwrap().systems, 1);
        let Some(Stored::Found { system, .. }) = store.get(ADDRESS).unwrap() else { panic!() };
        assert_eq!(system.bodies.len(), 4);
        store.put_not_found(ADDRESS, "2026-12-15T12:00:00Z").unwrap();
        assert_eq!(store.get(ADDRESS).unwrap(), Some(Stored::NotFound { retrieved_at: "2026-12-15T12:00:00Z".into() }));
        assert_eq!(store.usage().unwrap(), Usage { systems: 1, bytes: 0 });
    }

    #[test]
    fn invalid_systems_are_not_stored() {
        let store = Store::in_memory();
        let mut bad = response(1);
        bad["system"]["id64"] = serde_json::json!(1.5);
        assert!(matches!(store.put_found(&bad, "t"), Err(StoreError::Invalid(_))));
        assert!(matches!(store.put_found(&serde_json::json!({}), "t"), Err(StoreError::NoSystems)));
        assert_eq!(store.usage().unwrap().systems, 0);
    }

    #[test]
    fn limit_evicts_oldest_first_and_clear_empties() {
        let store = Store::in_memory();
        for (i, time) in ["2026-12-01T00:00:00Z", "2026-12-02T00:00:00Z", "2026-12-03T00:00:00Z"].iter().enumerate() {
            let mut r = response(2);
            let address = ADDRESS + i as u64;
            r["system"]["id64"] = serde_json::json!(address);
            for (n, body) in r["system"]["bodies"].as_array_mut().unwrap().iter_mut().enumerate() {
                body["id64"] = serde_json::json!(((n as u64 + 1) << 55) + address);
            }
            store.put_found(&r, time).unwrap();
        }
        let each = store.usage().unwrap().bytes / 3;
        assert_eq!(store.enforce_limit(each * 2 + 10).unwrap(), 1);
        assert_eq!(store.get(ADDRESS).unwrap(), None, "oldest retrieval removed");
        assert!(store.get(ADDRESS + 2).unwrap().is_some());
        assert_eq!(store.enforce_limit(u64::MAX).unwrap(), 0);
        store.clear().unwrap();
        assert_eq!(store.usage().unwrap(), Usage::default());
    }

    #[test]
    fn import_accepts_three_shapes_only() {
        let one = response(1);
        assert_eq!(import_responses(&one.to_string()).unwrap().len(), 1);
        assert_eq!(import_responses(&one["system"].to_string()).unwrap().len(), 1);
        let array = Value::Array(vec![one["system"].clone(), one["system"].clone()]);
        assert_eq!(import_responses(&array.to_string()).unwrap().len(), 2);
        assert_eq!(import_responses("[]"), Err(StoreError::NoSystems));
        assert_eq!(import_responses(r#"{"name":"x"}"#), Err(StoreError::NoSystems));
        assert!(matches!(import_responses("nope"), Err(StoreError::Invalid(ParseError::NotJson))));
        let many = Value::Array(vec![one["system"].clone(); MAX_IMPORT_SYSTEMS + 1]);
        assert_eq!(import_responses(&many.to_string()), Err(StoreError::TooManySystems));
    }

    #[test]
    fn utc_formatting() {
        assert_eq!(utc_from_unix(0), "1970-01-01T00:00:00Z");
        assert_eq!(utc_from_unix(951_782_400), "2000-02-29T00:00:00Z");
        assert_eq!(utc_from_unix(1_797_377_641), "2026-12-15T23:34:01Z");
        assert!(crate::catalog::normalized_journal_utc(&utc_now()).is_some());
    }

    #[test]
    fn stored_systems_are_found_by_name_offline_and_literally() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("community-data.sqlite")).unwrap();
        let put = |id: u64, name: &str| {
            store
                .put_found(
                    &serde_json::json!({"system": {"id64": id, "name": name, "bodies": []}}),
                    "2026-12-16T00:00:00Z",
                )
                .unwrap();
        };
        put(18_014_398_509_481_985, "Graea Hypue TJ-Q d5-19");
        put(10, "Sol");
        put(11, "100%_Real");
        store.put_not_found(12, "2026-12-16T00:00:00Z").unwrap();
        assert_eq!(
            store.find_by_name("graea hypue", 10).unwrap(),
            vec![(18_014_398_509_481_985, "Graea Hypue TJ-Q d5-19".into())]
        );
        assert_eq!(store.find_by_name("%", 10).unwrap(), vec![(11, "100%_Real".into())], "wildcards are literal");
        assert_eq!(store.find_by_name("_", 10).unwrap(), vec![(11, "100%_Real".into())]);
        assert!(store.find_by_name("   ", 10).unwrap().is_empty());
        assert_eq!(store.find_by_name("o", 1).unwrap().len(), 1, "limit respected");
        let found = store.found_addresses(&[10, 12, 13]).unwrap();
        assert!(
            found.contains(&10) && !found.contains(&12) && !found.contains(&13),
            "not-found is not a stored system"
        );
    }
}
