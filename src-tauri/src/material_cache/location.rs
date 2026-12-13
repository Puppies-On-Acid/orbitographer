use std::{
    fs::{self, File},
    io,
    path::{Component, Path, PathBuf},
};

pub const GIB: u64 = 1024 * 1024 * 1024;
pub const DEFAULT_QUOTA: u64 = 5 * GIB;
const MARKER: &str = "orbitographer-material-cache-v1\n";

/// A catalogue or journal location must never be established inside an
/// Orbitographer-owned cache, including a cache left at a former location.
pub fn inside_cache(path: &Path) -> bool {
    path.ancestors().any(owned_directory)
}

pub fn owned_directory(directory: &Path) -> bool {
    use std::io::Read;
    let marker = directory.join("owner");
    let mut text = String::new();
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::fs::OpenOptionsExt;
        let Ok(file) = fs::OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC)
            .open(&marker)
        else {
            return false;
        };
        let Ok(meta) = file.metadata() else {
            return false;
        };
        meta.is_file()
            && !meta.file_type().is_symlink()
            && meta.len() == MARKER.len() as u64
            && file.take(MARKER.len() as u64 + 1).read_to_string(&mut text).is_ok()
            && text == MARKER
    }
    #[cfg(not(target_os = "linux"))]
    {
        check_path(&marker, false).is_ok_and(|meta| meta.len() == MARKER.len() as u64)
            && File::open(marker).and_then(|file| file.take(MARKER.len() as u64 + 1).read_to_string(&mut text)).is_ok()
            && text == MARKER
    }
}

pub fn check_path(path: &Path, directory: bool) -> io::Result<fs::Metadata> {
    validate_metadata(fs::symlink_metadata(path)?, directory)
}

fn validate_metadata(meta: fs::Metadata, directory: bool) -> io::Result<fs::Metadata> {
    #[cfg(windows)]
    let unsupported = {
        use std::os::windows::fs::MetadataExt;
        // Reparse, offline, recall on open or recall on data access.
        meta.file_attributes() & 0x0044_1400 != 0
    };
    #[cfg(not(windows))]
    let unsupported = meta.file_type().is_symlink();
    if unsupported || (directory && !meta.is_dir()) || (!directory && !meta.is_file()) {
        return Err(io::Error::other("Unsafe material cache path"));
    }
    Ok(meta)
}

#[cfg(target_os = "linux")]
fn validate_linux_owned_dir_metadata(meta: &fs::Metadata) -> io::Result<()> {
    use std::os::unix::fs::MetadataExt;
    if !meta.is_dir() || meta.file_type().is_symlink() {
        return Err(io::Error::other("Unsafe material cache directory"));
    }
    // SAFETY: `geteuid` is always safe and returns the process effective UID.
    let euid = unsafe { libc::geteuid() };
    if meta.uid() != euid {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "Cache directory is not owned by the current user",
        ));
    }
    if meta.mode() & 0o077 != 0 {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "Cache directory permissions must be owner-only (0700)",
        ));
    }
    Ok(())
}

/// Create an Orbitographer-owned private leaf directory on Unix with restrictive
/// `0700` permissions without ever `chmod`ing arbitrary user-selected parents.
/// Fails closed if the leaf is a symlink, not a directory, owned by another user,
/// or group/world accessible (and propagates permission errors rather than ignoring them).
pub fn ensure_private_app_dir(directory: &Path) -> io::Result<()> {
    #[cfg(not(target_os = "linux"))]
    {
        fs::create_dir_all(directory)
    }
    #[cfg(target_os = "linux")]
    {
        use std::os::{
            fd::AsRawFd,
            unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt},
        };
        if let Some(parent) = directory.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent)?;
            }
        }
        let created = match fs::DirBuilder::new().mode(0o700).create(directory) {
            Ok(()) => true,
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists => false,
            Err(err) => return Err(err),
        };
        let dir = fs::OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
            .open(directory)
            .map_err(|err| {
                if err.raw_os_error() == Some(libc::ELOOP) || err.raw_os_error() == Some(libc::ENOTDIR) {
                    io::Error::other("Application directory is not a regular directory")
                } else {
                    err
                }
            })?;
        let meta = dir.metadata()?;
        if !meta.is_dir() || meta.file_type().is_symlink() {
            return Err(io::Error::other("Application directory is not a regular directory"));
        }
        // SAFETY: `geteuid` is always safe.
        let euid = unsafe { libc::geteuid() };
        if meta.uid() != euid {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "Application directory is not owned by the current user",
            ));
        }
        let mode = meta.mode() & 0o7777;
        if created {
            if mode & 0o077 != 0 {
                return Err(io::Error::new(
                    io::ErrorKind::PermissionDenied,
                    "Application directory permissions are not owner-only",
                ));
            }
            return Ok(());
        }
        if mode & 0o022 != 0 {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "Application directory must not be group- or world-writable",
            ));
        }
        if mode & 0o077 != 0 {
            let tightened = (mode & 0o0700) as libc::mode_t;
            // SAFETY: `dir.as_raw_fd()` is an owned `O_DIRECTORY | O_NOFOLLOW` descriptor verified to be ours.
            if unsafe { libc::fchmod(dir.as_raw_fd(), tightened) } != 0 {
                return Err(io::Error::last_os_error());
            }
        }
        Ok(())
    }
}

