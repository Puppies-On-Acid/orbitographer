//! Linux: SQLite index access anchored to a single live pinned cache directory descriptor.
//!
//! The stock SQLite `unix` VFS addresses the index database, its rollback
//! journal and the directory it fsyncs purely by pathname, and its
//! `xFullPathname` (`unixFullPathname`, SQLite 3.54.1) re-resolves every
//! symbolic link in that pathname textually. Opening `<cache>/index.sqlite`
//! therefore re-walks every ancestor on each open, journal creation, hot
//! journal recovery, unlink and directory sync, so a directory renamed or
//! replaced between our identity checks and those operations could redirect
//! them.
//!
//! This module registers a per-connection non-default VFS (`orbitographer-anchored-<id>`)
//! copied from the stock `unix` VFS with four wrapped methods (`xFullPathname`,
//! `xOpen`, `xAccess`, `xDelete`). Using a `#[repr(C)]` wrapper around
//! `sqlite3_vfs` keeps stock `unix`'s `pAppData` untouched while binding every
//! callback strictly to THIS connection's single live `(fd, dev, ino)` anchor:
//!
//! - `xFullPathname` accepts ONLY the exact `/proc/self/fd/<this_fd>/index.sqlite`
//!   string (returned verbatim without resolving the procfs magic link).
//! - `xOpen`, `xAccess` and `xDelete` accept ONLY that exact index and its
//!   `-journal`, `-wal` and `-shm` sidecars (anonymous temp files are refused;
//!   `temp_store=MEMORY`), and reject every other descriptor number—including
//!   descriptors owned by other concurrent cache stores or unrelated open files.
//! - Every VFS callback verifies that the anchor is still active and `fstat(fd)`
//!   still reports a live directory (`nlink > 0`) with the exact pinned `(dev, ino)`.
//! - `AnchoredDb` enforces deterministic shutdown order: SQLite closes the
//!   connection while the VFS and descriptor remain live, then the VFS is
//!   unregistered and freed (or leaked without freeing if `sqlite3_close` were
//!   ever busy, preventing any use-after-free), and finally the `Arc<File>`
//!   directory handle drops so the descriptor number cannot be reused prematurely.
//!
//! Everything else (locking, I/O, sync, sector size) is the unmodified `unix`
//! implementation, and accepted names are passed through unchanged, so the
//! on-disk database and journal formats are unchanged.
//!
//! Threat model: protects against accidental concurrent directory moves or
//! replacement, other local UIDs, and crashes/hot-journal recovery. Malicious
//! same-UID processes and root remain explicitly out of scope.
use rusqlite::{ffi, Connection, OpenFlags};
use std::{
    ffi::{c_char, c_int, CStr, CString},
    fs::File,
    io,
    ops::{Deref, DerefMut},
    os::fd::AsRawFd,
    path::PathBuf,
    ptr::NonNull,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex, OnceLock,
    },
};

const ANCHOR_PREFIX: &[u8] = b"/proc/self/fd/";
const INDEX_NAME: &[u8] = b"index.sqlite";
/// `PROC_SUPER_MAGIC` from `linux/magic.h`.
const PROC_SUPER_MAGIC: i64 = 0x9fa0;

static NEXT_VFS_ID: AtomicU64 = AtomicU64::new(1);
static VFS_REGISTRY_LOCK: Mutex<()> = Mutex::new(());

type XOpen = unsafe extern "C" fn(
    *mut ffi::sqlite3_vfs,
    ffi::sqlite3_filename,
    *mut ffi::sqlite3_file,
    c_int,
    *mut c_int,
) -> c_int;
type XAccess = unsafe extern "C" fn(*mut ffi::sqlite3_vfs, *const c_char, c_int, *mut c_int) -> c_int;
type XDelete = unsafe extern "C" fn(*mut ffi::sqlite3_vfs, *const c_char, c_int) -> c_int;

/// The stock `unix` VFS and methods that every per-connection wrapper copies/delegates to.
struct UnixBase {
    template: ffi::sqlite3_vfs,
    open: XOpen,
    access: XAccess,
    delete: XDelete,
}

// SAFETY: `sqlite3_vfs` template holds only immutable function pointers and static
// `unix` VFS `pAppData` (`posixIoFinder` function pointer) copied from SQLite's
// process-global `unix` VFS.
unsafe impl Send for UnixBase {}
unsafe impl Sync for UnixBase {}

