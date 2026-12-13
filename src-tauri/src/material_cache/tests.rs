use super::*;
use format::Kind;
use location::volume;
use rusqlite::Connection;
use scheduler::{Priority, Scheduler, STAGING_BYTES};
use std::{fs, sync::Arc};

const LAYOUT: Layout = Layout { kind: Kind::Gas, width: 32, height: 32 };
const A: Digest = [1; 32];
const B: Digest = [2; 32];
const C: Digest = [3; 32];

fn drain(store: &Store) {
    for _ in 0..32 {
        if !store.maintenance().unwrap() {
            return;
        }
    }
    panic!("maintenance did not settle");
}

fn fixture() -> (tempfile::TempDir, Store) {
    let temp = tempfile::tempdir().unwrap();
    let store = Store::open(&temp.path().join("materials"), &[], DEFAULT_QUOTA).unwrap();
    drain(&store);
    (temp, store)
}

fn put(store: &Store, recipe: Digest, level: u8) {
    store.write(store.generation().unwrap(), recipe, LAYOUT, &vec![level; LAYOUT.bytes().unwrap()]).unwrap();
}

fn get(store: &Store, recipe: Digest) -> Option<Vec<u8>> {
    store.read(store.generation()?, recipe, LAYOUT.bytes().unwrap()).unwrap().map(|p| p.bytes)
}

#[test]
fn header_rejects_versions_codec_layout_and_unbounded_sizes() {
    let bytes = vec![11; LAYOUT.bytes().unwrap()];
    let header = Envelope::new(LAYOUT, &bytes).unwrap().encode();
    assert_eq!(Envelope::decode(&header).unwrap().decoded, hash(&bytes));
    for i in [0, 8, 10, 12, 13, 14, 15, 18, 22, 24, 28] {
        let mut invalid = header;
        invalid[i] ^= 128;
        assert!(Envelope::decode(&invalid).is_err(), "offset {i}");
    }
    assert!(Envelope::new(Layout { width: 4096, height: 4096, ..LAYOUT }, &[]).is_err());
    let stellar = Layout { kind: Kind::Stellar, ..LAYOUT };
    let packed = Envelope::new(stellar, &bytes).unwrap().encode();
    assert_eq!(Envelope::decode(&packed).unwrap().layout, stellar);
    assert_ne!(packed[15], header[15], "stellar activity is linear while gas albedo is sRGB");
    let mut obsolete = packed;
    obsolete[15] = header[15];
    assert!(Envelope::decode(&obsolete).is_err());
}

#[test]
fn restart_is_byte_identical_and_recipes_share_one_object() {
    let (temp, store) = fixture();
    put(&store, A, 77);
    put(&store, B, 77);
    assert_eq!(fs::read_dir(&store.objects).unwrap().count(), 1);
    assert!(Store::open(&store.root, &[], DEFAULT_QUOTA).is_err());
    drop(store);
    let restarted = Store::open(&temp.path().join("materials"), &[], DEFAULT_QUOTA).unwrap();
    drain(&restarted);
    assert_eq!(get(&restarted, A).unwrap(), vec![77; LAYOUT.bytes().unwrap()]);
    assert_eq!(get(&restarted, A), get(&restarted, B));
    // Replacing one alias does not remove the object still owned by the other.
    put(&restarted, A, 78);
    assert_eq!(get(&restarted, B).unwrap()[0], 77);
    assert_eq!(fs::read_dir(&restarted.objects).unwrap().count(), 2);
}

#[test]
fn loss_truncation_and_same_length_corruption_become_misses() {
    let (_temp, store) = fixture();
    put(&store, A, 1);
    let generation = store.generation().unwrap();
    assert!(store.read(generation, A, 12).unwrap().is_none());
    assert!(get(&store, A).is_some());
    let object = || fs::read_dir(&store.objects).unwrap().next().unwrap().unwrap().path();
    let path = object();
    let mut bytes = fs::read(&path).unwrap();
    bytes[HEADER_BYTES] ^= 1;
    fs::write(&path, &bytes).unwrap();
    assert!(get(&store, A).is_none());
    put(&store, A, 1);
    fs::OpenOptions::new().write(true).open(object()).unwrap().set_len(12).unwrap();
    assert!(get(&store, A).is_none());
    put(&store, A, 1);
    fs::remove_file(object()).unwrap();
    assert!(get(&store, A).is_none());
    put(&store, A, 1);
    assert_eq!(get(&store, A).unwrap()[0], 1);
}