fn normalized(path: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        PathBuf::from(path.to_string_lossy().to_lowercase())
    }
    #[cfg(not(windows))]
    {
        path.to_path_buf()
    }
}

pub fn claim(root: &Path, protected: &[PathBuf]) -> io::Result<PathBuf> {
    if !root.is_absolute() || root.file_name().is_none() || root.components().any(|c| c == Component::ParentDir) {
        return Err(io::Error::other("Invalid cache location"));
    }
    let parent = root.parent().expect("non-root path");
    for ancestor in parent.ancestors() {
        check_path(ancestor, true)?;
    }
    let parent = fs::canonicalize(parent)?;
    if inside_cache(&parent) {
        return Err(io::Error::other("Cache directories cannot be nested"));
    }
    let root = parent.join(root.file_name().expect("validated name"));
    let comparable = normalized(&root);
    let overlap = |path: &Path| {
        let other = normalized(path);
        comparable.starts_with(&other) || other.starts_with(&comparable)
    };
    for path in protected {
        let canonical = match fs::canonicalize(path) {
            Ok(path) => path,
            Err(err) if err.kind() == io::ErrorKind::NotFound => {
                let ancestor = path.ancestors().find(|ancestor| ancestor.exists()).ok_or(err)?;
                fs::canonicalize(ancestor)?.join(path.strip_prefix(ancestor).expect("ancestor prefix"))
            }
            Err(err) => return Err(err),
        };
        if overlap(&canonical) {
            return Err(io::Error::other("Cache overlaps a protected path"));
        }
    }
    for key in ["OneDrive", "OneDriveConsumer", "OneDriveCommercial"] {
        if std::env::var_os(key).and_then(|path| fs::canonicalize(path).ok()).is_some_and(|path| overlap(&path)) {
            return Err(io::Error::other("Cloud-managed cache location"));
        }
    }
    volume(&parent)?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        match fs::DirBuilder::new().mode(0o700).create(&root) {
            Ok(()) => {}
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists => {
                check_path(&root, true)?;
            }
            Err(err) => return Err(err),
        }
        #[cfg(target_os = "linux")]
        validate_linux_owned_dir_metadata(&fs::symlink_metadata(&root)?)?;
    }
    #[cfg(not(unix))]
    {
        match fs::create_dir(&root) {
            Ok(()) => {}
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists => {
                check_path(&root, true)?;
            }
            Err(err) => return Err(err),
        }
    }

    #[cfg(target_os = "linux")]
    {
        use std::io::Write;
        let dir = DirHandle::open(&root)?;
        match dir.stat_entry("owner") {
            Ok(_) => dir.verify_owner_marker()?,
            Err(err) if err.kind() == io::ErrorKind::NotFound => {
                if dir.read_dir()?.next().is_some() {
                    return Err(io::Error::other("Cache directory is unowned"));
                }
                let mut file = dir.create_new_regular("owner", 0o600)?;
                file.write_all(MARKER.as_bytes())?;
                file.sync_all()?;
                dir.sync()?;
                dir.verify_owner_marker()?;
            }
            Err(err) => return Err(err),
        }
    }

    #[cfg(not(target_os = "linux"))]
    {
        use std::io::Write;
        let marker = root.join("owner");
        if !marker.try_exists()? {
            if fs::read_dir(&root)?.next().is_some() {
                return Err(io::Error::other("Cache directory is unowned"));
            }
            let mut file = fs::OpenOptions::new().write(true).create_new(true).open(&marker)?;
            file.write_all(MARKER.as_bytes())?;
            file.sync_all()?;
        }
        if check_path(&marker, false)?.len() != MARKER.len() as u64 || fs::read_to_string(marker)? != MARKER {
            return Err(io::Error::other("Invalid cache ownership marker"));
        }
    }
    Ok(root)
}

pub fn reserve(total: u64) -> u64 {
    (total / 20).clamp(5 * GIB, 10 * GIB)
}

/// Pinned directory handle.
/// - Windows holds a delete-sharing-denied handle (`share_mode(3)`), preventing
///   external rename/replacement of the directory while open.
/// - Linux holds an `O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC` descriptor with
///   pinned `(st_dev, st_ino)` identity and performs all child file operations
///   through `*at()` syscalls. SQLite reaches the index only through the
///   `/proc/self/fd/<n>` anchor of this descriptor (`anchored_sqlite`), so no
///   cache operation re-resolves the textual path. `verify_live` still checks
///   that the textual path names the pinned directory, so a cache the user
///   moved or replaced stops being used (fail closed) instead of silently
///   continuing in its new location.
pub struct DirHandle {
    #[cfg(windows)]
    _file: File,
    #[cfg(windows)]
    path: PathBuf,
    #[cfg(target_os = "linux")]
    fd: std::sync::Arc<File>,
    #[cfg(target_os = "linux")]
    path: PathBuf,
    #[cfg(target_os = "linux")]
    dev: u64,
    #[cfg(target_os = "linux")]
    ino: u64,
}