static UNIX_BASE: OnceLock<Result<UnixBase, String>> = OnceLock::new();

fn unix_base() -> io::Result<&'static UnixBase> {
    UNIX_BASE
        .get_or_init(|| {
            // SAFETY: `sqlite3_vfs_find` initializes SQLite and returns a static VFS or null.
            let base = unsafe { ffi::sqlite3_vfs_find(c"unix".as_ptr()) };
            if base.is_null() {
                return Err("SQLite unix VFS unavailable".into());
            }
            // SAFETY: `base` points to SQLite's static `unix` VFS; copying it preserves
            // `szOsFile`, `pAppData` (the locking-style finder) and every untouched method.
            let template = unsafe { *base };
            let (Some(open), Some(access), Some(delete)) = (template.xOpen, template.xAccess, template.xDelete) else {
                return Err("SQLite unix VFS lacks open/access/delete".into());
            };
            Ok(UnixBase { template, open, access, delete })
        })
        .as_ref()
        .map_err(|err| io::Error::other(err.clone()))
}

struct BoundAnchor {
    name: CString,
    fd: c_int,
    dev: u64,
    ino: u64,
    index_path: Vec<u8>,
    active: AtomicBool,
}

impl BoundAnchor {
    fn new(id: u64, fd: c_int, dev: u64, ino: u64) -> io::Result<Self> {
        let name = CString::new(format!("orbitographer-anchored-{id}"))
            .map_err(|_| io::Error::other("Invalid anchored VFS name"))?;
        let index_path = format!("/proc/self/fd/{fd}/index.sqlite").into_bytes();
        Ok(Self { name, fd, dev, ino, index_path, active: AtomicBool::new(true) })
    }

    fn matches_index(&self, bytes: &[u8]) -> bool {
        bytes == self.index_path.as_slice()
    }

    fn matches_index_or_sidecar(&self, bytes: &[u8]) -> bool {
        let Some(suffix) = bytes.strip_prefix(self.index_path.as_slice()) else {
            return false;
        };
        matches!(suffix, b"" | b"-journal" | b"-wal" | b"-shm")
    }

    fn verify_live_fd(&self) -> bool {
        if !self.active.load(Ordering::Acquire) || self.fd < 0 {
            return false;
        }
        let mut st = std::mem::MaybeUninit::<libc::stat>::zeroed();
        // SAFETY: `st` is a valid writable `libc::stat` buffer.
        if unsafe { libc::fstat(self.fd, st.as_mut_ptr()) } != 0 {
            return false;
        }
        // SAFETY: `fstat` succeeded and initialized `st`.
        let st = unsafe { st.assume_init() };
        (st.st_mode & libc::S_IFMT) == libc::S_IFDIR
            && st.st_dev == self.dev
            && st.st_ino == self.ino
            && st.st_nlink > 0
    }
}

/// `#[repr(C)]` wrapper so `vfs: *mut ffi::sqlite3_vfs` can be cast directly back
/// to `*const AnchoredVfs` without overwriting stock `unix`'s `pAppData`.
#[repr(C)]
struct AnchoredVfs {
    vfs: ffi::sqlite3_vfs,
    anchor: BoundAnchor,
}

/// Pure syntactic check retained for validation and unit testing:
/// `/proc/self/fd/<canonical non-negative int>/index.sqlite`.
#[cfg(test)]
pub(crate) fn is_anchored_index_path(bytes: &[u8]) -> bool {
    let Some(rest) = bytes.strip_prefix(ANCHOR_PREFIX) else {
        return false;
    };
    let Some(slash) = rest.iter().position(|byte| *byte == b'/') else {
        return false;
    };
    let (fd, name) = (&rest[..slash], &rest[slash + 1..]);
    let canonical_number = !fd.is_empty() && fd.len() <= 10 && (fd == b"0" || fd[0] != b'0');
    canonical_number && fd.iter().all(u8::is_ascii_digit) && name == INDEX_NAME
}

/// The anchored path for the index inside the directory open as `fd`.
pub(crate) fn index_path(fd: c_int) -> PathBuf {
    debug_assert!(fd >= 0);
    let _ = (ANCHOR_PREFIX, INDEX_NAME);
    PathBuf::from(format!("/proc/self/fd/{fd}/index.sqlite"))
}

