//! Hardware facts the webview can't or won't report.
//!
//! WebKitGTK hides the real GPU behind a fixed "Apple GPU" string (a
//! fingerprinting guard), so on Linux the GPU name comes from the kernel's
//! DRM devices and the PCI ID database instead.

use serde::Serialize;

#[derive(Clone, Serialize)]
pub struct GpuInfo {
    pub name: String,
    pub vendor: String,
    pub driver: String,
    /// The GPU the firmware booted the display on; usually the one the
    /// desktop and this window render with.
    pub primary: bool,
}

/// Every display GPU the system reports, primary first. Empty where the
/// platform isn't covered (the webview's own string is used there).
pub fn gpus() -> Vec<GpuInfo> {
    #[cfg(target_os = "linux")]
    {
        let mut list = linux::gpus();
        list.sort_by_key(|g| !g.primary);
        return list;
    }
    #[allow(unreachable_code)]
    Vec::new()
}

#[cfg(target_os = "linux")]
mod linux {
    use super::GpuInfo;
    use std::fs;
    use std::path::Path;

    const PCI_IDS: [&str; 4] = [
        "/usr/share/hwdata/pci.ids",
        "/usr/share/misc/pci.ids",
        "/usr/share/pci.ids",
        "/usr/share/pciids/pci.ids",
    ];

    pub fn gpus() -> Vec<GpuInfo> {
        let Ok(entries) = fs::read_dir("/sys/class/drm") else {
            return Vec::new();
        };
        let ids = PCI_IDS.iter().find_map(|p| fs::read_to_string(p).ok());
        let nvidia_models = nvidia_models();
        let mut out = Vec::new();
        let mut seen = Vec::new();
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            // cardN only; cardN-HDMI-A-1 and friends are connectors.
            if !name.strip_prefix("card").is_some_and(|n| n.chars().all(|c| c.is_ascii_digit())) {
                continue;
            }
            let dev = entry.path().join("device");
            let Ok(real) = fs::canonicalize(&dev) else { continue };
            if seen.contains(&real) {
                continue;
            }
            seen.push(real.clone());

            let vendor_id = read_hex(&dev.join("vendor"));
            let device_id = read_hex(&dev.join("device"));
            let driver = fs::read_to_string(dev.join("uevent"))
                .ok()
                .and_then(|u| u.lines().find_map(|l| l.strip_prefix("DRIVER=").map(str::to_string)))
                .unwrap_or_default();
            let primary = fs::read_to_string(dev.join("boot_vga")).map(|s| s.trim() == "1").unwrap_or(false);
            let slot = real.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();

            let (vendor, model) = match (vendor_id, device_id, ids.as_deref()) {
                (Some(v), Some(d), Some(db)) => lookup(db, v, d),
                _ => (None, None),
            };
            let vendor = vendor.unwrap_or_else(|| vendor_name(vendor_id).to_string());
            let name = nvidia_models
                .iter()
                .find(|(bus, _)| bus.eq_ignore_ascii_case(&slot))
                .map(|(_, m)| m.clone())
                .or(model.map(|m| format!("{} {}", short_vendor(&vendor), marketing_name(&m))))
                .unwrap_or_else(|| match (vendor_id, device_id) {
                    (Some(v), Some(d)) => format!("{vendor} device {v:04x}:{d:04x}"),
                    _ => "Unknown GPU".to_string(),
                });
            out.push(GpuInfo { name, vendor, driver, primary });
        }
        out
    }

    fn read_hex(p: &Path) -> Option<u16> {
        let s = fs::read_to_string(p).ok()?;
        u16::from_str_radix(s.trim().trim_start_matches("0x"), 16).ok()
    }

    /// The proprietary NVIDIA driver reports the exact model per PCI slot.
    fn nvidia_models() -> Vec<(String, String)> {
        let Ok(dirs) = fs::read_dir("/proc/driver/nvidia/gpus") else {
            return Vec::new();
        };
        dirs.flatten()
            .filter_map(|d| {
                let info = fs::read_to_string(d.path().join("information")).ok()?;
                let model = info.lines().find_map(|l| l.strip_prefix("Model:"))?.trim().to_string();
                Some((d.file_name().to_string_lossy().to_string(), model))
            })
            .collect()
    }

    /// Vendor and device names from pci.ids: vendor lines start at column
    /// 0, their devices follow indented by one tab.
    fn lookup(db: &str, vendor: u16, device: u16) -> (Option<String>, Option<String>) {
        let v = format!("{vendor:04x}");
        let d = format!("{device:04x}");
        let mut lines = db.lines();
        let vendor_name = lines.by_ref().find_map(|l| {
            let rest = l.strip_prefix(v.as_str())?;
            rest.starts_with("  ").then(|| rest.trim().to_string())
        });
        if vendor_name.is_none() {
            return (None, None);
        }
        let mut model = None;
        for l in lines {
            if !l.starts_with('\t') {
                if !l.is_empty() && !l.starts_with('#') {
                    break; // next vendor
                }
                continue;
            }
            if l.starts_with("\t\t") {
                continue; // subsystem
            }
            if let Some(rest) = l[1..].strip_prefix(d.as_str()) {
                model = Some(rest.trim().to_string());
                break;
            }
        }
        (vendor_name, model)
    }

    fn vendor_name(id: Option<u16>) -> &'static str {
        match id {
            Some(0x10de) => "NVIDIA",
            Some(0x1002) => "AMD",
            Some(0x8086) => "Intel",
            Some(0x1af4) => "Virtio",
            _ => "Unknown vendor",
        }
    }

    fn short_vendor(vendor: &str) -> &str {
        if vendor.contains("NVIDIA") {
            "NVIDIA"
        } else if vendor.contains("AMD") || vendor.contains("ATI") {
            "AMD"
        } else if vendor.contains("Intel") {
            "Intel"
        } else {
            vendor
        }
    }

    /// pci.ids names read like "GA104 [GeForce RTX 3070]"; the bracketed
    /// part is the name people know.
    fn marketing_name(model: &str) -> String {
        match (model.find('['), model.rfind(']')) {
            (Some(a), Some(b)) if b > a => model[a + 1..b].to_string(),
            _ => model.to_string(),
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn finds_device_names_in_pci_ids() {
            let db = "# comment\n10de  NVIDIA Corporation\n\t2484  GA104 [GeForce RTX 3070]\n\t\t1043 87b8  ROG\n\t2488  GA104 [GeForce RTX 3070 Lite Hash Rate]\n1002  Advanced Micro Devices, Inc. [AMD/ATI]\n\t73bf  Navi 21 [Radeon RX 6800/6800 XT / 6900 XT]\n";
            let (v, m) = lookup(db, 0x10de, 0x2488);
            assert_eq!(v.as_deref(), Some("NVIDIA Corporation"));
            assert_eq!(marketing_name(&m.unwrap()), "GeForce RTX 3070 Lite Hash Rate");
            let (v, m) = lookup(db, 0x1002, 0x73bf);
            assert_eq!(short_vendor(&v.unwrap()), "AMD");
            assert_eq!(marketing_name(&m.unwrap()), "Radeon RX 6800/6800 XT / 6900 XT");
            assert_eq!(lookup(db, 0x10de, 0x9999).1, None);
        }
    }
}