#[cfg(target_os = "linux")]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FileId {
    pub dev: u64,
    pub ino: u64,
}

#[cfg(not(target_os = "linux"))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FileId;

#[cfg(target_os = "linux")]
fn validate_basename(name: &str) -> io::Result<std::ffi::CString> {
    if name.is_empty() || name == "." || name == ".." || name.contains('/') || name.contains('\0') {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "Invalid cache entry filename"));
    }
    std::ffi::CString::new(name)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "Invalid cache entry filename"))
}

#[cfg(target_os = "linux")]
fn random_stage_name() -> io::Result<String> {
    let mut bytes = [0u8; 12];
    getrandom::fill(&mut bytes).map_err(|err| io::Error::other(err.to_string()))?;
    let mut out = String::from("stage-");
    for byte in bytes {
        use std::fmt::Write;
        let _ = write!(&mut out, "{byte:02x}");
    }
    Ok(out)
}

#[cfg(windows)]
impl DirHandle {
    pub fn open(path: &Path) -> io::Result<Self> {
        Ok(Self { _file: protect_directory(path)?, path: path.to_path_buf() })
    }

    pub fn open_subdir(&self, name: &str) -> io::Result<Self> {
        let path = self.path.join(name);
        match fs::create_dir(&path) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                check_path(&path, true)?;
            }
            Err(error) => return Err(error),
        }
        Self::open(&path)
    }

    pub fn open_lock_file(&self, name: &str) -> io::Result<File> {
        let lock = self.path.join(name);
        if lock.try_exists()? {
            check_path(&lock, false)?;
        }
        fs::OpenOptions::new().write(true).create(true).truncate(false).open(lock)
    }

    pub fn verify_live(&self) -> io::Result<()> {
        Ok(())
    }

    pub fn verify_owner_marker(&self) -> io::Result<()> {
        Ok(())
    }

    pub fn verify_child_dir(&self, _name: &str, _child: &DirHandle) -> io::Result<()> {
        Ok(())
    }

    pub fn stat_regular(&self, name: &str) -> io::Result<u64> {
        Ok(check_path(&self.path.join(name), false)?.len())
    }

    pub fn pin_regular(&self, name: &str) -> io::Result<FileId> {
        let _ = check_path(&self.path.join(name), false)?;
        Ok(FileId)
    }

    pub fn verify_regular_id(&self, _name: &str, _expected: FileId) -> io::Result<()> {
        Ok(())
    }

    pub fn open_regular_readonly(&self, name: &str) -> io::Result<(File, u64)> {
        let path = self.path.join(name);
        let meta = check_path(&path, false)?;
        Ok((File::open(path)?, meta.len()))
    }

    pub fn unlink_regular(&self, name: &str) -> io::Result<()> {
        let path = self.path.join(name);
        check_path(&path, false)?;
        fs::remove_file(path)
    }

    pub fn unlink_regular_if_present(&self, name: &str) -> io::Result<()> {
        let path = self.path.join(name);
        match check_path(&path, false) {
            Ok(_) => fs::remove_file(path),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error),
        }
    }

    pub fn create_stage_file(&self) -> io::Result<StagedFile> {
        let temp = tempfile::Builder::new().prefix("stage-").tempfile_in(&self.path)?;
        Ok(StagedFile { temp })
    }

    pub fn read_dir(&self) -> io::Result<DirEntries> {
        Ok(DirEntries { inner: fs::read_dir(&self.path)? })
    }

    pub fn volume_info(&self) -> io::Result<(u64, u64, u64)> {
        volume(&self.path)
    }
}

#[cfg(target_os = "linux")]
impl DirHandle {
    pub fn open(path: &Path) -> io::Result<Self> {
        use std::os::unix::fs::MetadataExt;
        for ancestor in path.ancestors() {
            if !ancestor.as_os_str().is_empty() {
                check_path(ancestor, true)?;
            }
        }
        let fd = protect_directory(path)?;
        let meta = fd.metadata()?;
        validate_linux_owned_dir_metadata(&meta)?;
        Ok(Self { fd: std::sync::Arc::new(fd), path: path.to_path_buf(), dev: meta.dev(), ino: meta.ino() })
    }

    fn as_raw_fd(&self) -> libc::c_int {
        use std::os::fd::AsRawFd;
        self.fd.as_raw_fd()
    }

    /// Descriptor number and pinned identity for the anchored SQLite index.
    pub fn anchor_identity(&self) -> (libc::c_int, u64, u64) {
        (self.as_raw_fd(), self.dev, self.ino)
    }

    /// Another reference to the pinned descriptor. Whoever holds a connection
    /// opened through the descriptor's `/proc/self/fd` anchor must keep this
    /// alive until the connection is closed, so the descriptor number cannot be
    /// reused by an unrelated open in the meantime.
    pub fn keepalive(&self) -> std::sync::Arc<File> {
        std::sync::Arc::clone(&self.fd)
    }

    pub fn sync(&self) -> io::Result<()> {
        self.fd.sync_all()
    }