#[test]
fn restart_discards_interrupted_staging_publication_and_bad_index() {
    let (temp, store) = fixture();
    put(&store, A, 11);
    let root = store.root.clone();
    let interrupted = store.objects.join("stage-interrupted");
    fs::write(&interrupted, [1, 2]).unwrap();
    let flushed = store.objects.join("stage-flushed");
    let data = vec![12; LAYOUT.bytes().unwrap()];
    let header = Envelope::new(LAYOUT, &data).unwrap().encode();
    let raw = [&header[..], &data[..]].concat();
    fs::write(&flushed, &raw).unwrap();
    let published = store.path(&hash(&header));
    fs::write(&published, &raw).unwrap();
    drop(store);
    let restored = Store::open(&root, &[], DEFAULT_QUOTA).unwrap();
    drain(&restored);
    assert!(get(&restored, A).is_some());
    assert!(!interrupted.exists() && !flushed.exists() && !published.exists());
    drop(restored);
    fs::write(root.join(INDEX_FILES[0]), b"not a sqlite database").unwrap();
    let rebuilt = Store::open(&root, &[], DEFAULT_QUOTA).unwrap();
    drain(&rebuilt);
    assert!(get(&rebuilt, A).is_none());
    assert!(fs::read_dir(&rebuilt.objects).unwrap().next().is_none());
    drop(temp);
}

#[test]
fn reduced_quota_evicts_least_recent_and_waits_for_active_readers() {
    let (_temp, store) = fixture();
    put(&store, A, 11);
    put(&store, B, 22);
    put(&store, C, 33);
    assert!(get(&store, A).is_some());
    let mut state = store.lock().unwrap();
    let original = store.usage(&state).unwrap();
    let amount = store.charge((HEADER_BYTES + LAYOUT.bytes().unwrap()) as u64);
    state.quota = original - amount;
    drop(state);
    drain(&store);
    assert!(get(&store, B).is_none());
    assert!(get(&store, A).is_some() && get(&store, C).is_some());
    let content = hash(&Envelope::new(LAYOUT, &vec![11; LAYOUT.bytes().unwrap()]).unwrap().encode());
    store.lock().unwrap().pins.insert(content, 1);
    store.clear().unwrap();
    assert!(store.maintenance().unwrap() && store.path(&content).exists());
    store.lock().unwrap().pins.clear();
    drain(&store);
    assert!(!store.path(&content).exists());
    assert!(store.resize(0).is_err() && store.resize(21 * GIB).is_err());
    assert!(store.resize(GIB).is_ok());
}

#[test]
fn disabling_lower_quality_navigation_and_clear_reject_stale_operations() {
    let (_temp, store) = fixture();
    put(&store, A, 1);
    for action in ["disable", "low", "navigate", "clear"] {
        let stale = store.generation().unwrap();
        match action {
            "disable" => store.set_enabled(false).unwrap(),
            "low" => store.set_suspended(true).unwrap(),
            "navigate" => store.supersede().unwrap(),
            "clear" => store.clear().unwrap(),
            _ => unreachable!(),
        }
        assert!(store.read(stale, A, LAYOUT.bytes().unwrap()).unwrap().is_none());
        assert!(store.write(stale, B, LAYOUT, &vec![2; LAYOUT.bytes().unwrap()]).is_err());
        store.set_enabled(true).unwrap();
        store.set_suspended(false).unwrap();
        drain(&store);
        assert!(get(&store, B).is_none());
    }
    assert!(get(&store, A).is_none());
}

#[test]
fn interrupted_clear_stays_invalid_after_restart() {
    let (_temp, store) = fixture();
    let root = store.root.clone();
    put(&store, A, 1);
    store.clear().unwrap();
    drop(store);
    let reopened = Store::open(&root, &[], DEFAULT_QUOTA).unwrap();
    assert!(reopened.generation().is_none());
    drain(&reopened);
    assert!(get(&reopened, A).is_none());
}

#[test]
fn clear_during_read_and_staged_write_drops_deliveries_and_reservations() {
    let (_temp, store) = fixture();
    put(&store, A, 1);
    let epoch = store.generation().unwrap();
    let len = LAYOUT.bytes().unwrap();
    let pixels = store.read_with(epoch, A, len, || store.clear().unwrap()).unwrap();
    assert!(pixels.is_none());
    drain(&store);
    let epoch = store.generation().unwrap();
    let result = store.write_with(epoch, B, LAYOUT, &vec![2; len], || store.clear().unwrap());
    assert!(result.is_err());
    assert_eq!(store.lock().unwrap().reserved, 0);
    drain(&store);
    assert!(fs::read_dir(&store.objects).unwrap().next().is_none());
}

