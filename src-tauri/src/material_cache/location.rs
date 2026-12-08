use std::{
    fs, io,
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
    check_path(&marker, false).is_ok_and(|meta| meta.len() == MARKER.len() as u64)
        && fs::File::open(marker).and_then(|file| file.take(MARKER.len() as u64 + 1).read_to_string(&mut text)).is_ok()
        && text == MARKER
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
    use std::io::Write;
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
    match fs::create_dir(&root) {
        Ok(()) => {}
        Err(err) if err.kind() == io::ErrorKind::AlreadyExists => {
            check_path(&root, true)?;
        }
        Err(err) => return Err(err),
    }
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
    Ok(root)
}

pub fn reserve(total: u64) -> u64 {
    (total / 20).clamp(5 * GIB, 10 * GIB)
}

#[cfg(windows)]
pub fn protect_directory(path: &Path) -> io::Result<fs::File> {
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

#[cfg(not(windows))]
pub fn volume(_: &Path) -> io::Result<(u64, u64, u64)> {
    Err(io::Error::new(io::ErrorKind::Unsupported, "Cache volume verification requires Windows"))
}

#[cfg(not(windows))]
pub fn protect_directory(_: &Path) -> io::Result<fs::File> {
    Err(io::Error::new(io::ErrorKind::Unsupported, "Cache directory protection requires Windows"))
}