    pub fn open_subdir(&self, name: &str) -> io::Result<Self> {
        use std::os::{fd::FromRawFd, unix::fs::MetadataExt};
        let c_name = validate_basename(name)?;
        // SAFETY: `self.as_raw_fd()` is a live directory fd and `c_name` is a valid C string.
        let mk = unsafe { libc::mkdirat(self.as_raw_fd(), c_name.as_ptr(), 0o700) };
        if mk != 0 {
            let err = io::Error::last_os_error();
            if err.kind() != io::ErrorKind::AlreadyExists {
                return Err(err);
            }
        }
        // SAFETY: `openat` with `O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC` atomically rejects symlinks.
        let raw = unsafe {
            libc::openat(
                self.as_raw_fd(),
                c_name.as_ptr(),
                libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
            )
        };
        if raw < 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: `raw` is a freshly opened owned file descriptor.
        let fd = unsafe { File::from_raw_fd(raw) };
        let meta = fd.metadata()?;
        validate_linux_owned_dir_metadata(&meta)?;
        Ok(Self { fd: std::sync::Arc::new(fd), path: self.path.join(name), dev: meta.dev(), ino: meta.ino() })
    }

    pub fn open_lock_file(&self, name: &str) -> io::Result<File> {
        use std::os::{
            fd::{AsRawFd, FromRawFd},
            unix::fs::MetadataExt,
        };
        let c_name = validate_basename(name)?;
        // SAFETY: `openat` with `O_NOFOLLOW | O_NONBLOCK` never follows symlinks or blocks on FIFOs and creates `0600`.
        let raw = unsafe {
            libc::openat(
                self.as_raw_fd(),
                c_name.as_ptr(),
                libc::O_RDWR | libc::O_CREAT | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC,
                0o600 as libc::c_uint,
            )
        };
        if raw < 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: `raw` is a freshly opened owned descriptor.
        let file = unsafe { File::from_raw_fd(raw) };
        let meta = file.metadata()?;
        if !meta.is_file() || meta.file_type().is_symlink() {
            return Err(io::Error::other("Unsafe material cache lock file"));
        }
        // SAFETY: `geteuid` is always safe.
        if meta.uid() != unsafe { libc::geteuid() } {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "Cache lock file is not owned by the current user",
            ));
        }
        let mode = meta.mode() & 0o7777;
        if mode & 0o022 != 0 {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "Cache lock file must not be group- or world-writable",
            ));
        }
        if mode & 0o077 != 0 {
            // SAFETY: `file.as_raw_fd()` is a verified owned regular file descriptor.
            if unsafe { libc::fchmod(file.as_raw_fd(), 0o600) } != 0 {
                return Err(io::Error::last_os_error());
            }
        }
        Ok(file)
    }

    fn create_new_regular(&self, name: &str, mode: u32) -> io::Result<File> {
        use std::os::fd::FromRawFd;
        let c_name = validate_basename(name)?;
        // SAFETY: `openat` with `O_CREAT | O_EXCL | O_NOFOLLOW` atomically creates a new regular file inside `self.fd`.
        let raw = unsafe {
            libc::openat(
                self.as_raw_fd(),
                c_name.as_ptr(),
                libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL | libc::O_NOFOLLOW | libc::O_CLOEXEC,
                mode as libc::c_uint,
            )
        };
        if raw < 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: `raw` is a freshly opened owned descriptor.
        Ok(unsafe { File::from_raw_fd(raw) })
    }

    fn stat_entry(&self, name: &str) -> io::Result<libc::stat> {
        let c_name = validate_basename(name)?;
        let mut st = std::mem::MaybeUninit::<libc::stat>::zeroed();
        // SAFETY: `self.as_raw_fd()` is live, `c_name` is NUL-terminated, `st` is writable.
        let rc =
            unsafe { libc::fstatat(self.as_raw_fd(), c_name.as_ptr(), st.as_mut_ptr(), libc::AT_SYMLINK_NOFOLLOW) };
        if rc != 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: `fstatat` succeeded and initialized `st`.
        Ok(unsafe { st.assume_init() })
    }

    pub fn verify_live(&self) -> io::Result<()> {
        use std::os::unix::fs::MetadataExt;
        // 1. Verify our pinned fd itself is still linked, owned by us, and owner-only.
        let pinned = self.fd.metadata()?;
        validate_linux_owned_dir_metadata(&pinned)?;
        if directory_unlinked(pinned.nlink()) || pinned.dev() != self.dev || pinned.ino() != self.ino {
            return Err(io::Error::other("Material cache directory was removed or unlinked"));
        }
        // 2. Verify every path component currently on disk has no symlinks and resolves to our exact pinned (dev, ino).
        for ancestor in self.path.ancestors() {
            if !ancestor.as_os_str().is_empty() {
                check_path(ancestor, true)?;
            }
        }
        let reopened = protect_directory(&self.path)?;
        let live = reopened.metadata()?;
        validate_linux_owned_dir_metadata(&live)?;
        if live.dev() != self.dev || live.ino() != self.ino {
            return Err(io::Error::other("Material cache directory was renamed or replaced"));
        }
        Ok(())
    }

    pub fn verify_owner_marker(&self) -> io::Result<()> {
        use std::io::Read;
        let (file, len) = self.open_regular_readonly("owner")?;
        if len != MARKER.len() as u64 {
            return Err(io::Error::other("Invalid cache ownership marker"));
        }
        let mut text = String::new();
        file.take(MARKER.len() as u64 + 1).read_to_string(&mut text)?;
        if text != MARKER {
            return Err(io::Error::other("Invalid cache ownership marker"));
        }
        Ok(())
    }

    pub fn verify_child_dir(&self, name: &str, child: &DirHandle) -> io::Result<()> {
        let st = self.stat_entry(name)?;
        if (st.st_mode & libc::S_IFMT) != libc::S_IFDIR {
            return Err(io::Error::other("Material cache subdirectory was replaced"));
        }
        if st.st_dev != child.dev || st.st_ino != child.ino {
            return Err(io::Error::other("Material cache subdirectory identity changed"));
        }
        Ok(())
    }

    pub fn stat_regular(&self, name: &str) -> io::Result<u64> {
        let st = self.stat_entry(name)?;
        if (st.st_mode & libc::S_IFMT) != libc::S_IFREG {
            return Err(io::Error::other("Unsafe material cache path"));
        }
        Ok(st.st_size as u64)
    }

    pub fn pin_regular(&self, name: &str) -> io::Result<FileId> {
        use std::os::{fd::AsRawFd, unix::fs::MetadataExt};
        let (file, _) = self.open_regular_readonly(name)?;
        let meta = file.metadata()?;
        // SAFETY: `geteuid` is always safe.
        if meta.uid() != unsafe { libc::geteuid() } {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "Cache index is not owned by the current user",
            ));
        }
        // Restrict owned index file permissions to owner-only on the opened fd (no symlink TOCTOU).
        let mode = meta.mode() & 0o7777;
        if mode & 0o022 != 0 {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "Cache index file must not be group- or world-writable",
            ));
        }
        if mode & 0o077 != 0 {
            // SAFETY: `file.as_raw_fd()` is a verified owned regular file descriptor.
            if unsafe { libc::fchmod(file.as_raw_fd(), 0o600) } != 0 {
                return Err(io::Error::last_os_error());
            }
        }
        Ok(FileId { dev: meta.dev(), ino: meta.ino() })
    }

    pub fn verify_regular_id(&self, name: &str, expected: FileId) -> io::Result<()> {
        let st = self.stat_entry(name)?;
        if (st.st_mode & libc::S_IFMT) != libc::S_IFREG || st.st_dev != expected.dev || st.st_ino != expected.ino {
            return Err(io::Error::other("Material cache index file was replaced"));
        }
        Ok(())
    }

    pub fn open_regular_readonly(&self, name: &str) -> io::Result<(File, u64)> {
        use std::os::fd::FromRawFd;
        let c_name = validate_basename(name)?;
        // SAFETY: `openat` with `O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC` refuses symlinks and never blocks on FIFOs.
        let raw = unsafe {
            libc::openat(
                self.as_raw_fd(),
                c_name.as_ptr(),
                libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC,
            )
        };
        if raw < 0 {
            let err = io::Error::last_os_error();
            if err.raw_os_error() == Some(libc::ELOOP) {
                return Err(io::Error::other("Unsafe material cache path"));
            }
            return Err(err);
        }
        // SAFETY: `raw` is a freshly opened owned descriptor.
        let file = unsafe { File::from_raw_fd(raw) };
        let meta = file.metadata()?;
        if !meta.is_file() || meta.file_type().is_symlink() {
            return Err(io::Error::other("Unsafe material cache path"));
        }
        Ok((file, meta.len()))
    }

    pub fn unlink_regular(&self, name: &str) -> io::Result<()> {
        let _ = self.stat_regular(name)?;
        let c_name = validate_basename(name)?;
        // SAFETY: `self.as_raw_fd()` is live and `c_name` was verified regular (not dir/symlink).
        if unsafe { libc::unlinkat(self.as_raw_fd(), c_name.as_ptr(), 0) } != 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    pub fn unlink_regular_if_present(&self, name: &str) -> io::Result<()> {
        match self.stat_regular(name) {
            Ok(_) => self.unlink_regular(name),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error),
        }
    }

    pub fn create_stage_file(&self) -> io::Result<StagedFile> {
        for _ in 0..16 {
            let name = random_stage_name()?;
            match self.create_new_regular(&name, 0o600) {
                Ok(file) => {
                    return Ok(StagedFile { file, name, dir_fd: std::sync::Arc::clone(&self.fd), committed: false })
                }
                Err(err) if err.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(err) => return Err(err),
            }
        }
        Err(io::Error::other("Could not create material cache staging file"))
    }

    pub fn read_dir(&self) -> io::Result<DirEntries> {
        // SAFETY: clone our pinned directory fd via `openat(self.fd, ".", O_RDONLY | O_DIRECTORY | O_CLOEXEC)`
        // so `fdopendir` consumes an independent descriptor strictly bound to our pinned inode.
        let dot = c".";
        let raw = unsafe {
            libc::openat(self.as_raw_fd(), dot.as_ptr(), libc::O_RDONLY | libc::O_DIRECTORY | libc::O_CLOEXEC)
        };
        if raw < 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: `raw` is a fresh directory descriptor owned by `fdopendir`.
        let dir = unsafe { libc::fdopendir(raw) };
        let Some(ptr) = std::ptr::NonNull::new(dir) else {
            let err = io::Error::last_os_error();
            // SAFETY: `fdopendir` failed, so we still own `raw` and must close it.
            unsafe { libc::close(raw) };
            return Err(err);
        };
        Ok(DirEntries { dir: ptr })
    }

    pub fn volume_info(&self) -> io::Result<(u64, u64, u64)> {
        volume_fd(self.as_raw_fd())
    }
}