#[test]
fn roots_are_owned_local_independent_and_protect_catalogue_bytes() {
    let (temp, store) = fixture();
    let catalog = temp.path().join("catalog.sqlite");
    let journal = temp.path().join("journals");
    let catalogue_db = Connection::open(&catalog).unwrap();
    catalogue_db
        .execute_batch("PRAGMA journal_mode=WAL; CREATE TABLE history (body INTEGER); INSERT INTO history VALUES(42);")
        .unwrap();
    let catalogue_files = [catalog.clone(), catalog.with_extension("sqlite-wal"), catalog.with_extension("sqlite-shm")];
    let catalogue_before = catalogue_files.each_ref().map(|path| fs::read(path).unwrap());
    fs::create_dir(&journal).unwrap();
    let protected = [catalog.clone(), journal.clone()];
    assert!(Store::open(&journal.join("cache"), &protected, DEFAULT_QUOTA).is_err());
    assert!(Store::open(temp.path(), &protected, DEFAULT_QUOTA).is_err());
    assert!(Store::open(&store.objects.join("nested-cache"), &protected, DEFAULT_QUOTA).is_err());
    let foreign = temp.path().join("foreign");
    fs::create_dir(&foreign).unwrap();
    fs::write(foreign.join("keep"), b"keep").unwrap();
    assert!(Store::open(&foreign, &protected, DEFAULT_QUOTA).is_err());
    let junction = temp.path().join("junction");
    #[cfg(windows)]
    {
        let status = std::process::Command::new("cmd.exe")
            .args(["/D", "/C", "mklink", "/J"])
            .arg(&junction)
            .arg(&foreign)
            .output()
            .unwrap();
        assert!(status.status.success(), "could not create isolated junction");
    }
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(&foreign, &junction).unwrap();
    }
    assert!(Store::open(&junction.join("cache"), &protected, DEFAULT_QUOTA).is_err());
    assert!(Store::open(&junction, &protected, DEFAULT_QUOTA).is_err());
    put(&store, A, 1);
    let relocated = Store::open(&temp.path().join("relocated"), &protected, DEFAULT_QUOTA).unwrap();
    drain(&relocated);
    assert!(get(&relocated, A).is_none() && get(&store, A).is_some());
    relocated.clear().unwrap();
    drain(&relocated);
    assert_eq!(catalogue_files.map(|path| fs::read(path).unwrap()), catalogue_before);
    assert_eq!(fs::read(foreign.join("keep")).unwrap(), b"keep");
}

#[test]
fn refused_disk_reservations_and_permission_failures_preserve_index() {
    let (_temp, store) = fixture();
    assert_eq!(reserve(10 * GIB), 5 * GIB);
    assert_eq!(reserve(160 * GIB), 8 * GIB);
    assert_eq!(reserve(400 * GIB), 10 * GIB);
    put(&store, A, 5);
    let generation = store.generation().unwrap();
    let path = fs::read_dir(&store.objects).unwrap().next().unwrap().unwrap().path();
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        let locked = fs::OpenOptions::new().read(true).share_mode(0).open(&path).unwrap();
        assert!(store.read(generation, A, LAYOUT.bytes().unwrap()).is_err());
        drop(locked);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let saved = fs::metadata(&path).unwrap().permissions();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o000)).unwrap();
        // Non-root processes receive PermissionDenied and must preserve the index row.
        if fs::File::open(&path).is_err() {
            assert!(store.read(generation, A, LAYOUT.bytes().unwrap()).is_err());
        }
        fs::set_permissions(&path, saved).unwrap();
    }
    assert!(get(&store, A).is_some());
    store.lock().unwrap().reserved = 20 * GIB;
    assert!(store.write(generation, B, LAYOUT, &vec![7; LAYOUT.bytes().unwrap()]).is_err());
    store.lock().unwrap().reserved = 0;
    assert!(get(&store, B).is_none());
}