/// # Safety
/// `vfs` must be null or point to the `vfs` field of a live `AnchoredVfs`.
unsafe fn anchor_from_vfs<'a>(vfs: *mut ffi::sqlite3_vfs) -> Option<&'a BoundAnchor> {
    if vfs.is_null() {
        return None;
    }
    // SAFETY: `AnchoredVfs` is `#[repr(C)]` with `vfs` as its first field.
    Some(unsafe { &(*vfs.cast::<AnchoredVfs>()).anchor })
}

/// `xFullPathname` that accepts ONLY this connection's exact pinned index path
/// while its live directory descriptor matches `(dev, ino)` and never resolves
/// the procfs magic link into a textual path.
unsafe extern "C" fn anchored_full_pathname(
    vfs: *mut ffi::sqlite3_vfs,
    name: *const c_char,
    n_out: c_int,
    out: *mut c_char,
) -> c_int {
    if name.is_null() || out.is_null() || n_out <= 0 {
        return ffi::SQLITE_CANTOPEN;
    }
    // SAFETY: `vfs` is our `AnchoredVfs` registered for this connection.
    let Some(anchor) = (unsafe { anchor_from_vfs(vfs) }) else {
        return ffi::SQLITE_CANTOPEN;
    };
    // SAFETY: SQLite passes a NUL-terminated database name.
    let bytes = unsafe { CStr::from_ptr(name) }.to_bytes();
    if !anchor.matches_index(bytes) || !anchor.verify_live_fd() || bytes.len() >= n_out as usize {
        return ffi::SQLITE_CANTOPEN;
    }
    // SAFETY: `out` has room for `n_out` bytes and `bytes.len() + 1 <= n_out`.
    unsafe {
        std::ptr::copy_nonoverlapping(bytes.as_ptr(), out.cast::<u8>(), bytes.len());
        *out.add(bytes.len()) = 0;
    }
    ffi::SQLITE_OK
}

/// # Safety
/// `vfs` must be null or point to a live `AnchoredVfs`; `name` must be null or NUL-terminated.
unsafe fn accepted_for_vfs(vfs: *mut ffi::sqlite3_vfs, name: *const c_char) -> bool {
    if name.is_null() {
        return false;
    }
    // SAFETY: guaranteed by caller.
    let Some(anchor) = (unsafe { anchor_from_vfs(vfs) }) else {
        return false;
    };
    // SAFETY: non-null NUL-terminated C string from SQLite.
    let bytes = unsafe { CStr::from_ptr(name) }.to_bytes();
    anchor.matches_index_or_sidecar(bytes) && anchor.verify_live_fd()
}

unsafe extern "C" fn anchored_open(
    vfs: *mut ffi::sqlite3_vfs,
    name: ffi::sqlite3_filename,
    file: *mut ffi::sqlite3_file,
    flags: c_int,
    out_flags: *mut c_int,
) -> c_int {
    // SAFETY: SQLite passes our `AnchoredVfs` and null or NUL-terminated `name`.
    match unix_base() {
        Ok(unix) if unsafe { accepted_for_vfs(vfs, name) } => unsafe { (unix.open)(vfs, name, file, flags, out_flags) },
        _ => ffi::SQLITE_CANTOPEN,
    }
}

unsafe extern "C" fn anchored_access(
    vfs: *mut ffi::sqlite3_vfs,
    name: *const c_char,
    flags: c_int,
    out: *mut c_int,
) -> c_int {
    // SAFETY: SQLite passes our `AnchoredVfs` and NUL-terminated `name`.
    match unix_base() {
        Ok(unix) if unsafe { accepted_for_vfs(vfs, name) } => unsafe { (unix.access)(vfs, name, flags, out) },
        _ => ffi::SQLITE_IOERR_ACCESS,
    }
}

unsafe extern "C" fn anchored_delete(vfs: *mut ffi::sqlite3_vfs, name: *const c_char, sync_dir: c_int) -> c_int {
    // SAFETY: SQLite passes our `AnchoredVfs` and NUL-terminated `name`.
    match unix_base() {
        Ok(unix) if unsafe { accepted_for_vfs(vfs, name) } => unsafe { (unix.delete)(vfs, name, sync_dir) },
        _ => ffi::SQLITE_IOERR_DELETE,
    }
}

struct VfsRegistration {
    ptr: NonNull<AnchoredVfs>,
}

