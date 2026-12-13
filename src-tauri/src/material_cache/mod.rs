//! Independent, disposable storage for generated material pixels.
#[cfg(target_os = "linux")]
mod anchored_sqlite;
pub mod format;
pub(crate) mod location;
pub mod scheduler;
#[cfg(all(test, any(windows, target_os = "linux")))]
mod tests;

use format::{hash, hex, parse_hex, Digest, Envelope, Layout, HEADER_BYTES};
use location::{reserve, DirEntries, DirHandle, FileId, GIB};
#[cfg(not(target_os = "linux"))]
use rusqlite::Connection;
use rusqlite::{params, ErrorCode, OptionalExtension};
use std::{
    collections::HashMap,
    fs::File,
    io::{self, Read},
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard},
    time::Instant,
};

const BATCH: usize = 32;
const JOURNAL_HEADROOM: u64 = 1024 * 1024;
const INDEX_FILES: &[&str] = &["index.sqlite", "index.sqlite-journal", "index.sqlite-wal", "index.sqlite-shm"];
pub use location::DEFAULT_QUOTA;

pub fn app_local_path(app_local: &Path) -> PathBuf {
    app_local.join("material-cache")
}

#[derive(Clone, Copy, Default)]
pub struct Metrics {
    #[cfg_attr(not(all(debug_assertions, feature = "issue130-research")), allow(dead_code))]
    pub hash_ms: f64,
    #[cfg_attr(not(all(debug_assertions, feature = "issue130-research")), allow(dead_code))]
    pub io_ms: f64,
    pub decoded: Digest,
}

pub struct Pixels {
    pub bytes: Vec<u8>,
    pub metrics: Metrics,
    pub layout: Layout,
}

fn ms(start: Instant) -> f64 {
    start.elapsed().as_secs_f64() * 1000.0
}

pub struct Store {
    #[cfg(test)]
    root: PathBuf,
    #[cfg(test)]
    objects: PathBuf,
    root_dir: DirHandle,
    objects_dir: DirHandle,
    index_id: FileId,
    state: Mutex<State>,
    allocation_unit: u64,
    _lease: File,
}

#[cfg(target_os = "linux")]
type IndexDb = anchored_sqlite::AnchoredDb;
#[cfg(not(target_os = "linux"))]
type IndexDb = Connection;

struct State {
    db: IndexDb,
    quota: u64,
    published: u64,
    reserved: u64,
    inventory: Option<DirEntries>,
    epoch: u64,
    enabled: bool,
    suspended: bool,
    clearing: bool,
    pins: HashMap<Digest, usize>,
    touches: HashMap<Digest, i64>,
    stamp: i64,
}

fn other(error: impl std::fmt::Display) -> io::Error {
    io::Error::other(error.to_string())
}
fn busy() -> io::Error {
    io::Error::new(io::ErrorKind::WouldBlock, "Cache deferred")
}

/// Open (creating if needed) the metadata index.
///
/// Linux opens it through the anchored VFS, so the database, its rollback
/// journal and the directory sync all stay bound to the pinned root inode, and
/// keeps temporary storage in memory so no SQLite I/O leaves that directory.
/// Other platforms keep the original pathname open.
#[cfg_attr(target_os = "linux", allow(unused_variables))]
fn metadata_db(root: &Path, root_dir: &DirHandle) -> Result<IndexDb, rusqlite::Error> {
    #[cfg(target_os = "linux")]
    let db = {
        let (_, dev, ino) = root_dir.anchor_identity();
        let db = anchored_sqlite::open(root_dir.keepalive(), dev, ino)?;
        db.execute_batch("PRAGMA temp_store=MEMORY;")?;
        db
    };
    #[cfg(not(target_os = "linux"))]
    let db = {
        let _ = root_dir;
        Connection::open(root.join(INDEX_FILES[0]))?
    };
    db.execute_batch(
        "PRAGMA foreign_keys=ON;
         PRAGMA journal_mode=DELETE;
         PRAGMA synchronous=FULL;
         CREATE TABLE IF NOT EXISTS objects (
           digest BLOB PRIMARY KEY CHECK(length(digest)=32), bytes INTEGER NOT NULL, format INTEGER NOT NULL
         ) WITHOUT ROWID;
         CREATE TABLE IF NOT EXISTS recipes (
           digest BLOB PRIMARY KEY CHECK(length(digest)=32), content BLOB NOT NULL REFERENCES objects(digest) ON DELETE CASCADE,
           admitted INTEGER NOT NULL, accessed INTEGER NOT NULL
         ) WITHOUT ROWID;
         CREATE INDEX IF NOT EXISTS recipes_content ON recipes(content);
         CREATE INDEX IF NOT EXISTS recipes_lru ON recipes(accessed,digest);
         CREATE TABLE IF NOT EXISTS lifecycle (id INTEGER PRIMARY KEY CHECK(id=1), clearing INTEGER NOT NULL);
         INSERT OR IGNORE INTO lifecycle VALUES(1,0);",
    )?;
    Ok(db)
}

