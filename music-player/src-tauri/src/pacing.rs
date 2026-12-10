//! Why the visualizer might animate slower than the display, on Linux.
//!
//! Two things pace a WebKitGTK page:
//!
//! - WebKitGTK times rendering from the GPU's vblank, read through the DRM
//!   node of the monitor the window is on. It finds that monitor by its
//!   connector name ("DP-1"), or by physical size when the windowing system
//!   gives no name. When it can't find it, or can't open the node, it falls
//!   back to a fixed 60 Hz timer.
//! - Under X11, GTK paces its own drawing from frame timings the window
//!   manager sends. Without them it draws every 16.7 ms, whatever the
//!   monitor runs at.
//!
//! This module reads the facts the app can see (sysfs, /dev/dri) and says,
//! in plain words, which of these applies.

use serde::Serialize;
use std::path::Path;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Connector {
    /// The kernel's name, e.g. "DP-1" or "HDMI-A-1": the connector type
    /// name and its id, as WebKitGTK spells it.
    pub name: String,
    /// The DRM primary node it hangs off, e.g. "card0".
    pub card: String,
    pub connected: bool,
}

/// Connectors listed under `sysfs` (normally `/sys/class/drm`).
pub fn connectors(sysfs: &Path) -> Vec<Connector> {
    let Ok(dir) = std::fs::read_dir(sysfs) else {
        return Vec::new();
    };
    let mut out: Vec<Connector> = dir
        .flatten()
        .filter_map(|entry| {
            let file = entry.file_name().to_string_lossy().into_owned();
            let (card, name) = file.split_once('-')?;
            let index = card.strip_prefix("card")?;
            if index.is_empty() || !index.chars().all(|c| c.is_ascii_digit()) {
                return None;
            }
            let status = std::fs::read_to_string(entry.path().join("status")).ok()?;
            Some(Connector { name: name.to_string(), card: card.to_string(), connected: status.trim() == "connected" })
        })
        .collect();
    out.sort_by(|a, b| (&a.card, &a.name).cmp(&(&b.card, &b.name)));
    out
}

/// Whether WebKitGTK will find a monitor the windowing system calls `plug`
/// among the kernel's connected connectors.
pub fn kernel_knows(plug: &str, connectors: &[Connector]) -> bool {
    connectors.iter().any(|c| c.connected && c.name == plug)
}