// SAFETY: `AnchoredVfs` is only accessed through SQLite's VFS callbacks while
// the owning `AnchoredDb` is alive, and unregistered/freed only after the
// connection has been closed cleanly.
unsafe impl Send for VfsRegistration {}

impl VfsRegistration {
    fn register(fd: c_int, dev: u64, ino: u64) -> io::Result<Self> {
        let base = unix_base()?;
        let id = NEXT_VFS_ID.fetch_add(1, Ordering::Relaxed);
        let anchor = BoundAnchor::new(id, fd, dev, ino)?;
        let mut boxed = Box::new(AnchoredVfs { vfs: base.template, anchor });
        boxed.vfs.pNext = std::ptr::null_mut();
        boxed.vfs.zName = boxed.anchor.name.as_ptr();
        boxed.vfs.xFullPathname = Some(anchored_full_pathname);
        boxed.vfs.xOpen = Some(anchored_open);
        boxed.vfs.xAccess = Some(anchored_access);
        boxed.vfs.xDelete = Some(anchored_delete);
        let raw = Box::into_raw(boxed);
        let rc = {
            let _guard = VFS_REGISTRY_LOCK.lock().map_err(|_| io::Error::other("SQLite VFS registry lock poisoned"))?;
            // SAFETY: `raw` is a valid heap-allocated `AnchoredVfs` whose first field is
            // `sqlite3_vfs`; `0` keeps the default VFS unchanged.
            unsafe { ffi::sqlite3_vfs_register(raw.cast::<ffi::sqlite3_vfs>(), 0) }
        };
        if rc != ffi::SQLITE_OK {
            // SAFETY: registration failed so SQLite retained no pointer to `raw`.
            drop(unsafe { Box::from_raw(raw) });
            return Err(io::Error::other(format!("Anchored SQLite VFS registration failed ({rc})")));
        }
        // SAFETY: `Box::into_raw` never returns null.
        Ok(Self { ptr: unsafe { NonNull::new_unchecked(raw) } })
    }

    fn vfs_name(&self) -> &CStr {
        // SAFETY: `self.ptr` is live until `VfsRegistration` is unregistered and dropped.
        unsafe { &self.ptr.as_ref().anchor.name }
    }

    fn unregister_without_freeing(self) {
        let ptr = self.ptr;
        std::mem::forget(self);
        // SAFETY: `ptr` is live; deactivate and unregister so no future lookup can find it.
        // Intentionally leaked when `sqlite3_close` could not confirm immediate teardown.
        unsafe {
            ptr.as_ref().anchor.active.store(false, Ordering::Release);
            let _guard = VFS_REGISTRY_LOCK.lock();
            ffi::sqlite3_vfs_unregister(ptr.as_ptr().cast::<ffi::sqlite3_vfs>());
        }
    }
}

impl Drop for VfsRegistration {
    fn drop(&mut self) {
        let raw = self.ptr.as_ptr();
        // SAFETY: caller (`AnchoredDb::drop` or failed `open`) guarantees SQLite holds no
        // open connection referencing this VFS. Mark inactive, unregister, then free.
        unsafe {
            (*raw).anchor.active.store(false, Ordering::Release);
            let _guard = VFS_REGISTRY_LOCK.lock();
            ffi::sqlite3_vfs_unregister(raw.cast::<ffi::sqlite3_vfs>());
            drop(Box::from_raw(raw));
        }
    }
}

/// SQLite connection bound to a single pinned cache directory descriptor via a
/// dedicated per-connection VFS.
///
/// Shutdown order is strictly enforced in `Drop`:
/// 1. `conn.close()` completes while both the VFS and directory descriptor are live.
/// 2. The per-connection VFS is deactivated, unregistered, and freed (or leaked
///    without freeing if `close()` ever reported busy, avoiding any UAF).
/// 3. `_anchor_fd` (`Arc<File>`) drops last so the descriptor number cannot be
///    closed or reused while SQLite or the VFS could still reference it.
pub(crate) struct AnchoredDb {
    conn: Option<Connection>,
    registration: Option<VfsRegistration>,
    _anchor_fd: Arc<File>,
}

impl AnchoredDb {
    #[cfg(test)]
    pub(crate) fn vfs_name(&self) -> &CStr {
        self.registration.as_ref().expect("registration alive while AnchoredDb is alive").vfs_name()
    }
}

impl Deref for AnchoredDb {
    type Target = Connection;

    fn deref(&self) -> &Self::Target {
        self.conn.as_ref().expect("connection alive until drop")
    }
}