#[cfg(not(any(windows, target_os = "linux")))]
impl DirHandle {
    pub fn open(_path: &Path) -> io::Result<Self> {
        Err(io::Error::new(io::ErrorKind::Unsupported, "Cache directory protection is unsupported on this platform"))
    }
}

pub struct StagedFile {
    #[cfg(windows)]
    temp: tempfile::NamedTempFile,
    #[cfg(target_os = "linux")]
    file: File,
    #[cfg(target_os = "linux")]
    name: String,
    #[cfg(target_os = "linux")]
    dir_fd: std::sync::Arc<File>,
    #[cfg(target_os = "linux")]
    committed: bool,
}

impl StagedFile {
    pub fn write_all_and_sync(&mut self, header: &[u8], pixels: &[u8]) -> io::Result<()> {
        use std::io::Write;
        #[cfg(windows)]
        {
            self.temp.write_all(header)?;
            self.temp.write_all(pixels)?;
            self.temp.as_file().sync_all()
        }
        #[cfg(target_os = "linux")]
        {
            self.file.write_all(header)?;
            self.file.write_all(pixels)?;
            self.file.sync_all()
        }
    }

    #[cfg_attr(not(target_os = "linux"), allow(unused_mut))]
    pub fn publish_noclobber(mut self, dir: &DirHandle, final_name: &str) -> io::Result<()> {
        #[cfg(windows)]
        {
            let target = dir.path.join(final_name);
            drop(self.temp.persist_noclobber(target).map_err(|err| err.error)?);
            Ok(())
        }
        #[cfg(target_os = "linux")]
        {
            let c_stage = validate_basename(&self.name)?;
            let c_final = validate_basename(final_name)?;
            // SAFETY: `linkat` atomically links `stage` -> `final` inside the pinned `dir_fd` without overwriting
            // (`EEXIST` if `final` exists) and without following symlinks in the target path.
            let rc = unsafe { libc::linkat(dir.as_raw_fd(), c_stage.as_ptr(), dir.as_raw_fd(), c_final.as_ptr(), 0) };
            if rc != 0 {
                return Err(io::Error::last_os_error());
            }
            // Unlink the staging name; even if unlink fails, the object is already committed under `final_name`.
            // SAFETY: `c_stage` is a valid filename inside `dir.as_raw_fd()`.
            let _ = unsafe { libc::unlinkat(dir.as_raw_fd(), c_stage.as_ptr(), 0) };
            self.committed = true;
            let _ = dir.sync();
            Ok(())
        }
    }
}

