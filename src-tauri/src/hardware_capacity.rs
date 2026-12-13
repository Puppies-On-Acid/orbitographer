//! Trustworthy Linux physical RAM and fail-closed DRM VRAM capacity probing.
//! Never fabricates VRAM or treats shared/integrated GPU memory as dedicated.

#[cfg(any(target_os = "linux", test))]
use crate::GraphicsCapacity;
#[cfg(any(target_os = "linux", test))]
use std::path::Path;

#[cfg(any(target_os = "linux", test))]
pub(crate) fn parse_proc_meminfo_bytes(content: &str) -> Option<u64> {
    for line in content.lines() {
        let Some(rest) = line.strip_prefix("MemTotal:") else { continue };
        let mut parts = rest.split_whitespace();
        let value = parts.next()?.parse::<u64>().ok()?;
        let unit = parts.next().unwrap_or("kB");
        let factor = match unit {
            "kB" | "KiB" => 1024u64,
            "mB" | "MiB" => 1024 * 1024,
            "B" => 1,
            _ => return None,
        };
        return value.checked_mul(factor).filter(|bytes| *bytes > 0);
    }
    None
}

#[cfg(any(target_os = "linux", test))]
fn parse_sysfs_hex_u32(path: &Path) -> Option<u32> {
    let text = std::fs::read_to_string(path).ok()?;
    let trimmed = text.trim();
    let hex = trimmed.strip_prefix("0x").or_else(|| trimmed.strip_prefix("0X"))?;
    u32::from_str_radix(hex, 16).ok()
}

/// Inspect Linux DRM sysfs for kernel-verified dedicated VRAM only.
/// Never reads shared GTT/system RAM or guesses VRAM for integrated/unreported
/// GPUs: if any PCI DRM card lacks `mem_info_vram_total`, or if no PCI DRM
/// cards exist (such as WSL2 `/dev/dxg`), returns `None` so callers keep
/// conservative defaults.
#[cfg(any(target_os = "linux", test))]
pub(crate) fn scan_drm_adapters(drm_root: &Path) -> Option<Vec<GraphicsCapacity>> {
    let entries = std::fs::read_dir(drm_root).ok()?;
    let mut cards = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        if let Some(suffix) = name.strip_prefix("card") {
            if !suffix.is_empty() && suffix.bytes().all(|b| b.is_ascii_digit()) {
                cards.push(entry.path());
            }
        }
    }
    cards.sort();
    let mut adapters = Vec::new();
    for card in cards {
        if adapters.len() >= 64 {
            return None;
        }
        let device = card.join("device");
        let (Some(vendor_id), Some(device_id)) =
            (parse_sysfs_hex_u32(&device.join("vendor")), parse_sysfs_hex_u32(&device.join("device")))
        else {
            continue;
        };
        // Only accept kernel-reported dedicated VRAM; fail closed when absent.
        let vram_text = std::fs::read_to_string(device.join("mem_info_vram_total")).ok()?;
        let dedicated_video_bytes = vram_text.trim().parse::<u64>().ok()?;
        if dedicated_video_bytes == 0 {
            return None;
        }
        adapters.push(GraphicsCapacity { vendor_id, device_id, dedicated_video_bytes });
    }
    (!adapters.is_empty()).then_some(adapters)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn linux_hardware_capacity_parsers_are_trustworthy_and_fail_closed() {
        let meminfo = "MemTotal:       65011712 kB\nMemFree:        123456 kB\n";
        assert_eq!(parse_proc_meminfo_bytes(meminfo), Some(65_011_712 * 1024));
        assert_eq!(parse_proc_meminfo_bytes("MemTotal: 0 kB\n"), None);
        assert_eq!(parse_proc_meminfo_bytes("MemFree: 1000 kB\n"), None);

        let root = tempfile::tempdir().unwrap();
        // Empty DRM sysfs (such as WSL2 /dev/dxg) fails closed to None
        assert_eq!(scan_drm_adapters(root.path()), None);

        // Discrete GPU with kernel-reported mem_info_vram_total succeeds
        let card0 = root.path().join("card0/device");
        std::fs::create_dir_all(&card0).unwrap();
        std::fs::write(card0.join("vendor"), "0x1002\n").unwrap();
        std::fs::write(card0.join("device"), "0x744c\n").unwrap();
        std::fs::write(card0.join("mem_info_vram_total"), "17163091968\n").unwrap();
        // Connector entries like card0-DP-1 are ignored
        std::fs::create_dir_all(root.path().join("card0-DP-1")).unwrap();
        assert_eq!(
            scan_drm_adapters(root.path()),
            Some(vec![GraphicsCapacity {
                vendor_id: 0x1002,
                device_id: 0x744c,
                dedicated_video_bytes: 17_163_091_968
            }])
        );

        // Adding an integrated/unreported PCI GPU without mem_info_vram_total fails closed to None
        let card1 = root.path().join("card1/device");
        std::fs::create_dir_all(&card1).unwrap();
        std::fs::write(card1.join("vendor"), "0x8086\n").unwrap();
        std::fs::write(card1.join("device"), "0x46a6\n").unwrap();
        assert_eq!(scan_drm_adapters(root.path()), None);
    }
}