impl DerefMut for AnchoredDb {
    fn deref_mut(&mut self) -> &mut Self::Target {
        self.conn.as_mut().expect("connection alive until drop")
    }
}

impl Drop for AnchoredDb {
    fn drop(&mut self) {
        let closed_cleanly = match self.conn.take() {
            Some(conn) => match conn.close() {
                Ok(()) => true,
                Err((conn, _)) => {
                    // Defensive fallback: if SQLite could not finalize immediately, keep
                    // the VFS allocation alive while unregistering it so SQLite cannot UAF.
                    if let Some(reg) = self.registration.take() {
                        reg.unregister_without_freeing();
                    }
                    drop(conn);
                    false
                }
            },
            None => true,
        };
        if closed_cleanly {
            drop(self.registration.take());
        }
        // `_anchor_fd` drops automatically after `Drop::drop` returns.
    }
}

/// Fail closed unless `/proc/self/fd/<fd>` is a procfs magic link that the
/// kernel resolves to exactly the pinned directory `(dev, ino)`.
pub(crate) fn verify_anchor(fd: c_int, dev: u64, ino: u64) -> io::Result<()> {
    use std::os::unix::fs::MetadataExt;
    if fd < 0 {
        return Err(io::Error::other("Invalid material cache directory descriptor"));
    }
    // The directory holding the magic links must itself be procfs.
    let fd_dir = c"/proc/self/fd";
    let mut proc_stat = std::mem::MaybeUninit::<libc::statfs>::zeroed();
    // SAFETY: `fd_dir` is NUL-terminated and `proc_stat` is a writable `statfs` buffer.
    if unsafe { libc::statfs(fd_dir.as_ptr(), proc_stat.as_mut_ptr()) } != 0 {
        return Err(io::Error::other("Material cache index anchor unavailable (/proc is not mounted)"));
    }
    // SAFETY: `statfs` succeeded and initialized `proc_stat`.
    if unsafe { proc_stat.assume_init() }.f_type != PROC_SUPER_MAGIC {
        return Err(io::Error::other("Material cache index anchor is not procfs"));
    }
    // `metadata` follows the magic link to the open directory description.
    let resolved = std::fs::metadata(format!("/proc/self/fd/{fd}"))?;
    if !resolved.is_dir() || resolved.dev() != dev || resolved.ino() != ino || resolved.nlink() == 0 {
        return Err(io::Error::other("Material cache index anchor does not resolve to the pinned directory"));
    }
    Ok(())
}