#[test]
fn linux_local_filesystem_allowlist_distinguishes_supported_and_unsafe_mounts() {
    use location::FsQualification::{Rejected, Unqualified, Verified, VerifiedLoopback};
    // Only exercised filesystems host a persistent cache (ext4, verified on WSL2).
    assert_eq!(location::fs_qualification(0xEF53), Verified);
    assert!(location::is_allowed_local_fs_type(0xEF53));
    // Btrfs and XFS passed the full suite on WSL2 loopback mounts (native pending).
    for loopback in [0x9123_683E, 0x5846_5342] {
        assert_eq!(location::fs_qualification(loopback), VerifiedLoopback, "0x{loopback:x}");
        assert!(location::is_allowed_local_fs_type(loopback));
    }
    // Recognized fixed local POSIX filesystems fail closed until qualified.
    for unqualified in [0x2FC1_2FC1, 0xF2F5_2010] {
        assert_eq!(location::fs_qualification(unqualified), Unqualified, "0x{unqualified:x}");
        assert!(!location::is_allowed_local_fs_type(unqualified), "expected 0x{unqualified:x} to fail closed");
    }
    // Network, FUSE, overlayfs, ntfs3, tmpfs, 9p, reiserfs, and unknown filesystems must be rejected
    for rejected in [
        0x6969,      // NFS
        0xFF53_4D42, // CIFS
        0xFE53_4D42, // SMB2
        0x6573_5546, // FUSE
        0x794C_7630, // OVERLAYFS
        0x7366_746E, // NTFS3
        0x0102_1994, // TMPFS
        0x0102_1997, // 9P
        0x5265_4973, // REISERFS
        0,
    ] {
        assert_eq!(location::fs_qualification(rejected), Rejected, "0x{rejected:x}");
        assert!(!location::is_allowed_local_fs_type(rejected), "expected 0x{rejected:x} to be rejected");
    }
}

#[test]
fn directory_link_count_accepts_btrfs_and_detects_only_removal() {
    // Btrfs reports nlink == 1 for every directory; ext4/XFS report 2 + subdirectories.
    for linked in [1, 2, 3, 65_000] {
        assert!(!location::directory_unlinked(linked), "nlink {linked} is still linked");
    }
    assert!(location::directory_unlinked(0));
}

#[cfg(target_os = "linux")]
#[test]
fn linux_cache_directory_permissions_symlink_protection_and_local_volume_checks() {
    use std::os::unix::fs::PermissionsExt;
    let temp = tempfile::tempdir().unwrap();
    let user_parent = temp.path().join("user-selected-parent");
    fs::create_dir(&user_parent).unwrap();
    fs::set_permissions(&user_parent, fs::Permissions::from_mode(0o755)).unwrap();

    let cache_root = user_parent.join("materials");
    let store = Store::open(&cache_root, &[], DEFAULT_QUOTA).unwrap();
    drain(&store);
    put(&store, A, 42);

    // User-selected parent permissions must never be modified.
    assert_eq!(fs::metadata(&user_parent).unwrap().permissions().mode() & 0o777, 0o755);
    // Owned cache root, objects subdir, and owned files must have owner-only permissions.
    assert_eq!(fs::metadata(&store.root).unwrap().permissions().mode() & 0o777, 0o700);
    assert_eq!(fs::metadata(&store.objects).unwrap().permissions().mode() & 0o777, 0o700);
    for file in ["owner", "writer.lock", INDEX_FILES[0]] {
        let mode = fs::metadata(store.root.join(file)).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600, "{file} expected 0600, got 0o{mode:o}");
    }
    let object_path = fs::read_dir(&store.objects).unwrap().next().unwrap().unwrap().path();
    assert_eq!(fs::metadata(&object_path).unwrap().permissions().mode() & 0o777, 0o600);

    // protect_directory refuses symlinks atomically via O_NOFOLLOW.
    let link = temp.path().join("dir-link");
    std::os::unix::fs::symlink(&store.root, &link).unwrap();
    assert!(location::protect_directory(&link).is_err());
    assert!(location::protect_directory(&store.root).is_ok());

    // Pre-existing group/world-writable cache root is rejected fail-closed.
    let unsafe_root = temp.path().join("world-writable");
    fs::create_dir(&unsafe_root).unwrap();
    fs::set_permissions(&unsafe_root, fs::Permissions::from_mode(0o777)).unwrap();
    assert!(Store::open(&unsafe_root, &[], DEFAULT_QUOTA).is_err());

    // volume reports non-zero capacity and allocation unit on local filesystem.
    let (free, total, block) = location::volume(&store.root).unwrap();
    assert!(total > 0 && block > 0 && free <= total);
}

