//! Scoped, opt-in cleanup for the Windows Beta uninstaller.
use crate::material_cache::{
    app_local_path,
    format::{hash, parse_hex, Envelope, HEADER_BYTES},
    location::{check_path, owned_directory, protect_directory},
};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    os::windows::{
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    },
    path::Path,
};
use windows::Win32::{
    Foundation::HANDLE,
    Storage::FileSystem::{FileDispositionInfo, SetFileInformationByHandle, FILE_DISPOSITION_INFO},
};

const RESET_NAME: &str = "reset-view-preferences";
const RESET_MARKER: &[u8] = b"Orbitographer view preferences reset v1\n";

fn unsafe_path() -> io::Error {
    io::Error::other("Unrecognized Orbitographer storage")
}

/// Keep the actual ancestor handles open without delete sharing for the
/// operation. A directory junction or inaccessible ancestor stops cleanup.
fn pin_tree(directory: &Path) -> io::Result<Vec<File>> {
    if !directory.is_absolute() || directory.components().any(|part| matches!(part, std::path::Component::ParentDir)) {
        return Err(unsafe_path());
    }
    directory.ancestors().collect::<Vec<_>>().into_iter().rev().map(protect_directory).collect()
}

/// Verify and delete the same file handle. Omit write and delete sharing and
/// open the reparse entry itself so a path substitution cannot retarget it.
fn erase_verified(path: &Path, verify: impl FnOnce(&mut File) -> io::Result<bool>) -> io::Result<()> {
    match check_path(path, false) {
        Ok(_) => {}
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(err) => return Err(err),
    }
    let mut file = OpenOptions::new().access_mode(0x8001_0000).share_mode(1).custom_flags(0x0020_0000).open(path)?;
    let meta = file.metadata()?;
    if !meta.is_file() || meta.file_attributes() & 0x0044_1400 != 0 || !verify(&mut file)? {
        return Err(unsafe_path());
    }
    let disposition = FILE_DISPOSITION_INFO { DeleteFile: true };
    // The file remains open until after the disposition has been set.
    unsafe {
        SetFileInformationByHandle(
            HANDLE(file.as_raw_handle()),
            FileDispositionInfo,
            (&disposition as *const FILE_DISPOSITION_INFO).cast(),
            size_of::<FILE_DISPOSITION_INFO>() as u32,
        )
        .map_err(io::Error::other)
    }
}

fn regular_bytes(file: &mut File, limit: usize) -> io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    file.take(limit as u64 + 1).read_to_end(&mut bytes)?;
    if bytes.len() > limit {
        return Err(unsafe_path());
    }
    Ok(bytes)
}

fn clear_default_cache(app_local: &Path) -> io::Result<()> {
    let root = app_local_path(app_local);
    let objects = root.join("objects");
    match fs::symlink_metadata(&root) {
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(()),
        other => {
            other?;
        }
    }
    let _directories = pin_tree(&objects)?;
    if !owned_directory(&root) {
        return Err(unsafe_path());
    }
    let lock = root.join("writer.lock");
    check_path(&lock, false)?;
    let lease = OpenOptions::new().read(true).write(true).share_mode(1).custom_flags(0x0020_0000).open(lock)?;
    if !lease.metadata()?.is_file() || lease.metadata()?.file_attributes() & 0x0044_1400 != 0 {
        return Err(unsafe_path());
    }
    lease.try_lock().map_err(io::Error::other)?;

    let mut incomplete = false;
    for entry in fs::read_dir(objects)? {
        let entry = entry?;
        let name = entry.file_name();
        let Some(key) = name.to_str().and_then(|s| s.strip_suffix(".mat")).and_then(parse_hex) else { continue };
        // A filename is not proof of ownership. Authenticate the format and
        // encoded content against the immutable object's name and header.
        let erased = erase_verified(&entry.path(), |file| {
            let mut header = [0; HEADER_BYTES];
            file.read_exact(&mut header)?;
            let material = Envelope::decode(&header)?;
            let length = material.layout.bytes()? as u64;
            if hash(&header) != key || file.metadata()?.len() != length + HEADER_BYTES as u64 {
                return Ok(false);
            }
            let mut decoded = Sha256::new();
            io::copy(&mut file.take(length), &mut decoded)?;
            Ok(<[u8; 32]>::from(decoded.finalize()) == material.decoded)
        });
        incomplete |= erased.is_err();
    }
    if incomplete {
        Err(unsafe_path())
    } else {
        Ok(())
    }
}

fn reset_preferences(config: &Path) -> io::Result<()> {
    let _directories = match pin_tree(config) {
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(()),
        other => other?,
    };
    let marker = config.join(RESET_NAME);
    match OpenOptions::new().write(true).create_new(true).open(&marker) {
        Ok(mut file) => {
            file.write_all(RESET_MARKER)?;
            file.sync_all()?;
        }
        Err(err) if err.kind() == io::ErrorKind::AlreadyExists => {
            check_path(&marker, false)?;
            if regular_bytes(&mut File::open(marker)?, RESET_MARKER.len())? != RESET_MARKER {
                return Err(unsafe_path());
            }
        }
        Err(err) => return Err(err),
    }
    erase_verified(&config.join(crate::material_service::CONFIG), |file| {
        let bytes = regular_bytes(file, 64 * 1024)?;
        Ok(crate::material_service::is_owned_preferences(&bytes))
    })
}