/// Open the index through a per-connection anchored VFS bound strictly to
/// `anchor_fd`'s descriptor number and `(dev, ino)` identity.
pub(crate) fn open(anchor_fd: Arc<File>, dev: u64, ino: u64) -> rusqlite::Result<AnchoredDb> {
    let unavailable = |error: io::Error| {
        rusqlite::Error::SqliteFailure(ffi::Error::new(ffi::SQLITE_CANTOPEN), Some(error.to_string()))
    };
    let fd = anchor_fd.as_raw_fd();
    verify_anchor(fd, dev, ino).map_err(unavailable)?;
    let registration = VfsRegistration::register(fd, dev, ino).map_err(unavailable)?;
    let flags = OpenFlags::SQLITE_OPEN_READ_WRITE
        | OpenFlags::SQLITE_OPEN_CREATE
        | OpenFlags::SQLITE_OPEN_NO_MUTEX
        | OpenFlags::SQLITE_OPEN_NOFOLLOW;
    let conn = Connection::open_with_flags_and_vfs(index_path(fd), flags, registration.vfs_name())?;
    Ok(AnchoredDb { conn: Some(conn), registration: Some(registration), _anchor_fd: anchor_fd })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::MetadataExt;

    fn open_dir_handle(path: &std::path::Path) -> (Arc<File>, c_int, u64, u64) {
        use std::os::unix::fs::OpenOptionsExt;
        let file = std::fs::OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
            .open(path)
            .unwrap();
        let meta = file.metadata().unwrap();
        let fd = file.as_raw_fd();
        (Arc::new(file), fd, meta.dev(), meta.ino())
    }

    #[test]
    fn anchored_full_pathname_syntax_accepts_only_canonical_index_name() {
        assert!(is_anchored_index_path(b"/proc/self/fd/7/index.sqlite"));
        assert!(is_anchored_index_path(b"/proc/self/fd/0/index.sqlite"));
        assert!(is_anchored_index_path(b"/proc/self/fd/1234567890/index.sqlite"));
        for rejected in [
            &b"/var/tmp/cache/index.sqlite"[..],
            b"/proc/self/fd/7/index.sqlite-journal",
            b"/proc/self/fd/7/../7/index.sqlite",
            b"/proc/self/fd/7/./index.sqlite",
            b"/proc/self/fd/7//index.sqlite",
            b"/proc/self/fd//index.sqlite",
            b"/proc/self/fd/07/index.sqlite",
            b"/proc/self/fd/7a/index.sqlite",
            b"/proc/self/fd/12345678901/index.sqlite",
            b"/proc/1/fd/7/index.sqlite",
            b"/proc/self/fd/7/objects/index.sqlite",
            b"/proc/self/fd/7",
            b"index.sqlite",
            b"",
        ] {
            assert!(!is_anchored_index_path(rejected), "{}", String::from_utf8_lossy(rejected));
        }
    }

    #[test]
    fn bound_anchor_restricts_operations_to_exact_bound_descriptor_and_sidecars() {
        let dir = tempfile::tempdir().unwrap();
        let (handle, fd, dev, ino) = open_dir_handle(dir.path());
        let anchor = BoundAnchor::new(99, fd, dev, ino).unwrap();

        for suffix in ["", "-journal", "-wal", "-shm"] {
            let own = format!("/proc/self/fd/{fd}/index.sqlite{suffix}");
            assert!(anchor.matches_index_or_sidecar(own.as_bytes()), "{own}");
        }
        // Any OTHER descriptor number—even syntactically valid—must be refused.
        let other_fd = fd + 1;
        for suffix in ["", "-journal", "-wal", "-shm"] {
            let foreign = format!("/proc/self/fd/{other_fd}/index.sqlite{suffix}");
            assert!(!anchor.matches_index_or_sidecar(foreign.as_bytes()), "{foreign}");
        }
        for rejected in [
            format!("/proc/self/fd/{fd}/index.sqlite-mj0123ABCD"),
            format!("/proc/self/fd/{fd}/index.sqlite-journal-journal"),
            format!("/proc/self/fd/{fd}/other.sqlite-journal"),
            "/var/tmp/cache/index.sqlite-journal".into(),
            "/tmp/etilqs_0123456789abcdef".into(),
            String::new(),
        ] {
            assert!(!anchor.matches_index_or_sidecar(rejected.as_bytes()), "{rejected}");
        }
        assert!(anchor.verify_live_fd());
        drop(handle);
    }

    #[test]
    fn per_connection_vfs_rejects_foreign_live_descriptors_and_unregisters_on_drop() {
        let dir_a = tempfile::tempdir().unwrap();
        let dir_b = tempfile::tempdir().unwrap();
        let (handle_a, fd_a, dev_a, ino_a) = open_dir_handle(dir_a.path());
        let (handle_b, fd_b, dev_b, ino_b) = open_dir_handle(dir_b.path());
        assert_ne!(fd_a, fd_b);

        let db_a = open(handle_a, dev_a, ino_a).unwrap();
        let db_b = open(handle_b, dev_b, ino_b).unwrap();
        db_a.execute_batch("CREATE TABLE t (x INTEGER); INSERT INTO t VALUES (1);").unwrap();
        db_b.execute_batch("CREATE TABLE t (x INTEGER); INSERT INTO t VALUES (2);").unwrap();

        let vfs_name_a = db_a.vfs_name().to_owned();
        let vfs_name_b = db_b.vfs_name().to_owned();
        assert_ne!(vfs_name_a, vfs_name_b);

        // SAFETY: `vfs_name_a` is currently registered while `db_a` is alive.
        let vfs_ptr_a = unsafe { ffi::sqlite3_vfs_find(vfs_name_a.as_ptr()) };
        assert!(!vfs_ptr_a.is_null());

        // Cross-descriptor attack: try opening B's live `/proc/self/fd/<fd_b>/index.sqlite` through A's VFS.
        let flags = OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE | OpenFlags::SQLITE_OPEN_NOFOLLOW;
        let cross_open = Connection::open_with_flags_and_vfs(index_path(fd_b), flags, vfs_name_a.as_c_str());
        assert!(cross_open.is_err(), "VFS A must refuse B's live descriptor");

        // Direct VFS callback checks: xFullPathname, xAccess, xDelete must reject B's fd and anonymous null.
        let foreign_index = CString::new(format!("/proc/self/fd/{fd_b}/index.sqlite")).unwrap();
        let foreign_journal = CString::new(format!("/proc/self/fd/{fd_b}/index.sqlite-journal")).unwrap();
        let own_index = CString::new(format!("/proc/self/fd/{fd_a}/index.sqlite")).unwrap();
        let mut out = vec![0 as c_char; 64];
        let mut res_out: c_int = -1;
        // SAFETY: valid live `vfs_ptr_a` and buffers.
        unsafe {
            assert_eq!(anchored_full_pathname(vfs_ptr_a, own_index.as_ptr(), 64, out.as_mut_ptr()), ffi::SQLITE_OK);
            assert_eq!(CStr::from_ptr(out.as_ptr()), own_index.as_c_str());
            // Output buffer too small for NUL terminator must fail closed.
            let exact = own_index.to_bytes().len() as c_int;
            assert_eq!(
                anchored_full_pathname(vfs_ptr_a, own_index.as_ptr(), exact, out.as_mut_ptr()),
                ffi::SQLITE_CANTOPEN
            );
            // Foreign descriptor must be refused by all four callbacks.
            assert_eq!(
                anchored_full_pathname(vfs_ptr_a, foreign_index.as_ptr(), 64, out.as_mut_ptr()),
                ffi::SQLITE_CANTOPEN
            );
            assert_eq!(anchored_access(vfs_ptr_a, foreign_journal.as_ptr(), 0, &mut res_out), ffi::SQLITE_IOERR_ACCESS);
            assert_eq!(anchored_delete(vfs_ptr_a, foreign_journal.as_ptr(), 0), ffi::SQLITE_IOERR_DELETE);
            // Null anonymous temp file and null VFS must fail closed.
            assert!(!accepted_for_vfs(vfs_ptr_a, std::ptr::null()));
            assert!(!accepted_for_vfs(std::ptr::null_mut(), own_index.as_ptr()));
        }

        // Concurrent connections remain completely isolated.
        assert_eq!(db_a.query_row("SELECT x FROM t", [], |r| r.get::<_, i64>(0)).unwrap(), 1);
        assert_eq!(db_b.query_row("SELECT x FROM t", [], |r| r.get::<_, i64>(0)).unwrap(), 2);

        // Dropping `db_a` unregisters VFS A cleanly while VFS B stays active.
        drop(db_a);
        // SAFETY: `sqlite3_vfs_find` accepts any valid C string.
        assert!(unsafe { ffi::sqlite3_vfs_find(vfs_name_a.as_ptr()) }.is_null(), "VFS A must unregister on drop");
        assert!(!unsafe { ffi::sqlite3_vfs_find(vfs_name_b.as_ptr()) }.is_null(), "VFS B must remain active");

        // Reopening B after A dropped continues cleanly; dropping B unregisters VFS B too.
        assert_eq!(db_b.query_row("SELECT x FROM t", [], |r| r.get::<_, i64>(0)).unwrap(), 2);
        drop(db_b);
        assert!(unsafe { ffi::sqlite3_vfs_find(vfs_name_b.as_ptr()) }.is_null(), "VFS B must unregister on drop");
    }

    #[test]
    fn vfs_fails_closed_when_bound_directory_is_unlinked_or_identity_mismatches() {
        let dir = tempfile::tempdir().unwrap();
        let sub = dir.path().join("ephemeral");
        std::fs::create_dir(&sub).unwrap();
        let (handle, fd, dev, ino) = open_dir_handle(&sub);

        // Wrong inode/dev fails closed at open and in live-fd verification.
        assert!(open(Arc::clone(&handle), dev, ino.wrapping_add(1)).is_err());
        assert!(open(Arc::clone(&handle), dev.wrapping_add(1), ino).is_err());

        // Unlinking the empty directory sets nlink == 0 -> live-fd check fails closed.
        let anchor = BoundAnchor::new(100, fd, dev, ino).unwrap();
        assert!(anchor.verify_live_fd());
        std::fs::remove_dir(&sub).unwrap();
        assert!(!anchor.verify_live_fd(), "unlinked directory (nlink == 0) must fail closed");
        assert!(verify_anchor(fd, dev, ino).is_err());
        drop(handle);
    }
}