#[cfg(target_os = "linux")]
#[test]
fn linux_root_directory_replacement_and_symlink_substitution_fail_closed() {
    use std::os::unix::fs::PermissionsExt;
    let (temp, store) = fixture();
    put(&store, A, 11);
    let epoch = store.generation().unwrap();
    let len = LAYOUT.bytes().unwrap();
    let payload = vec![99; len];

    let protected = temp.path().join("protected");
    fs::create_dir(&protected).unwrap();
    let sentinel = protected.join("keep.txt");
    fs::write(&sentinel, b"protected-sentinel").unwrap();

    // 1. Rename live cache root away and substitute a fresh 0700 directory with forged marker.
    let moved = temp.path().join("materials-moved");
    fs::rename(&store.root, &moved).unwrap();
    fs::create_dir(&store.root).unwrap();
    fs::set_permissions(&store.root, fs::Permissions::from_mode(0o700)).unwrap();
    fs::copy(moved.join("owner"), store.root.join("owner")).unwrap();
    fs::create_dir(store.root.join("objects")).unwrap();
    fs::set_permissions(store.root.join("objects"), fs::Permissions::from_mode(0o700)).unwrap();

    assert!(store.read(epoch, A, len).is_err());
    assert!(store.write(epoch, B, LAYOUT, &payload).is_err());
    assert!(store.storage_status().is_err());
    assert!(store.maintenance().is_err());
    assert!(store.clear().is_err());

    // 2. Replace cache root with a symlink pointing to a protected directory.
    fs::remove_dir_all(&store.root).unwrap();
    std::os::unix::fs::symlink(&protected, &store.root).unwrap();

    assert!(store.read(epoch, A, len).is_err());
    assert!(store.write(epoch, B, LAYOUT, &payload).is_err());
    assert!(store.storage_status().is_err());
    assert!(store.maintenance().is_err());
    assert!(store.clear().is_err());

    // Protected directory and sentinel file must remain completely untouched.
    assert_eq!(fs::read(&sentinel).unwrap(), b"protected-sentinel");
    assert_eq!(fs::read_dir(&protected).unwrap().count(), 1);
}

#[cfg(target_os = "linux")]
#[test]
fn linux_objects_subdir_and_object_and_sidecar_symlink_substitution_fail_closed() {
    let temp = tempfile::tempdir().unwrap();
    let protected = temp.path().join("protected");
    fs::create_dir(&protected).unwrap();
    let sentinel = protected.join("secret.bin");
    fs::write(&sentinel, b"do-not-read-or-delete").unwrap();

    // 1. Object `.mat` symlink substitution fails closed on read and clear without touching target.
    let store = Store::open(&temp.path().join("cache-a"), &[], DEFAULT_QUOTA).unwrap();
    drain(&store);
    put(&store, A, 22);
    let epoch = store.generation().unwrap();
    let len = LAYOUT.bytes().unwrap();
    let object_path = fs::read_dir(&store.objects).unwrap().next().unwrap().unwrap().path();
    fs::remove_file(&object_path).unwrap();
    std::os::unix::fs::symlink(&sentinel, &object_path).unwrap();

    assert!(store.read(epoch, A, len).is_err(), "symlinked object must fail closed on read");
    store.clear().unwrap();
    assert!(store.maintenance().is_err(), "symlinked object must fail closed on clear/maintenance");
    assert_eq!(fs::read(&sentinel).unwrap(), b"do-not-read-or-delete");
    assert!(object_path.symlink_metadata().unwrap().file_type().is_symlink());
    drop(store);

    // 2. `objects/` subdirectory replacement with symlink to protected dir fails closed.
    let store = Store::open(&temp.path().join("cache-b"), &[], DEFAULT_QUOTA).unwrap();
    drain(&store);
    put(&store, A, 33);
    let epoch = store.generation().unwrap();
    let payload = vec![44; len];
    fs::rename(&store.objects, temp.path().join("objects-moved")).unwrap();
    std::os::unix::fs::symlink(&protected, &store.objects).unwrap();

    assert!(store.read(epoch, A, len).is_err());
    assert!(store.write(epoch, B, LAYOUT, &payload).is_err());
    assert!(store.storage_status().is_err());
    assert!(store.maintenance().is_err());
    assert!(store.clear().is_err());
    assert_eq!(fs::read(&sentinel).unwrap(), b"do-not-read-or-delete");
    assert_eq!(fs::read_dir(&protected).unwrap().count(), 1);
    drop(store);

    // 3. SQLite sidecar symlink substitution fails closed before any DB operation.
    let store = Store::open(&temp.path().join("cache-c"), &[], DEFAULT_QUOTA).unwrap();
    drain(&store);
    put(&store, A, 55);
    let epoch = store.generation().unwrap();
    let payload = vec![66; len];
    std::os::unix::fs::symlink(&sentinel, store.root.join("index.sqlite-journal")).unwrap();

    assert!(store.read(epoch, A, len).is_err());
    assert!(store.write(epoch, B, LAYOUT, &payload).is_err());
    assert!(store.maintenance().is_err());
    assert!(store.clear().is_err());
    assert_eq!(fs::read(&sentinel).unwrap(), b"do-not-read-or-delete");
}