impl Store {
    pub fn open(root: &Path, protected: &[PathBuf], quota: u64) -> io::Result<Self> {
        if !(GIB..=20 * GIB).contains(&quota) {
            return Err(other("Quota outside supported range"));
        }
        let root = location::claim(root, protected)?;
        let root_dir = DirHandle::open(&root)?;
        let lease = root_dir.open_lock_file("writer.lock")?;
        lease.try_lock().map_err(|_| busy())?;
        let objects_dir = root_dir.open_subdir("objects")?;
        for file in INDEX_FILES {
            match root_dir.stat_regular(file) {
                Ok(_) => {}
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => return Err(error),
            }
        }
        root_dir.verify_live()?;
        root_dir.verify_owner_marker()?;
        root_dir.verify_child_dir("objects", &objects_dir)?;
        objects_dir.verify_live()?;
        let (_, _, allocation_unit) = root_dir.volume_info()?;
        let db = match metadata_db(&root, &root_dir) {
            Ok(db) => db,
            Err(rusqlite::Error::SqliteFailure(error, _))
                if matches!(error.code, ErrorCode::DatabaseCorrupt | ErrorCode::NotADatabase) =>
            {
                root_dir.verify_live()?;
                for file in INDEX_FILES {
                    root_dir.unlink_regular_if_present(file)?;
                }
                root_dir.verify_live()?;
                metadata_db(&root, &root_dir).map_err(other)?
            }
            Err(error) => return Err(other(error)),
        };
        let index_id = root_dir.pin_regular(INDEX_FILES[0])?;
        root_dir.verify_live()?;
        let clearing =
            db.query_row("SELECT clearing FROM lifecycle WHERE id=1", [], |row| row.get(0)).map_err(other)?;
        let stamp =
            db.query_row("SELECT COALESCE(MAX(accessed), 0) FROM recipes", [], |row| row.get(0)).map_err(other)?;
        let inventory = Some(objects_dir.read_dir()?);
        #[cfg(test)]
        let objects = root.join("objects");
        Ok(Self {
            #[cfg(test)]
            root,
            #[cfg(test)]
            objects,
            root_dir,
            objects_dir,
            index_id,
            allocation_unit,
            state: Mutex::new(State {
                db,
                quota,
                inventory,
                clearing,
                stamp,
                published: 0,
                reserved: 0,
                epoch: 1,
                enabled: true,
                suspended: false,
                pins: HashMap::new(),
                touches: HashMap::new(),
            }),
            _lease: lease,
        })
    }

    fn verify_store(&self) -> io::Result<()> {
        self.root_dir.verify_live()?;
        self.root_dir.verify_owner_marker()?;
        self.root_dir.verify_child_dir("objects", &self.objects_dir)?;
        self.objects_dir.verify_live()?;
        self.root_dir.verify_regular_id(INDEX_FILES[0], self.index_id)?;
        for file in &INDEX_FILES[1..] {
            match self.root_dir.stat_regular(file) {
                Ok(_) => {}
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => return Err(error),
            }
        }
        Ok(())
    }