#[cfg(target_os = "linux")]
impl Drop for StagedFile {
    fn drop(&mut self) {
        if !self.committed {
            use std::os::fd::AsRawFd;
            if let Ok(c_stage) = validate_basename(&self.name) {
                // SAFETY: `self.dir_fd` keeps the pinned directory descriptor alive until drop completes.
                unsafe {
                    libc::unlinkat(self.dir_fd.as_raw_fd(), c_stage.as_ptr(), 0);
                }
            }
        }
    }
}

pub struct DirEntries {
    #[cfg(windows)]
    inner: fs::ReadDir,
    #[cfg(target_os = "linux")]
    dir: std::ptr::NonNull<libc::DIR>,
}

// SAFETY: `DirEntries` is only ever accessed under `Store::state: Mutex<State>` (exclusive single-thread access).
#[cfg(target_os = "linux")]
unsafe impl Send for DirEntries {}

#[cfg(target_os = "linux")]
impl Drop for DirEntries {
    fn drop(&mut self) {
        // SAFETY: `self.dir` was opened by `fdopendir` and is closed exactly once here.
        unsafe {
            libc::closedir(self.dir.as_ptr());
        }
    }
}

impl Iterator for DirEntries {
    type Item = io::Result<String>;

    fn next(&mut self) -> Option<Self::Item> {
        #[cfg(windows)]
        {
            match self.inner.next()? {
                Ok(entry) => match entry.file_name().into_string() {
                    Ok(name) => Some(Ok(name)),
                    Err(_) => Some(Err(io::Error::other("Unexpected material object filename"))),
                },
                Err(err) => Some(Err(err)),
            }
        }
        #[cfg(target_os = "linux")]
        {
            use std::ffi::CStr;
            loop {
                // Clear errno before `readdir` to distinguish EOF from error.
                // SAFETY: `__errno_location` returns the thread-local errno pointer.
                unsafe { *libc::__errno_location() = 0 };
                // SAFETY: `self.dir` is a valid `DIR*` exclusively owned by `&mut self`.
                let ent = unsafe { libc::readdir(self.dir.as_ptr()) };
                if ent.is_null() {
                    let err = io::Error::last_os_error();
                    return (err.raw_os_error().unwrap_or(0) != 0).then_some(Err(err));
                }
                // SAFETY: `d_name` is a NUL-terminated C string within `dirent`.
                let c_name = unsafe { CStr::from_ptr((*ent).d_name.as_ptr()) };
                let bytes = c_name.to_bytes();
                if bytes == b"." || bytes == b".." {
                    continue;
                }
                return match std::str::from_utf8(bytes) {
                    Ok(name) => Some(Ok(name.to_owned())),
                    Err(_) => Some(Err(io::Error::other("Unexpected material object filename"))),
                };
            }
        }
    }
}