/// A write transaction (journal create, write and unlink) stays in the pinned
/// directory while the textual cache path names a decoy. The connection is
/// driven directly, bypassing `verify_store`. With a pathname open, SQLite's
/// own moved-file check refuses this static swap (SQLITE_READONLY_DBMOVED,
/// observed as a negative control); the anchor instead binds every journal
/// operation to the pinned inode, which also closes the window between that
/// check and the journal operations.
#[cfg(target_os = "linux")]
#[test]
fn linux_sqlite_index_stays_bound_to_pinned_directory_after_path_substitution() {
    use std::os::unix::fs::PermissionsExt;
    let (temp, store) = fixture();
    put(&store, A, 11);
    let root = store.root.clone();
    let moved = temp.path().join("materials-moved");
    fs::rename(&root, &moved).unwrap();
    fs::create_dir(&root).unwrap();
    fs::set_permissions(&root, fs::Permissions::from_mode(0o700)).unwrap();
    let decoy = rusqlite::Connection::open(root.join(INDEX_FILES[0])).unwrap();
    decoy.execute_batch("CREATE TABLE decoy(x); INSERT INTO decoy VALUES(1);").unwrap();
    drop(decoy);
    let decoy_bytes = fs::read(root.join(INDEX_FILES[0])).unwrap();

    {
        // A write transaction creates, writes, syncs and deletes the rollback journal.
        let mut state = store.lock().unwrap();
        let tx = state.db.transaction().unwrap();
        tx.execute("INSERT INTO objects VALUES(?1, 7, 1)", [C]).unwrap();
        // Mid-transaction the journal exists, and only inside the pinned directory.
        // A pathname-based open would have created it beside the decoy instead.
        assert!(moved.join(INDEX_FILES[1]).symlink_metadata().unwrap().is_file());
        assert!(!root.join(INDEX_FILES[1]).exists());
        tx.commit().unwrap();
        let reread: i64 =
            state.db.query_row("SELECT COUNT(*) FROM objects WHERE digest=?1", [C], |row| row.get(0)).unwrap();
        assert_eq!(reread, 1);
    }

    // The decoy at the textual path is byte-identical and gained no sidecar.
    assert_eq!(fs::read(root.join(INDEX_FILES[0])).unwrap(), decoy_bytes);
    assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
    // The pinned (moved) directory holds the committed row and no leftover journal.
    let pinned = rusqlite::Connection::open(moved.join(INDEX_FILES[0])).unwrap();
    let committed: i64 =
        pinned.query_row("SELECT COUNT(*) FROM objects WHERE digest=?1", [C], |row| row.get(0)).unwrap();
    assert_eq!(committed, 1);
    assert!(!moved.join(INDEX_FILES[1]).exists());
    // The public API still refuses to continue at a substituted path.
    assert!(store.storage_status().is_err());
    assert!(store.maintenance().is_err());
}