/// Primary nodes with a connected monitor that this user can't open
/// read-write, with the reason. WebKitGTK needs one of them.
pub fn closed_nodes(dev: &Path, connectors: &[Connector]) -> Vec<(String, String)> {
    let mut cards: Vec<&str> = connectors.iter().filter(|c| c.connected).map(|c| c.card.as_str()).collect();
    cards.dedup();
    cards
        .into_iter()
        .filter_map(|card| {
            let path = dev.join(card);
            match std::fs::OpenOptions::new().read(true).write(true).open(&path) {
                Ok(_) => None,
                Err(e) => Some((path.to_string_lossy().into_owned(), e.to_string())),
            }
        })
        .collect()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Backend {
    X11,
    Wayland,
    Other,
}

/// What the app knows about the display path.
pub struct Facts<'a> {
    /// WebKitGTK's 60 fps preference was found and switched off.
    pub preference_lifted: bool,
    /// `WEBKIT_FORCE_VBLANK_TIMER` is set to something other than "0".
    pub timer_forced: bool,
    pub backend: Backend,
    /// The windowing system's name for the monitor, as GDK reports it.
    pub plug: Option<&'a str>,
    pub connectors: &'a [Connector],
    /// From [`closed_nodes`].
    pub closed_nodes: &'a [(String, String)],
    /// X11 only: the window manager advertises `_NET_WM_FRAME_DRAWN`.
    pub wm_frame_sync: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Finding {
    pub code: &'static str,
    /// True when this holds animation below the display's rate.
    pub limits: bool,
    pub text: String,
}

/// Everything that applies, most fundamental first.
pub fn diagnose(f: &Facts) -> Vec<Finding> {
    let mut out = Vec::new();
    let mut push = |code, limits, text: String| out.push(Finding { code, limits, text });

    if !f.preference_lifted {
        push("old_webkit", true, "This WebKitGTK is older than 2.42 and holds animation near 60 fps. Updating WebKitGTK lifts it.".into());
    }
    if f.timer_forced {
        push(
            "timer_forced",
            true,
            "WEBKIT_FORCE_VBLANK_TIMER is set, so WebKitGTK paces frames from a 60 Hz timer. Unset it to follow the display.".into(),
        );
    }
    let connected: Vec<&Connector> = f.connectors.iter().filter(|c| c.connected).collect();
    if connected.is_empty() {
        push(
            "no_drm",
            true,
            "The kernel lists no connected displays under /sys/class/drm, so WebKitGTK can't read the vblank and paces at 60 Hz. With NVIDIA's driver, turn on nvidia-drm.modeset=1.".into(),
        );
    } else {
        let mut cards: Vec<&str> = connected.iter().map(|c| c.card.as_str()).collect();
        cards.dedup();
        if f.closed_nodes.len() >= cards.len() {
            let (node, why) = &f.closed_nodes[0];
            push(
                "no_access",
                true,
                format!("WebKitGTK reads the vblank from {node} but can't open it ({why}), so it paces at 60 Hz. Add your user to the video group, then log in again."),
            );
        }
        if let Some(plug) = f.plug.filter(|p| !kernel_knows(p, f.connectors)) {
            let names: Vec<&str> = connected.iter().map(|c| c.name.as_str()).collect();
            push(
                "renamed",
                false,
                format!(
                    "The windowing system calls this output {plug} and the kernel calls it {}. The player bridges the names so WebKitGTK finds the vblank.",
                    names.join(" or ")
                ),
            );
        }
    }
    if f.backend == Backend::X11 && f.wm_frame_sync == Some(false) {
        push(
            "x11_frame_timings",
            true,
            "Under X11, GTK draws at most 60 times a second unless the window manager sends it frame timings, and this one doesn't. A Wayland session lifts the cap, as does GNOME's window manager on X11.".into(),
        );
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn temp(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("ethereal-pacing-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn connector(dir: &Path, file: &str, status: &str) {
        fs::create_dir_all(dir.join(file)).unwrap();
        fs::write(dir.join(file).join("status"), format!("{status}\n")).unwrap();
    }

    #[test]
    fn reads_connectors_from_sysfs() {
        let dir = temp("sysfs");
        connector(&dir, "card1-HDMI-A-1", "disconnected");
        connector(&dir, "card1-DP-1", "connected");
        connector(&dir, "card0-eDP-1", "connected");
        fs::create_dir_all(dir.join("card1")).unwrap();
        fs::create_dir_all(dir.join("renderD128")).unwrap();
        fs::create_dir_all(dir.join("version")).unwrap();

        let found = connectors(&dir);
        let names: Vec<(&str, &str, bool)> = found.iter().map(|c| (c.card.as_str(), c.name.as_str(), c.connected)).collect();
        assert_eq!(names, [("card0", "eDP-1", true), ("card1", "DP-1", true), ("card1", "HDMI-A-1", false)]);
        assert!(kernel_knows("DP-1", &found));
        assert!(!kernel_knows("HDMI-A-1", &found), "disconnected connectors don't count");
        assert!(!kernel_knows("DisplayPort-0", &found));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn reports_nodes_it_cannot_open() {
        let dir = temp("dev");
        let list = [Connector { name: "DP-1".into(), card: "card0".into(), connected: true }];
        let closed = closed_nodes(&dir, &list);
        assert_eq!(closed.len(), 1);
        assert!(closed[0].0.ends_with("card0"));
        fs::write(dir.join("card0"), b"").unwrap();
        assert!(closed_nodes(&dir, &list).is_empty());
        fs::remove_dir_all(dir).unwrap();
    }

    fn facts<'a>(connectors: &'a [Connector], closed: &'a [(String, String)]) -> Facts<'a> {
        Facts {
            preference_lifted: true,
            timer_forced: false,
            backend: Backend::Wayland,
            plug: Some("DP-1"),
            connectors,
            closed_nodes: closed,
            wm_frame_sync: None,
        }
    }

    #[test]
    fn a_healthy_wayland_session_has_nothing_to_report() {
        let list = [Connector { name: "DP-1".into(), card: "card0".into(), connected: true }];
        assert!(diagnose(&facts(&list, &[])).is_empty());
    }

    #[test]
    fn explains_each_cap() {
        let list = [Connector { name: "DP-1".into(), card: "card0".into(), connected: true }];
        let closed = [("/dev/dri/card0".to_string(), "Permission denied".to_string())];
        let mut f = facts(&list, &closed);
        f.backend = Backend::X11;
        f.plug = Some("DisplayPort-0");
        f.wm_frame_sync = Some(false);
        let codes: Vec<(&str, bool)> = diagnose(&f).iter().map(|x| (x.code, x.limits)).collect();
        assert_eq!(codes, [("no_access", true), ("renamed", false), ("x11_frame_timings", true)]);

        f.preference_lifted = false;
        f.timer_forced = true;
        f.connectors = &[];
        let codes: Vec<&str> = diagnose(&f).iter().map(|x| x.code).collect();
        assert_eq!(codes, ["old_webkit", "timer_forced", "no_drm", "x11_frame_timings"]);
    }
}