#[cfg(windows)]
pub fn protect_directory(path: &Path) -> io::Result<File> {
    use std::os::windows::fs::OpenOptionsExt;
    // Deny delete sharing and refuse a reparse point on the opened handle.
    // A path-only check would leave room for substitution before the open.
    let file = fs::OpenOptions::new().read(true).share_mode(3).custom_flags(0x0220_0000).open(path)?;
    validate_metadata(file.metadata()?, true)?;
    Ok(file)
}

#[cfg(windows)]
pub fn volume(path: &Path) -> io::Result<(u64, u64, u64)> {
    use std::os::windows::ffi::OsStrExt;
    use windows::{
        core::PCWSTR,
        Win32::Storage::FileSystem::{GetDiskFreeSpaceExW, GetDiskFreeSpaceW, GetDriveTypeW, GetVolumePathNameW},
    };
    let path: Vec<u16> = path.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    let mut volume = vec![0u16; 32768];
    let mut free = 0;
    let mut total = 0;
    let mut sectors = 0;
    let mut sector_bytes = 0;
    // NUL-terminated input and writable output buffers outlive each call.
    unsafe {
        GetVolumePathNameW(PCWSTR(path.as_ptr()), &mut volume).map_err(io::Error::other)?;
        if GetDriveTypeW(PCWSTR(volume.as_ptr())) != 3 {
            return Err(io::Error::other("Cache requires a fixed local volume"));
        }
        GetDiskFreeSpaceExW(PCWSTR(path.as_ptr()), Some(&mut free), Some(&mut total), None)
            .map_err(io::Error::other)?;
        GetDiskFreeSpaceW(PCWSTR(volume.as_ptr()), Some(&mut sectors), Some(&mut sector_bytes), None, None)
            .map_err(io::Error::other)?;
    }
    let cluster = u64::from(sectors) * u64::from(sector_bytes);
    if cluster == 0 {
        return Err(io::Error::other("Unknown cache allocation unit"));
    }
    Ok((free, total, cluster))
}

#[cfg(target_os = "linux")]
pub fn protect_directory(path: &Path) -> io::Result<File> {
    use std::os::unix::fs::OpenOptionsExt;
    // Refuse symlink substitution atomically on open and verify the opened descriptor.
    let file = fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
        .open(path)?;
    validate_metadata(file.metadata()?, true)?;
    Ok(file)
}

/// A removed directory reports a link count of zero. Any positive count is
/// still linked: ext4/XFS report `2 + subdirectories`, but Btrfs reports `1`
/// for every directory, so a `>= 2` test would reject every Btrfs cache.
/// Identity itself is guaranteed by the pinned `(st_dev, st_ino)` comparison.
#[cfg(any(target_os = "linux", test))]
pub(crate) fn directory_unlinked(nlink: u64) -> bool {
    nlink == 0
}

/// Persistent-cache qualification of a Linux filesystem (`statfs.f_type`).
#[cfg(any(target_os = "linux", test))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum FsQualification {
    /// Exercised end to end (read/write/restart, substitution regression tests).
    Verified,
    /// The full cache test suite passed on a WSL2 loopback mount of this
    /// filesystem. Enabled, but native Linux qualification is still pending.
    VerifiedLoopback,
    /// A fixed local POSIX filesystem expected to provide the required
    /// semantics, but not yet exercised. Fails closed until qualified.
    Unqualified,
    /// Unsuitable or unknown; always fails closed.
    Rejected,
}