/// Hot-journal handling at open (`xAccess`, read-only probe, playback and the
/// journal unlink) happens in the pinned directory, never beside a decoy.
#[cfg(target_os = "linux")]
#[test]
fn linux_sqlite_hot_journal_recovery_runs_in_pinned_directory_not_decoy() {
    use std::os::unix::fs::PermissionsExt;
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("materials");
    drop(Store::open(&root, &[], DEFAULT_QUOTA).unwrap());
    let pinned = location::DirHandle::open(&root).unwrap();
    let moved = temp.path().join("materials-moved");
    fs::rename(&root, &moved).unwrap();
    fs::create_dir(&root).unwrap();
    fs::set_permissions(&root, fs::Permissions::from_mode(0o700)).unwrap();
    fs::copy(moved.join(INDEX_FILES[0]), root.join(INDEX_FILES[0])).unwrap();
    // A non-empty journal whose first byte is non-zero is treated as hot.
    let junk = b"not-a-valid-journal-header";
    fs::write(moved.join(INDEX_FILES[1]), junk).unwrap();
    fs::write(root.join(INDEX_FILES[1]), junk).unwrap();
    let decoy_index = fs::read(root.join(INDEX_FILES[0])).unwrap();

    let (_, dev, ino) = pinned.anchor_identity();
    let db = anchored_sqlite::open(pinned.keepalive(), dev, ino).unwrap();
    let tables: i64 = db
        .query_row("SELECT COUNT(*) FROM sqlite_master WHERE name IN ('objects','recipes','lifecycle')", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(tables, 3);
    drop(db);

    // Recovery consumed the pinned journal; the decoy is byte-identical.
    assert!(!moved.join(INDEX_FILES[1]).exists(), "hot journal in the pinned directory was not handled");
    assert_eq!(fs::read(root.join(INDEX_FILES[1])).unwrap(), junk);
    assert_eq!(fs::read(root.join(INDEX_FILES[0])).unwrap(), decoy_index);
}

/// Regression guard (the stock unix VFS also adds `O_NOFOLLOW`, so this does
/// not by itself distinguish anchored from pathname access).
#[cfg(target_os = "linux")]
#[test]
fn linux_sqlite_refuses_symlinked_journal_without_touching_its_target() {
    let (temp, store) = fixture();
    put(&store, A, 11);
    let sentinel = temp.path().join("sentinel.bin");
    fs::write(&sentinel, b"do-not-overwrite").unwrap();
    std::os::unix::fs::symlink(&sentinel, store.root.join(INDEX_FILES[1])).unwrap();
    let result = {
        let mut state = store.lock().unwrap();
        state.db.transaction().and_then(|tx| {
            tx.execute("INSERT INTO objects VALUES(?1, 7, 1)", [C])?;
            tx.commit()
        })
    };
    assert!(result.is_err(), "a symlinked rollback journal must not be followed");
    assert_eq!(fs::read(&sentinel).unwrap(), b"do-not-overwrite");
}

#[cfg(target_os = "linux")]
#[test]
fn linux_sqlite_anchor_fails_closed_on_identity_mismatch_and_releases_after_close() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("materials");
    let store = Store::open(&root, &[], DEFAULT_QUOTA).unwrap();
    let (fd, dev, ino) = store.root_dir.anchor_identity();
    anchored_sqlite::verify_anchor(fd, dev, ino).unwrap();
    assert!(anchored_sqlite::verify_anchor(fd, dev, ino.wrapping_add(1)).is_err());
    assert!(anchored_sqlite::verify_anchor(fd, dev.wrapping_add(1), ino).is_err());
    assert!(anchored_sqlite::open(store.root_dir.keepalive(), dev, ino.wrapping_add(1)).is_err());
    // The objects descriptor is a different directory, so it is not an index anchor.
    let (objects_fd, ..) = store.objects_dir.anchor_identity();
    assert!(anchored_sqlite::verify_anchor(objects_fd, dev, ino).is_err());
    // Two concurrent stores get distinct per-connection VFS bindings and cannot access each other's descriptors.
    let second_root = temp.path().join("materials-second");
    let second = Store::open(&second_root, &[], DEFAULT_QUOTA).unwrap();
    drain(&second);
    put(&second, C, 9);
    {
        let state_a = store.lock().unwrap();
        let state_b = second.lock().unwrap();
        let vfs_a = state_a.db.vfs_name().to_owned();
        let vfs_b = state_b.db.vfs_name().to_owned();
        assert_ne!(vfs_a, vfs_b);
        let (fd_b, ..) = second.root_dir.anchor_identity();
        let flags = rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE
            | rusqlite::OpenFlags::SQLITE_OPEN_CREATE
            | rusqlite::OpenFlags::SQLITE_OPEN_NOFOLLOW;
        assert!(rusqlite::Connection::open_with_flags_and_vfs(
            anchored_sqlite::index_path(fd_b),
            flags,
            vfs_a.as_c_str()
        )
        .is_err());
    }
    drop(second);
    // Closing the store releases the writer lease and unregisters its VFS; a reopen anchors afresh.
    let closed_vfs = store.lock().unwrap().db.vfs_name().to_owned();
    drop(store);
    // SAFETY: `sqlite3_vfs_find` accepts any valid NUL-terminated VFS name.
    assert!(unsafe { rusqlite::ffi::sqlite3_vfs_find(closed_vfs.as_ptr()) }.is_null());
    let reopened = Store::open(&root, &[], DEFAULT_QUOTA).unwrap();
    drain(&reopened);
    put(&reopened, B, 3);
    assert_eq!(get(&reopened, B).unwrap()[0], 3);
}

