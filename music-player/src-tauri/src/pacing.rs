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
    /// WebKitGTK's own vblank search, replayed by [`vblank::probe`].
    pub vblank: Option<Vblank>,
    /// Whether WebKitGTK holds a DRM primary node open, as it does while it
    /// reads the vblank; `None` before the page has started animating.
    pub webkit_reads_vblank: Option<bool>,
    /// Whether the loaded WebKitGTK library was built with libdrm, from
    /// [`vblank::webkit_has_drm`]; `None` when that can't be told.
    pub webkit_has_drm: Option<bool>,
}

/// The outcome of replaying WebKitGTK's vblank search.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Vblank {
    /// A matching connector's CRTC answered a vblank wait on this node.
    Works { node: String },
    /// No primary node has a connected connector that matches, with an
    /// encoder and modes.
    NoMatch,
    /// The connector was found, but waiting for its vblank failed.
    WaitFails { node: String, error: String },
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
        let shut_out = f.closed_nodes.len() >= cards.len();
        let name = f.plug.filter(|p| kernel_knows(p, f.connectors));
        let monitor = name.unwrap_or("this monitor");
        match &f.vblank {
            Some(Vblank::NoMatch) if !shut_out => push(
                "no_crtc",
                true,
                format!("WebKitGTK looks for {monitor} among the kernel's connected outputs and finds none with an active CRTC, so it paces from a 60 Hz timer."),
            ),
            Some(Vblank::WaitFails { node, error }) => push(
                "vblank_fails",
                true,
                format!("WebKitGTK finds {monitor} on {node}, but waiting for its vblank fails ({error}), so it paces from a 60 Hz timer."),
            ),
            Some(Vblank::Works { .. }) if f.webkit_has_drm == Some(false) => push(
                "webkit_no_drm",
                true,
                "This WebKitGTK was built without libdrm, so it can't read the display's vblank and paces from a 60 Hz timer (a steady 62 to 63 fps). A WebKitGTK built with libdrm (its USE_LIBDRM option) follows the display.".into(),
            ),
            Some(Vblank::Works { node }) if f.webkit_reads_vblank == Some(false) => push(
                "webkit_timer",
                true,
                format!(
                    "The vblank of {monitor} can be read from {node}, but WebKitGTK isn't reading it: it holds no DRM node open, so it paces from its 60 Hz fallback timer (a steady 62 to 63 fps)."
                ),
            ),
            _ => {}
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

/// WebKitGTK's vblank search (`DisplayVBlankMonitorDRM` in 2.42 to 2.54),
/// replayed with the same kernel calls, so the app can say which step
/// fails on this machine.
#[cfg(target_os = "linux")]
pub mod vblank {
    use super::Vblank;
    use std::os::fd::AsRawFd;
    use std::path::Path;

    const fn iowr(nr: u32, size: usize) -> u32 {
        (3 << 30) | ((size as u32) << 16) | ((b'd' as u32) << 8) | nr
    }

    #[repr(C)]
    #[derive(Default)]
    struct CardRes {
        fb_id_ptr: u64,
        crtc_id_ptr: u64,
        connector_id_ptr: u64,
        encoder_id_ptr: u64,
        count_fbs: u32,
        count_crtcs: u32,
        count_connectors: u32,
        count_encoders: u32,
        min_width: u32,
        max_width: u32,
        min_height: u32,
        max_height: u32,
    }

    #[repr(C)]
    #[derive(Default)]
    struct GetConnector {
        encoders_ptr: u64,
        modes_ptr: u64,
        props_ptr: u64,
        prop_values_ptr: u64,
        count_modes: u32,
        count_props: u32,
        count_encoders: u32,
        encoder_id: u32,
        connector_id: u32,
        connector_type: u32,
        connector_type_id: u32,
        connection: u32,
        mm_width: u32,
        mm_height: u32,
        subpixel: u32,
        pad: u32,
    }

    #[repr(C)]
    #[derive(Default)]
    struct GetEncoder {
        encoder_id: u32,
        encoder_type: u32,
        crtc_id: u32,
        possible_crtcs: u32,
        possible_clones: u32,
    }

    /// `union drm_wait_vblank`, sized for its larger member, the reply.
    #[repr(C)]
    #[derive(Default)]
    struct WaitVblank {
        kind: u32,
        sequence: u32,
        signal_or_sec: libc::c_long,
        usec: libc::c_long,
    }

    const GET_RESOURCES: u32 = iowr(0xA0, std::mem::size_of::<CardRes>());
    const GET_CONNECTOR: u32 = iowr(0xA7, std::mem::size_of::<GetConnector>());
    const GET_ENCODER: u32 = iowr(0xA6, std::mem::size_of::<GetEncoder>());
    const WAIT_VBLANK: u32 = iowr(0x3A, std::mem::size_of::<WaitVblank>());
    const CONNECTED: u32 = 1;
    const VBLANK_RELATIVE: u32 = 0x1;
    const VBLANK_SECONDARY: u32 = 0x2000_0000;
    const VBLANK_HIGH_CRTC_SHIFT: u32 = 1;
    const VBLANK_HIGH_CRTC_MASK: u32 = 0x3e;

    /// libdrm's names, which WebKitGTK compares against.
    const TYPE_NAMES: [&str; 21] = [
        "Unknown", "VGA", "DVI-I", "DVI-D", "DVI-A", "Composite", "SVIDEO", "LVDS", "Component", "DIN", "DP", "HDMI-A", "HDMI-B", "TV",
        "eDP", "Virtual", "DSI", "DPI", "Writeback", "SPI", "USB",
    ];

    fn ioctl<T>(fd: i32, request: u32, arg: &mut T) -> Result<(), std::io::Error> {
        // SAFETY: `arg` is the #[repr(C)] struct the request is sized for.
        let ret = unsafe { libc::ioctl(fd, request as _, arg as *mut T) };
        if ret == 0 {
            Ok(())
        } else {
            Err(std::io::Error::last_os_error())
        }
    }

    /// Whether a connector answers to `name` the way WebKitGTK checks it:
    /// the part after the last dash is the type id, the rest the type name.
    pub fn name_matches(name: &str, connector_type: u32, type_id: u32) -> bool {
        let Some((kind, id)) = name.rsplit_once('-') else {
            return false;
        };
        id.parse::<u32>().ok() == Some(type_id) && TYPE_NAMES.get(connector_type as usize) == Some(&kind)
    }

    /// Index of the CRTC driving the matching connector on this node.
    fn find_crtc(fd: i32, name: Option<&str>, size_mm: (u32, u32)) -> Option<u32> {
        let mut res = CardRes::default();
        ioctl(fd, GET_RESOURCES, &mut res).ok()?;
        let mut crtcs = vec![0u32; res.count_crtcs as usize];
        let mut conns = vec![0u32; res.count_connectors as usize];
        let mut res = CardRes {
            crtc_id_ptr: crtcs.as_mut_ptr() as u64,
            connector_id_ptr: conns.as_mut_ptr() as u64,
            count_crtcs: crtcs.len() as u32,
            count_connectors: conns.len() as u32,
            ..CardRes::default()
        };
        ioctl(fd, GET_RESOURCES, &mut res).ok()?;
        conns.truncate(res.count_connectors as usize);
        crtcs.truncate(res.count_crtcs as usize);

        let encoder = conns.iter().find_map(|&id| {
            let mut c = GetConnector { connector_id: id, ..GetConnector::default() };
            ioctl(fd, GET_CONNECTOR, &mut c).ok()?;
            if c.connection != CONNECTED || c.encoder_id == 0 || c.count_modes == 0 {
                return None;
            }
            let fits = match name {
                Some(n) => name_matches(n, c.connector_type, c.connector_type_id),
                None => (c.mm_width, c.mm_height) == size_mm,
            };
            fits.then_some(c.encoder_id)
        })?;
        let mut enc = GetEncoder { encoder_id: encoder, ..GetEncoder::default() };
        ioctl(fd, GET_ENCODER, &mut enc).ok()?;
        crtcs.iter().position(|&c| c == enc.crtc_id).map(|i| i as u32)
    }

    fn crtc_bits(index: u32) -> u32 {
        match index {
            0 => 0,
            1 => VBLANK_SECONDARY,
            i => (i << VBLANK_HIGH_CRTC_SHIFT) & VBLANK_HIGH_CRTC_MASK,
        }
    }

    /// Replays the search over the primary nodes in `dev` for the monitor
    /// GDK names `name` (by size when it gives none, as WebKitGTK does).
    pub fn probe(dev: &Path, name: Option<&str>, size_mm: (u32, u32)) -> Vblank {
        let Ok(dir) = std::fs::read_dir(dev) else {
            return Vblank::NoMatch;
        };
        let mut nodes: Vec<_> = dir
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with("card")))
            .collect();
        nodes.sort();
        for node in nodes {
            let Ok(file) = std::fs::OpenOptions::new().read(true).write(true).open(&node) else {
                continue;
            };
            let fd = file.as_raw_fd();
            let Some(index) = find_crtc(fd, name, size_mm) else {
                continue;
            };
            let node = node.to_string_lossy().into_owned();
            let mut wait = WaitVblank { kind: VBLANK_RELATIVE | crtc_bits(index), ..WaitVblank::default() };
            return match ioctl(fd, WAIT_VBLANK, &mut wait) {
                Ok(()) => Vblank::Works { node },
                Err(e) => Vblank::WaitFails { node, error: e.to_string() },
            };
        }
        Vblank::NoMatch
    }

    /// Whether the WebKitGTK library mapped into this process imports
    /// `drmWaitVBlank`, i.e. was built with libdrm. Reads the library's
    /// dynamic string table (64-bit little-endian ELF). `None` when the
    /// library or its table can't be found.
    pub fn webkit_has_drm() -> Option<bool> {
        use std::io::{Read, Seek, SeekFrom};
        let maps = std::fs::read_to_string("/proc/self/maps").ok()?;
        let lib = maps
            .lines()
            .filter_map(|l| l.split_whitespace().nth(5))
            .find(|p| p.rsplit('/').next().is_some_and(|n| n.starts_with("libwebkit2gtk-") || n.starts_with("libwebkitgtk-")))?;
        let file = std::cell::RefCell::new(std::fs::File::open(lib).ok()?);
        let table = dynstr(|offset, len| {
            let mut f = file.borrow_mut();
            f.seek(SeekFrom::Start(offset as u64)).ok()?;
            let mut buf = vec![0; len];
            f.read_exact(&mut buf).ok()?;
            Some(buf)
        })?;
        Some(table.split(|&b| b == 0).any(|sym| sym == b"drmWaitVBlank"))
    }

    /// The `.dynstr` section of a 64-bit little-endian ELF image, read
    /// through `read_at(offset, len)`.
    pub fn dynstr(read_at: impl Fn(usize, usize) -> Option<Vec<u8>>) -> Option<Vec<u8>> {
        let le16 = |b: &[u8], o: usize| b.get(o..o + 2).map(|x| u16::from_le_bytes([x[0], x[1]]) as usize);
        let le32 = |b: &[u8], o: usize| b.get(o..o + 4).map(|x| u32::from_le_bytes([x[0], x[1], x[2], x[3]]) as usize);
        let le64 = |b: &[u8], o: usize| b.get(o..o + 8).and_then(|x| usize::try_from(u64::from_le_bytes(x.try_into().ok()?)).ok());
        let header = read_at(0, 64)?;
        if header.get(..6)? != b"\x7fELF\x02\x01" {
            return None;
        }
        let (shoff, shentsize, shnum) = (le64(&header, 0x28)?, le16(&header, 0x3A)?, le16(&header, 0x3C)?);
        if shentsize < 0x40 || shnum == 0 {
            return None;
        }
        let sections = read_at(shoff, shentsize.checked_mul(shnum)?)?;
        // The dynamic symbol table (type 11) names its string table in sh_link.
        let dynsym = (0..shnum).find(|&i| le32(&sections, i * shentsize + 4) == Some(11))?;
        let strtab = le32(&sections, dynsym * shentsize + 0x28)? * shentsize;
        let (offset, size) = (le64(&sections, strtab + 0x18)?, le64(&sections, strtab + 0x20)?);
        // Bounded: WebKitGTK's own table is a few megabytes.
        if size > 64 << 20 {
            return None;
        }
        read_at(offset, size)
    }

    /// Whether this process holds a DRM primary node open. WebKitGTK keeps
    /// the one it reads the vblank from open for as long as it does.
    pub fn node_held() -> bool {
        let Ok(dir) = std::fs::read_dir("/proc/self/fd") else {
            return false;
        };
        dir.flatten().any(|e| {
            std::fs::read_link(e.path()).is_ok_and(|t| t.to_str().is_some_and(|t| t.starts_with("/dev/dri/card")))
        })
    }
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
            vblank: None,
            webkit_reads_vblank: None,
            webkit_has_drm: None,
        }
    }

    #[test]
    fn says_when_webkit_falls_back_to_its_timer() {
        let list = [Connector { name: "HDMI-A-1".into(), card: "card1".into(), connected: true }];
        let mut f = facts(&list, &[]);
        f.plug = Some("HDMI-A-1");
        f.vblank = Some(Vblank::Works { node: "/dev/dri/card1".into() });
        assert!(diagnose(&f).is_empty(), "before the page animates, nothing to say");
        f.webkit_reads_vblank = Some(true);
        assert!(diagnose(&f).is_empty());
        f.webkit_reads_vblank = Some(false);
        let found = diagnose(&f);
        assert_eq!(found.iter().map(|x| x.code).collect::<Vec<_>>(), ["webkit_timer"]);
        assert!(found[0].text.contains("HDMI-A-1") && found[0].text.contains("/dev/dri/card1"));

        f.webkit_has_drm = Some(false);
        assert_eq!(diagnose(&f).iter().map(|x| x.code).collect::<Vec<_>>(), ["webkit_no_drm"]);
        f.webkit_has_drm = Some(true);
        assert_eq!(diagnose(&f)[0].code, "webkit_timer");

        f.vblank = Some(Vblank::WaitFails { node: "/dev/dri/card1".into(), error: "Invalid argument".into() });
        assert_eq!(diagnose(&f)[0].code, "vblank_fails");
        f.vblank = Some(Vblank::NoMatch);
        assert_eq!(diagnose(&f)[0].code, "no_crtc");
        // Shut out of every node: the access finding says it all.
        let closed = [("/dev/dri/card1".to_string(), "Permission denied".to_string())];
        f.closed_nodes = &closed;
        assert_eq!(diagnose(&f).iter().map(|x| x.code).collect::<Vec<_>>(), ["no_access"]);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn reads_an_elf_string_table() {
        // This test binary links libc dynamically, so it imports its symbols.
        let image = |bytes: Vec<u8>| move |o: usize, n: usize| bytes.get(o..o.checked_add(n)?).map(<[u8]>::to_vec);
        let table = super::vblank::dynstr(image(fs::read("/proc/self/exe").unwrap())).expect("a dynamic string table");
        assert!(table.split(|&b| b == 0).any(|s| s == b"malloc" || s == b"write" || s.starts_with(b"pthread_")));
        assert!(super::vblank::dynstr(image(b"not an elf".to_vec())).is_none());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn matches_connector_names_as_webkit_does() {
        use super::vblank::name_matches;
        assert!(name_matches("HDMI-A-1", 11, 1));
        assert!(name_matches("DP-2", 10, 2));
        assert!(name_matches("eDP-1", 14, 1));
        assert!(!name_matches("HDMI-A-1", 11, 2));
        assert!(!name_matches("DisplayPort-0", 10, 0));
        assert!(!name_matches("HDMI", 11, 1));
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
