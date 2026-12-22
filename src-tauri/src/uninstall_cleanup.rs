//! Scoped, opt-in cleanup for the Windows Beta uninstaller.
use crate::{
    external_data::service as community,
    material_cache::{
        app_local_path,
        format::{hash, parse_hex, Envelope, HEADER_BYTES},
        location::{check_path, owned_directory, protect_directory},
    },
};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Seek, Write},
    os::windows::{
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    },
    path::Path,
};
use windows::Win32::{
    Foundation::HANDLE,
    Storage::FileSystem::{
        FileDispositionInfo, GetFileInformationByHandle, SetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
        FILE_DISPOSITION_INFO,
    },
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

/// Withdraw the community-data opt-in; the stored data is never touched. The
/// file is rewritten through the handle that was verified, so a path
/// substitution cannot retarget the write, and a file with a second name is
/// refused. An interrupted write leaves the old file or an unreadable one,
/// which the app treats as off.
fn switch_off_community_data(config: &Path) -> io::Result<()> {
    let path = config.join(community::CONFIG);
    match check_path(&path, false) {
        Ok(_) => {}
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(err) => return Err(err),
    }
    let mut file = OpenOptions::new().read(true).write(true).share_mode(1).custom_flags(0x0020_0000).open(path)?;
    let meta = file.metadata()?;
    let mut links = BY_HANDLE_FILE_INFORMATION::default();
    // The handle is open and the output structure outlives the call.
    unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut links).map_err(io::Error::other)? };
    if !meta.is_file() || meta.file_attributes() & 0x0044_1400 != 0 || links.nNumberOfLinks != 1 {
        return Err(unsafe_path());
    }
    let bytes = regular_bytes(&mut file, community::MAX_CONFIG_BYTES)?;
    let next = community::switched_off_preferences(&bytes).ok_or_else(unsafe_path)?;
    if next != bytes {
        file.rewind()?;
        file.write_all(&next)?;
        file.set_len(next.len() as u64)?;
        file.sync_all()?;
    }
    Ok(())
}

fn reset_preferences(config: &Path) -> io::Result<()> {
    let _directories = match pin_tree(config) {
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(()),
        other => other?,
    };
    // Each is attempted whatever happens to the other; either failure is reported.
    let community = switch_off_community_data(config);
    let view = reset_view_and_cache_preferences(config);
    community.and(view)
}

fn reset_view_and_cache_preferences(config: &Path) -> io::Result<()> {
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
    fn optional_settings_cleanup_turns_community_data_off_and_keeps_its_limit_folder_and_store() {
        let temp = tempfile::tempdir().unwrap();
        let config = temp.path().join("config");
        let folder = temp.path().join("chosen");
        fs::create_dir(&config).unwrap();
        fs::create_dir(&folder).unwrap();
        let stores = [config.join("community-data.sqlite3"), folder.join("community-data.sqlite3")];
        for store in &stores {
            fs::write(store, b"stored answers").unwrap();
        }
        let prefs = config.join(community::CONFIG);
        let written = serde_json::json!({"enabled": true, "limitMib": 250, "folder": folder});
        fs::write(&prefs, serde_json::to_vec_pretty(&written).unwrap()).unwrap();
        reset_preferences(&config).unwrap();
        let after = fs::read(&prefs).unwrap();
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&after).unwrap(),
            serde_json::json!({"enabled": false, "limitMib": 250, "folder": folder})
        );
        let status = community::CommunityData::new(&config).status(None);
        assert_eq!((status.enabled, status.limit_mib, status.custom_location), (false, 250, true));
        for store in &stores {
            assert_eq!(fs::read(store).unwrap(), b"stored answers");
        }
        // Repeating it changes nothing, and an off file is left byte for byte.
        reset_preferences(&config).unwrap();
        assert_eq!(fs::read(&prefs).unwrap(), after);
        let spaced = br#"{ "enabled": false, "limitMib": 0 }"#;
        fs::write(&prefs, spaced).unwrap();
        reset_preferences(&config).unwrap();
        assert_eq!(fs::read(&prefs).unwrap(), spaced);
        // A missing file is success and none is created.
        fs::remove_file(&prefs).unwrap();
        reset_preferences(&config).unwrap();
        assert!(!prefs.exists());
    }

    #[test]
    fn unrecognized_community_files_are_left_untouched_and_do_not_stop_the_other_cleanup() {
        let temp = tempfile::tempdir().unwrap();
        let config = temp.path();
        let prefs = config.join(community::CONFIG);
        let cache = config.join(crate::material_service::CONFIG);
        let owned_cache = r#"{"enabled":true,"capacityGib":10,"folder":null}"#;
        let long = format!(r#"{{"enabled":true,"limitMib":0}}{}"#, " ".repeat(community::MAX_CONFIG_BYTES));
        for foreign in [
            "unrelated data",
            r#"{"enabled":true}"#,
            r#"{"enabled":true,"limitMib":0,"surprise":1}"#,
            r#"{"enabled":true,"limitMib":100001}"#,
            long.as_str(),
        ] {
            fs::write(&prefs, foreign).unwrap();
            fs::write(&cache, owned_cache).unwrap();
            assert!(reset_preferences(config).is_err(), "{foreign}");
            assert_eq!(fs::read_to_string(&prefs).unwrap(), foreign);
            assert!(!cache.exists(), "the material-cache preferences are still removed");
        }
        fs::remove_file(&prefs).unwrap();
        fs::create_dir(&prefs).unwrap();
        assert!(reset_preferences(config).is_err());
        assert!(prefs.is_dir());
        fs::remove_dir(&prefs).unwrap();
        // The reverse: a foreign cache file does not stop community data going off.
        fs::write(&prefs, r#"{"enabled":true,"limitMib":0}"#).unwrap();
        fs::write(&cache, b"foreign").unwrap();
        assert!(reset_preferences(config).is_err());
        assert_eq!(fs::read(&cache).unwrap(), b"foreign");
        assert!(!community::CommunityData::new(config).status(None).enabled);
    }

    #[test]
    fn a_community_file_with_a_second_name_is_not_rewritten() {
        let temp = tempfile::tempdir().unwrap();
        let config = temp.path().join("config");
        fs::create_dir(&config).unwrap();
        let elsewhere = temp.path().join("elsewhere.json");
        let on = r#"{"enabled":true,"limitMib":0}"#;
        fs::write(&elsewhere, on).unwrap();
        fs::hard_link(&elsewhere, config.join(community::CONFIG)).unwrap();
        assert!(reset_preferences(&config).is_err());
        assert_eq!(fs::read_to_string(&elsewhere).unwrap(), on);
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