#[test]
fn sqlite_full_rejects_publication_and_reopens_with_committed_objects() {
    let (temp, store) = fixture();
    assert!(volume(&temp.path().join("unavailable")).is_err());
    put(&store, A, 11);
    {
        let state = store.lock().unwrap();
        let pages: u32 = state.db.pragma_query_value(None, "page_count", |row| row.get(0)).unwrap();
        state.db.pragma_update(None, "max_page_count", pages).unwrap();
    }
    let epoch = store.generation().unwrap();
    let mut rejected = None;
    for mark in 1u8..=254 {
        let recipe = hash(&[mark]);
        let payload = vec![mark; LAYOUT.bytes().unwrap()];
        if let Err(error) = store.write(epoch, recipe, LAYOUT, &payload) {
            assert!(error.to_string().contains("database or disk is full"), "{error}");
            assert!(get(&store, recipe).is_none());
            rejected = Some(recipe);
            break;
        }
    }
    let rejected = rejected.expect("the isolated SQLite page limit must force a full error");
    let root = store.root.clone();
    assert_eq!(store.lock().unwrap().reserved, 0);
    drop(store);
    let reopened = Store::open(&root, &[], DEFAULT_QUOTA).unwrap();
    drain(&reopened);
    assert!(get(&reopened, rejected).is_none());
    assert_eq!(get(&reopened, A).unwrap()[0], 11);
    let indexed: u32 =
        reopened.lock().unwrap().db.query_row("SELECT COUNT(*) FROM objects", [], |row| row.get(0)).unwrap();
    assert_eq!(fs::read_dir(&reopened.objects).unwrap().count(), indexed as usize);
}

#[test]
fn queue_priority_cancellation_and_read_coalescing_keep_hard_bounds() {
    tauri::async_runtime::block_on(async {
        use std::time::Duration;
        let (_temp, store) = fixture();
        put(&store, A, 31);
        let store = Arc::new(store);
        let gate = Scheduler::new(1);
        let slot = gate.acquire(Priority::Scene, true, format::MAX_PIXELS).await.unwrap();
        let background = tokio::spawn({
            let gate = gate.clone();
            async move { gate.acquire(Priority::Background, true, format::MAX_PIXELS).await.unwrap() }
        });
        tokio::time::sleep(Duration::from_millis(30)).await;
        assert!(gate.acquire(Priority::Background, true, format::MAX_PIXELS).await.is_err());
        let mut readers = Vec::new();
        for _ in 0..2 {
            let gate = gate.clone();
            let store = store.clone();
            readers.push(tokio::spawn(async move {
                let epoch = store.generation().unwrap();
                gate.read(store, epoch, A, LAYOUT.bytes().unwrap(), Priority::Selected).await.unwrap()
            }));
        }
        tokio::time::sleep(Duration::from_millis(30)).await;
        drop(slot);
        let first = tokio::time::timeout(Duration::from_secs(2), readers.remove(0)).await.unwrap().unwrap();
        let second = tokio::time::timeout(Duration::from_secs(2), readers.remove(0)).await.unwrap().unwrap();
        assert!(Arc::ptr_eq(&first, &second));
        assert!(first.as_ref().as_ref().iter().all(|&byte| byte == 31));
        const {
            assert!(3 * format::MAX_PIXELS <= STAGING_BYTES);
        }
        assert!(!background.is_finished());
        drop((first, second));
        let admitted = tokio::time::timeout(Duration::from_secs(2), background).await.unwrap().unwrap();
        drop(admitted);
        assert!(gate.acquire(Priority::Selected, false, LAYOUT.bytes().unwrap()).await.is_ok());
    });
}

#[test]
fn thirty_two_queued_reads_and_two_active_buffers_are_enforced() {
    tauri::async_runtime::block_on(async {
        use std::time::Duration;
        let gate = Scheduler::new(2);
        let bytes = format::MAX_PIXELS;
        let one = gate.acquire(Priority::Scene, false, bytes).await.unwrap();
        let two = gate.acquire(Priority::Scene, false, bytes).await.unwrap();
        let pending: Vec<_> = (0..32)
            .map(|_| {
                let gate = gate.clone();
                tokio::spawn(async move { gate.acquire(Priority::Background, false, bytes).await })
            })
            .collect();
        tokio::time::timeout(Duration::from_secs(2), async {
            while gate.counts().1 != 32 {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        assert_eq!(gate.counts(), (2, 32, 2 * bytes));
        assert!(gate.acquire(Priority::Selected, false, bytes).await.is_err());
        for task in pending {
            task.abort();
            assert!(task.await.err().unwrap().is_cancelled());
        }
        drop((one, two));
        assert_eq!(gate.counts(), (0, 0, 0));
    });
}