/// Fixed local Linux POSIX block filesystems supporting Unix ownership and
/// permissions, `flock`, `O_NOFOLLOW`, atomic no-clobber `linkat`/`unlinkat`
/// and directory `fsync`.
///
/// - **Verified:** `ext4` (`0xEF53`, a magic shared with ext2/ext3, all served
///   by the ext4 driver), on WSL2 Ubuntu 22.04.5 LTS.
/// - **Verified on WSL2 loopback (native qualification pending):** `btrfs`
///   (`0x9123683E`; reports `nlink == 1` for every directory) and `xfs`
///   (`0x58465342`): the full material-cache suite passed on sparse-image
///   loop mounts (Issue #166 Checkpoint 3).
/// - **Unqualified (fail closed until exercised):** `f2fs` (`0xF2F52010`),
///   `zfs` (`0x2FC12FC1`).
/// - **Rejected:** network/remote (`NFS`, `CIFS`, `SMB2`, `9P`, `Ceph`, `AFS`),
///   `FUSE` (cloud/sshfs/encfs/ntfs-3g), `overlayfs` (backing layer unknown),
///   `ntfs3` (non-native Unix ownership/permissions), `tmpfs` (volatile RAM),
///   `reiserfs` and anything unrecognized.
#[cfg(any(target_os = "linux", test))]
pub(crate) fn fs_qualification(fs_type: i64) -> FsQualification {
    const EXT234: i64 = 0xEF53;
    const BTRFS: i64 = 0x9123_683E;
    const XFS: i64 = 0x5846_5342;
    const ZFS: i64 = 0x2FC1_2FC1;
    const F2FS: i64 = 0xF2F5_2010;
    match fs_type {
        EXT234 => FsQualification::Verified,
        BTRFS | XFS => FsQualification::VerifiedLoopback,
        ZFS | F2FS if qualifying_in_test(fs_type) => FsQualification::Verified,
        ZFS | F2FS => FsQualification::Unqualified,
        _ => FsQualification::Rejected,
    }
}

/// Test builds only: `ORBITOGRAPHER_TEST_QUALIFY_FS=<hex magic>` lets the cache
/// test suite exercise an UNQUALIFIED (never a rejected) filesystem, so its
/// behaviour can be measured before any promotion. Never compiled into a
/// shipped binary.
#[cfg(test)]
fn qualifying_in_test(fs_type: i64) -> bool {
    std::env::var("ORBITOGRAPHER_TEST_QUALIFY_FS")
        .ok()
        .and_then(|hex| i64::from_str_radix(hex.trim_start_matches("0x"), 16).ok())
        .is_some_and(|magic| magic == fs_type)
}

#[cfg(all(not(test), target_os = "linux"))]
fn qualifying_in_test(_: i64) -> bool {
    false
}

/// Only verified filesystems host a persistent cache (production checks use
/// `fs_qualification` directly so the unqualified case reports its reason).
#[cfg(test)]
pub(crate) fn is_allowed_local_fs_type(fs_type: i64) -> bool {
    matches!(fs_qualification(fs_type), FsQualification::Verified | FsQualification::VerifiedLoopback)
}

#[cfg(target_os = "linux")]
fn statfs_to_volume(stat: &libc::statfs) -> io::Result<(u64, u64, u64)> {
    match fs_qualification(stat.f_type) {
        FsQualification::Verified | FsQualification::VerifiedLoopback => {}
        FsQualification::Unqualified => {
            return Err(io::Error::other("The persistent material cache is not yet qualified on this Linux filesystem"))
        }
        FsQualification::Rejected => {
            return Err(io::Error::other("Cache requires a supported fixed local Linux filesystem"))
        }
    }
    let block = if stat.f_frsize > 0 { stat.f_frsize as u64 } else { stat.f_bsize as u64 };
    if block == 0 {
        return Err(io::Error::other("Unknown cache allocation unit"));
    }
    let free = stat.f_bavail.saturating_mul(block);
    let total = stat.f_blocks.saturating_mul(block);
    if total == 0 {
        return Err(io::Error::other("Unknown cache volume capacity"));
    }
    Ok((free, total, block))
}

#[cfg(target_os = "linux")]
fn volume_fd(fd: libc::c_int) -> io::Result<(u64, u64, u64)> {
    let mut stat = std::mem::MaybeUninit::<libc::statfs>::zeroed();
    // SAFETY: `fd` is an open directory descriptor and `stat` is a writable `libc::statfs` buffer.
    if unsafe { libc::fstatfs(fd, stat.as_mut_ptr()) } != 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: `fstatfs` succeeded and initialized `stat`.
    statfs_to_volume(&unsafe { stat.assume_init() })
}

#[cfg(target_os = "linux")]
pub fn volume(path: &Path) -> io::Result<(u64, u64, u64)> {
    use std::{ffi::CString, mem::MaybeUninit, os::unix::ffi::OsStrExt};
    let c_path = CString::new(path.as_os_str().as_bytes())
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "Invalid cache path"))?;
    let mut stat = MaybeUninit::<libc::statfs>::zeroed();
    // SAFETY: `c_path` is a valid NUL-terminated path and `stat` is a valid writable `libc::statfs` buffer.
    if unsafe { libc::statfs(c_path.as_ptr(), stat.as_mut_ptr()) } != 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: `statfs` succeeded and initialized `stat`.
    statfs_to_volume(&unsafe { stat.assume_init() })
}

#[cfg(not(any(windows, target_os = "linux")))]
pub fn volume(_: &Path) -> io::Result<(u64, u64, u64)> {
    Err(io::Error::new(io::ErrorKind::Unsupported, "Cache volume verification is unsupported on this platform"))
}

#[cfg(not(any(windows, target_os = "linux")))]
pub fn protect_directory(_: &Path) -> io::Result<File> {
    Err(io::Error::new(io::ErrorKind::Unsupported, "Cache directory protection is unsupported on this platform"))
}