pub fn cleanup_mode(identifier: &str) -> Option<bool> {
    let mut args = std::env::args_os().skip(1);
    if args.next().as_deref() != Some(std::ffi::OsStr::new("--uninstall-orbitographer-data")) {
        return None;
    }
    let Some(choice) = args.next() else { return Some(false) };
    if args.next().is_some() || cfg!(debug_assertions) || identifier != "dev.orbitographer.beta" {
        return Some(false);
    }
    let config = dirs::config_dir().map(|dir| dir.join(identifier));
    let local = dirs::data_local_dir().map(|dir| dir.join(identifier));
    Some(match choice.to_str() {
        Some("settings") => config.is_some_and(|dir| reset_preferences(&dir).is_ok()),
        Some("cache") => local.is_some_and(|dir| clear_default_cache(&dir).is_ok()),
        _ => false,
    })
}

pub fn pending_reset(config: &Path) -> bool {
    let marker = config.join(RESET_NAME);
    check_path(&marker, false).is_ok()
        && File::open(marker)
            .and_then(|mut file| regular_bytes(&mut file, RESET_MARKER.len()))
            .is_ok_and(|bytes| bytes == RESET_MARKER)
}

pub fn acknowledge_reset(config: &Path) -> io::Result<()> {
    let _directories = pin_tree(config)?;
    erase_verified(&config.join(RESET_NAME), |file| Ok(regular_bytes(file, RESET_MARKER.len())? == RESET_MARKER))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::material_cache::{
        format::{Kind, Layout},
        Store, DEFAULT_QUOTA,
    };

    #[test]
    fn optional_settings_cleanup_keeps_the_connection_and_every_exploration_file() {
        let temp = tempfile::tempdir().unwrap();
        let config = temp.path();
        for name in [
            "orbitographer.sqlite3",
            "orbitographer.sqlite3-wal",
            "orbitographer.sqlite3-shm",
            "catalogue-backup.sqlite3",
            "Journal.01.log",
            "data-connection.json",
            "unrelated.txt",
        ] {
            fs::write(config.join(name), name).unwrap();
        }
        let prefs = config.join(crate::material_service::CONFIG);
        fs::write(&prefs, r#"{"enabled":true,"capacityGib":10,"folder":null}"#).unwrap();
        assert!(!pending_reset(config));
        reset_preferences(config).unwrap();
        assert!(!prefs.exists());
        assert!(pending_reset(config));
        acknowledge_reset(config).unwrap();
        assert!(!pending_reset(config));
        for name in [
            "orbitographer.sqlite3",
            "orbitographer.sqlite3-wal",
            "orbitographer.sqlite3-shm",
            "catalogue-backup.sqlite3",
            "Journal.01.log",
            "data-connection.json",
            "unrelated.txt",
        ] {
            assert_eq!(fs::read(config.join(name)).unwrap(), name.as_bytes());
        }
        fs::write(&prefs, b"unrelated data in a settings filename").unwrap();
        assert!(reset_preferences(config).is_err());
        assert_eq!(fs::read(prefs).unwrap(), b"unrelated data in a settings filename");
    }

    #[test]
    fn optional_default_cache_cleanup_removes_verified_pixels_and_preserves_other_bytes() {
        let temp = tempfile::tempdir().unwrap();
        let app_local = temp.path().join("identity");
        fs::create_dir(&app_local).unwrap();
        let root = app_local_path(&app_local);
        let active = Store::open(&root, &[], DEFAULT_QUOTA).unwrap();
        while active.maintenance().unwrap() {}
        let layout = Layout { kind: Kind::Gas, width: 128, height: 64 };
        active.write(active.generation().unwrap(), [1; 32], layout, &vec![7; layout.bytes().unwrap()]).unwrap();
        let object = fs::read_dir(root.join("objects")).unwrap().next().unwrap().unwrap().path();
        assert!(clear_default_cache(&app_local).is_err());
        assert!(object.exists());
        drop(active);
        let custom = temp.path().join("custom");
        fs::create_dir(&custom).unwrap();
        let kept = custom.join(object.file_name().unwrap());
        fs::copy(&object, &kept).unwrap();
        let foreign = root.join("objects").join(format!("{}.mat", "f".repeat(64)));
        fs::write(&foreign, b"foreign catalogue").unwrap();
        let journal = root.join("objects").join("Journal.01.log");
        let sidecar = root.join("index.sqlite-wal");
        for path in [&journal, &sidecar] {
            fs::write(path, b"preserve").unwrap();
        }
        assert!(clear_default_cache(&app_local).is_err());
        assert!(!object.exists());
        assert!(kept.is_file());
        assert_eq!(fs::read(foreign).unwrap(), b"foreign catalogue");
        assert_eq!(fs::read(journal).unwrap(), b"preserve");
        assert_eq!(fs::read(sidecar).unwrap(), b"preserve");
        assert!(root.join("index.sqlite").is_file());
    }

    #[test]
    fn cleanup_does_not_claim_unowned_roots_or_traverse_a_junction() {
        let temp = tempfile::tempdir().unwrap();
        let app = temp.path().join("identity");
        fs::create_dir(&app).unwrap();
        clear_default_cache(&app).unwrap();
        let foreign = temp.path().join("foreign");
        fs::create_dir(&foreign).unwrap();
        fs::create_dir(foreign.join("objects")).unwrap();
        fs::write(foreign.join("keep"), b"unrelated").unwrap();
        let root = app_local_path(&app);
        let result = std::process::Command::new("cmd.exe")
            .args(["/D", "/C", "mklink", "/J"])
            .arg(&root)
            .arg(&foreign)
            .output()
            .unwrap();
        assert!(result.status.success());
        assert!(protect_directory(&root).is_err(), "a pinned handle must reject the junction itself");
        assert!(clear_default_cache(&app).is_err());
        assert_eq!(fs::read(foreign.join("keep")).unwrap(), b"unrelated");
    }
}