    fn lock(&self) -> io::Result<MutexGuard<'_, State>> {
        self.state.lock().map_err(other)
    }

    /// Establish another owned namespace and retire outstanding work from this one.
    /// The caller owns switching its handle and deciding when to remove the old data.
    #[cfg(all(debug_assertions, feature = "issue130-research"))]
    pub fn relocate(&self, root: &Path, protected: &[PathBuf]) -> io::Result<Self> {
        if root.try_exists()? {
            location::check_path(root, true)?;
            if std::fs::read_dir(root)?.next().is_some() {
                return Err(other("Relocation requires an empty cache directory"));
            }
        }
        let next = Self::open(root, protected, self.lock()?.quota)?;
        self.set_enabled(false)?;
        Ok(next)
    }

    pub fn generation(&self) -> Option<u64> {
        let state = self.lock().ok()?;
        (state.enabled && !state.suspended && !state.clearing).then_some(state.epoch)
    }

    pub fn set_enabled(&self, enabled: bool) -> io::Result<()> {
        let mut state = self.lock()?;
        if state.enabled != enabled {
            state.enabled = enabled;
            state.epoch = state.epoch.wrapping_add(1);
        }
        Ok(())
    }

    #[cfg(any(all(test, any(windows, target_os = "linux")), all(debug_assertions, feature = "issue130-research")))]
    pub fn supersede(&self) -> io::Result<()> {
        let mut state = self.lock()?;
        state.epoch = state.epoch.wrapping_add(1);
        Ok(())
    }

    pub fn set_suspended(&self, suspended: bool) -> io::Result<()> {
        let mut state = self.lock()?;
        if state.suspended != suspended {
            state.suspended = suspended;
            state.epoch = state.epoch.wrapping_add(1);
        }
        Ok(())
    }

    pub fn clear(&self) -> io::Result<()> {
        let mut state = self.lock()?;
        self.verify_store()?;
        state.db.execute("UPDATE lifecycle SET clearing=1 WHERE id=1", []).map_err(other)?;
        state.clearing = true;
        state.epoch = state.epoch.wrapping_add(1);
        state.touches.clear();
        Ok(())
    }

    pub fn resize(&self, quota: u64) -> io::Result<()> {
        if !(GIB..=20 * GIB).contains(&quota) {
            return Err(other("Quota outside supported range"));
        }
        self.lock()?.quota = quota;
        Ok(())
    }

    pub(crate) fn storage_status(&self) -> io::Result<(u64, bool)> {
        let state = self.lock()?;
        self.verify_store()?;
        let used = self.usage(&state)?.saturating_sub(state.reserved);
        let (free, total, _) = self.root_dir.volume_info()?;
        Ok((used, free < reserve(total) + state.reserved + format::MAX_PIXELS as u64 + JOURNAL_HEADROOM))
    }

    fn valid(state: &State, epoch: u64) -> bool {
        state.epoch == epoch && state.enabled && !state.suspended && !state.clearing
    }

    #[cfg(test)]
    fn path(&self, digest: &Digest) -> PathBuf {
        self.objects.join(object_name(digest))
    }

    fn usage(&self, state: &State) -> io::Result<u64> {
        let mut bytes = state.published + state.reserved + 2 * self.allocation_unit;
        for file in INDEX_FILES.iter().copied().chain(["owner", "writer.lock"]) {
            match self.root_dir.stat_regular(file) {
                Ok(len) => bytes += self.charge(len),
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => return Err(error),
            }
        }
        Ok(bytes)
    }

    fn charge(&self, bytes: u64) -> u64 {
        bytes.div_ceil(self.allocation_unit) * self.allocation_unit
    }

    /// Reconcile at most a fixed number of files or index entries per call.
    /// Callers run this off the UI thread and resume it while work remains.
    pub fn maintenance(&self) -> io::Result<bool> {
        let mut state = self.lock()?;
        self.verify_store()?;
        if let Some(mut inventory) = state.inventory.take() {
            let result = self.inventory_batch(&mut state, &mut inventory);
            if !matches!(result, Ok(false)) {
                state.inventory = Some(inventory);
            }
            return result;
        }
        if state.clearing {
            let digests = state
                .db
                .prepare("SELECT digest FROM objects LIMIT ?1")
                .map_err(other)?
                .query_map([BATCH as i64], |row| row.get::<_, Digest>(0))
                .map_err(other)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(other)?;
            if digests.is_empty() {
                state.db.execute("UPDATE lifecycle SET clearing=0 WHERE id=1", []).map_err(other)?;
                state.clearing = false;
                return Ok(false);
            }
            for digest in digests {
                if !state.pins.contains_key(&digest) {
                    self.remove_object(&mut state, &digest)?;
                }
            }
            return Ok(true);
        }
        let unused = state.db.prepare(
            "SELECT o.digest FROM objects o WHERE NOT EXISTS (SELECT 1 FROM recipes r WHERE r.content=o.digest) LIMIT ?1"
        ).map_err(other)?.query_map([BATCH as i64], |row| row.get::<_, Digest>(0)).map_err(other)?
            .collect::<Result<Vec<_>,_>>().map_err(other)?;
        for digest in unused {
            if !state.pins.contains_key(&digest) {
                self.remove_object(&mut state, &digest)?;
            }
        }
        let quota = state.quota;
        self.trim(&mut state, quota)?;
        Ok(self.usage(&state)? > quota)
    }

    fn inventory_batch(&self, state: &mut State, inventory: &mut DirEntries) -> io::Result<bool> {
        for _ in 0..BATCH {
            let Some(entry) = inventory.next() else {
                return Ok(false);
            };
            let name = entry?;
            let len = self.objects_dir.stat_regular(&name)?;
            if name.starts_with("stage-") {
                self.objects_dir.unlink_regular(&name)?;
                continue;
            }
            let digest = name
                .strip_suffix(".mat")
                .and_then(parse_hex)
                .ok_or_else(|| other("Unexpected material object filename"))?;
            let indexed: Option<i64> = state
                .db
                .query_row("SELECT bytes FROM objects WHERE digest=?1", [digest], |row| row.get(0))
                .optional()
                .map_err(other)?;
            if indexed.and_then(|bytes| u64::try_from(bytes).ok()) == Some(len) {
                state.published += self.charge(len);
            } else {
                self.objects_dir.unlink_regular(&name)?;
                state.db.execute("DELETE FROM objects WHERE digest=?1", [digest]).map_err(other)?;
            }
        }
        Ok(true)
    }

    fn flush_touches(&self, state: &mut State) -> io::Result<()> {
        if state.touches.is_empty() {
            return Ok(());
        }
        self.verify_store()?;
        let tx = state.db.transaction().map_err(other)?;
        for (digest, stamp) in &state.touches {
            tx.execute("UPDATE recipes SET accessed=?1 WHERE digest=?2", params![stamp, digest]).map_err(other)?;
        }
        tx.commit().map_err(other)?;
        state.touches.clear();
        Ok(())
    }

    fn trim(&self, state: &mut State, target: u64) -> io::Result<()> {
        if self.usage(state)? <= target {
            return Ok(());
        }
        self.flush_touches(state)?;
        let mut stmt = state
            .db
            .prepare("SELECT r.digest,r.content FROM recipes r ORDER BY r.accessed,r.digest LIMIT ?1")
            .map_err(other)?;
        let victims = stmt
            .query_map([BATCH as i64], |row| Ok((row.get::<_, Digest>(0)?, row.get::<_, Digest>(1)?)))
            .map_err(other)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(other)?;
        drop(stmt);
        for (recipe, content) in victims {
            if self.usage(state)? <= target {
                break;
            }
            if state.pins.contains_key(&content) {
                continue;
            }
            self.verify_store()?;
            state.db.execute("DELETE FROM recipes WHERE digest=?1", [recipe]).map_err(other)?;
            self.remove_unreferenced(state, &content)?;
        }
        Ok(())
    }

    fn remove_unreferenced(&self, state: &mut State, content: &Digest) -> io::Result<()> {
        let retained: bool = state
            .db
            .query_row("SELECT EXISTS(SELECT 1 FROM recipes WHERE content=?1)", [content], |row| row.get(0))
            .map_err(other)?;
        if !retained && !state.pins.contains_key(content) {
            self.remove_object(state, content)?;
        }
        Ok(())
    }

    fn remove_object(&self, state: &mut State, content: &Digest) -> io::Result<()> {
        self.verify_store()?;
        let name = object_name(content);
        let bytes = match self.objects_dir.stat_regular(&name) {
            Ok(len) => {
                self.objects_dir.unlink_regular(&name)?;
                len
            }
            Err(err) if err.kind() == io::ErrorKind::NotFound => state
                .db
                .query_row("SELECT bytes FROM objects WHERE digest=?1", [content], |row| row.get::<_, i64>(0))
                .optional()
                .map_err(other)?
                .and_then(|bytes| u64::try_from(bytes).ok())
                .unwrap_or(0),
            Err(err) => return Err(err),
        };
        state.published = state.published.saturating_sub(self.charge(bytes));
        state.db.execute("DELETE FROM objects WHERE digest=?1", [content]).map_err(other)?;
        Ok(())
    }

    pub fn read(&self, epoch: u64, recipe: Digest, expected: usize) -> io::Result<Option<Pixels>> {
        self.read_with(epoch, recipe, expected, || {})
    }

    fn read_with(
        &self,
        epoch: u64,
        recipe: Digest,
        expected: usize,
        validate_epoch: impl FnOnce(),
    ) -> io::Result<Option<Pixels>> {
        let content: Digest = {
            let mut state = self.lock()?;
            self.verify_store()?;
            if !Self::valid(&state, epoch) || state.inventory.is_some() {
                return Ok(None);
            }
            let Some(content) = state
                .db
                .query_row("SELECT content FROM recipes WHERE digest=?1", [recipe], |row| row.get(0))
                .optional()
                .map_err(other)?
            else {
                return Ok(None);
            };
            *state.pins.entry(content).or_default() += 1;
            content
        };
        let read = read_object(&self.objects_dir, &object_name(&content), &content, expected);
        validate_epoch();
        let mut state = self.lock()?;
        if let Some(count) = state.pins.get_mut(&content) {
            *count -= 1;
            if *count == 0 {
                state.pins.remove(&content);
            }
        }
        self.verify_store()?;
        match read {
            Ok(pixels) if Self::valid(&state, epoch) => {
                state.stamp += 1;
                let stamp = state.stamp;
                state.touches.insert(recipe, stamp);
                if state.touches.len() >= BATCH {
                    self.flush_touches(&mut state)?;
                }
                Ok(Some(pixels))
            }
            Ok(_) => Ok(None),
            Err(error) if error.kind() == io::ErrorKind::InvalidInput => Ok(None),
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::NotFound | io::ErrorKind::InvalidData | io::ErrorKind::UnexpectedEof
                ) =>
            {
                if !state.pins.contains_key(&content) {
                    let _ = self.remove_object(&mut state, &content);
                }
                Ok(None)
            }
            Err(error) => Err(error),
        }
    }

    pub fn write(&self, epoch: u64, recipe: Digest, layout: Layout, pixels: &[u8]) -> io::Result<Metrics> {
        self.write_with(epoch, recipe, layout, pixels, || {})
    }

    fn write_with(
        &self,
        epoch: u64,
        recipe: Digest,
        layout: Layout,
        pixels: &[u8],
        before_publish: impl FnOnce(),
    ) -> io::Result<Metrics> {
        let hash_start = Instant::now();
        let envelope = Envelope::new(layout, pixels)?;
        let header = envelope.encode();
        let content = hash(&header);
        let hash_ms = ms(hash_start);
        let bytes = (HEADER_BYTES + pixels.len()) as u64;
        let charge = self.charge(bytes);
        {
            let mut state = self.lock()?;
            self.verify_store()?;
            if !Self::valid(&state, epoch) || state.inventory.is_some() {
                return Err(busy());
            }
            if self.indexed_object(&state, &content, bytes)? {
                self.check_capacity(&state, JOURNAL_HEADROOM)?;
                self.index(&mut state, recipe, content, bytes)?;
                return Ok(Metrics { hash_ms, io_ms: 0.0, decoded: envelope.decoded });
            }
            let total = charge + JOURNAL_HEADROOM;
            let target = state.quota.saturating_sub(total);
            self.trim(&mut state, target)?;
            self.check_capacity(&state, total)?;
            state.reserved += charge;
        }
        let io_start = Instant::now();
        let staged = (|| -> io::Result<_> {
            self.objects_dir.verify_live()?;
            let mut temp = self.objects_dir.create_stage_file()?;
            temp.write_all_and_sync(&header, pixels)?;
            Ok(temp)
        })();
        let mut io_ms = ms(io_start);
        before_publish();
        let mut state = self.lock()?;
        state.reserved -= charge;
        self.verify_store()?;
        let temp = staged?;
        if !Self::valid(&state, epoch) || self.usage(&state)? + charge + JOURNAL_HEADROOM > state.quota {
            return Err(busy());
        }
        if !self.indexed_object(&state, &content, bytes)? {
            let name = object_name(&content);
            match self.objects_dir.stat_regular(&name) {
                Ok(_) => {
                    // A preceding publication without an index row may have been interrupted.
                    read_object(&self.objects_dir, &name, &content, pixels.len())?;
                }
                Err(error) if error.kind() == io::ErrorKind::NotFound => {
                    let publish_start = Instant::now();
                    temp.publish_noclobber(&self.objects_dir, &name)?;
                    io_ms += ms(publish_start);
                    state.published += charge;
                }
                Err(error) => return Err(error),
            }
        }
        self.index(&mut state, recipe, content, bytes)?;
        Ok(Metrics { hash_ms, io_ms, decoded: envelope.decoded })
    }

    fn check_capacity(&self, state: &State, additional: u64) -> io::Result<()> {
        let (free, volume_bytes, _) = self.root_dir.volume_info()?;
        if self.usage(state)? + additional > state.quota || free < reserve(volume_bytes) + state.reserved + additional {
            return Err(other("Material cache capacity unavailable"));
        }
        Ok(())
    }

    fn indexed_object(&self, state: &State, content: &Digest, bytes: u64) -> io::Result<bool> {
        let exists: bool = state
            .db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM objects WHERE digest=?1 AND bytes=?2)",
                params![content, bytes as i64],
                |row| row.get(0),
            )
            .map_err(other)?;
        if !exists {
            return Ok(false);
        }
        match self.objects_dir.stat_regular(&object_name(content)) {
            Ok(len) => Ok(len == bytes),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
            Err(error) => Err(error),
        }
    }

    fn index(&self, state: &mut State, recipe: Digest, content: Digest, bytes: u64) -> io::Result<()> {
        self.verify_store()?;
        state.stamp += 1;
        let tx = state.db.transaction().map_err(other)?;
        let previous: Option<Digest> = tx
            .query_row("SELECT content FROM recipes WHERE digest=?1", [recipe], |row| row.get(0))
            .optional()
            .map_err(other)?;
        tx.execute("INSERT OR IGNORE INTO objects VALUES(?1,?2,1)", params![content, bytes as i64]).map_err(other)?;
        tx.execute(
            "INSERT INTO recipes VALUES(?1,?2,?3,?3) ON CONFLICT(digest) DO UPDATE SET content=excluded.content, accessed=excluded.accessed",
            params![recipe, content, state.stamp],
        ).map_err(other)?;
        tx.commit().map_err(other)?;
        if let Some(previous) = previous.filter(|previous| previous != &content) {
            self.remove_unreferenced(state, &previous)?;
        }
        Ok(())
    }
}

fn object_name(digest: &Digest) -> String {
    hex(digest) + ".mat"
}

fn read_object(objects_dir: &DirHandle, name: &str, content: &Digest, expected: usize) -> io::Result<Pixels> {
    let io_start = Instant::now();
    let (mut file, len) = objects_dir.open_regular_readonly(name)?;
    let mut header = [0; HEADER_BYTES];
    file.read_exact(&mut header)?;
    let envelope = Envelope::decode(&header)?;
    let bytes = envelope.layout.bytes()?;
    let invalid = || io::Error::new(io::ErrorKind::InvalidData, "Material object integrity failure");
    if len != (HEADER_BYTES + bytes) as u64 || hash(&header) != *content {
        return Err(invalid());
    }
    if bytes != expected {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "Unexpected material size"));
    }
    let mut pixels = vec![0; bytes];
    file.read_exact(&mut pixels)?;
    let io_ms = ms(io_start);
    let hash_start = Instant::now();
    if hash(&pixels) != envelope.decoded {
        return Err(invalid());
    }
    Ok(Pixels {
        bytes: pixels,
        layout: envelope.layout,
        metrics: Metrics { hash_ms: ms(hash_start), io_ms, decoded: envelope.decoded },
    })
}
