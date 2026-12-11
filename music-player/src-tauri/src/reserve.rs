//! Exclusive use of a sound card on Linux, negotiated with whatever sound
//! server holds it.
//!
//! PipeWire (WirePlumber), PulseAudio and JACK coordinate card ownership
//! through the freedesktop device-reservation protocol: the owner of a
//! card holds the session-bus name `org.freedesktop.ReserveDevice1.AudioN`
//! for card N. Anyone else asks the owner to `RequestRelease`; when the
//! owner agrees it closes the card and lets the name be taken over. When
//! the new owner drops the name, the sound server takes the card back.
//!
//! This is the same handshake pro-audio apps use to take a card away from
//! the desktop mixer, so the player can open the raw `hw:` device and play
//! bit-perfect, then hand the card back when exclusive mode ends.

use anyhow::{anyhow, bail, Result};
use dbus::arg::{PropMap, RefArg, Variant};
use dbus::blocking::stdintf::org_freedesktop_dbus::RequestNameReply;
use dbus::blocking::Connection;
use dbus::channel::{MatchingReceiver, Sender};
use dbus::message::MatchRule;
use dbus::strings::ErrorName;
use dbus::Message;
use std::ffi::CString;
use std::fs;
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::Duration;

const IFACE: &str = "org.freedesktop.ReserveDevice1";
const APP_NAME: &str = "Ethereal Player";
/// Highest priority: nobody else can make us give the card up while
/// exclusive mode is on. The user ends it by turning the switch off.
const PRIORITY: i32 = i32::MAX;
const CALL_TIMEOUT: Duration = Duration::from_secs(5);

/// Holds a card until dropped. The bus connection lives on its own thread
/// so the player can answer the protocol's queries while it plays.
pub struct Reservation {
    pub card: u32,
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl Reservation {
    /// Takes card `card` from its current owner, or claims it if nobody
    /// holds it. Fails when there's no session bus or the owner refuses.
    pub fn acquire(card: u32) -> Result<Self> {
        let conn = Connection::new_session().map_err(|e| anyhow!("no session bus: {e}"))?;
        let name = format!("org.freedesktop.ReserveDevice1.Audio{card}");
        let path = format!("/org/freedesktop/ReserveDevice1/Audio{card}");

        match conn.request_name(name.as_str(), false, false, true)? {
            RequestNameReply::PrimaryOwner | RequestNameReply::AlreadyOwner => {}
            RequestNameReply::Exists | RequestNameReply::InQueue => {
                let proxy = conn.with_proxy(name.as_str(), path.as_str(), CALL_TIMEOUT);
                let (released,): (bool,) = proxy
                    .method_call(IFACE, "RequestRelease", (PRIORITY,))
                    .map_err(|e| anyhow!("asking the sound server to release card {card} failed: {e}"))?;
                if !released {
                    bail!("the sound server refused to release card {card}");
                }
                match conn.request_name(name.as_str(), false, true, true)? {
                    RequestNameReply::PrimaryOwner | RequestNameReply::AlreadyOwner => {}
                    _ => bail!("card {card} was released but couldn't be claimed"),
                }
            }
        }

        let object_path = path.clone();
        conn.start_receive(
            MatchRule::new_method_call(),
            Box::new(move |msg: Message, conn: &Connection| {
                if msg.path().as_deref() == Some(object_path.as_str()) {
                    let _ = conn.send(reply(&msg, card));
                }
                true
            }),
        );

        let stop = Arc::new(AtomicBool::new(false));
        let stop_thread = stop.clone();
        let thread = thread::Builder::new()
            .name(format!("reserve-audio{card}"))
            .spawn(move || {
                while !stop_thread.load(Ordering::Relaxed) {
                    if conn.process(Duration::from_millis(200)).is_err() {
                        break;
                    }
                }
                let _ = conn.release_name(name.as_str());
            })?;

        crate::log!("[audio] reserved card {card} for exclusive use");
        Ok(Self {
            card,
            stop,
            thread: Some(thread),
        })
    }
}

impl Drop for Reservation {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
        crate::log!("[audio] released card {}", self.card);
    }
}

/// Answers the protocol's calls on our object: we never release early,
/// and report who holds the card.
fn reply(msg: &Message, card: u32) -> Message {
    let member = msg.member().map(|m| m.to_string()).unwrap_or_default();
    let iface = msg.interface().map(|i| i.to_string()).unwrap_or_default();
    let prop = |key: &str| -> Option<Box<dyn RefArg>> {
        Some(match key {
            "Priority" => Box::new(PRIORITY),
            "ApplicationName" => Box::new(APP_NAME.to_string()),
            "ApplicationDeviceName" => Box::new(format!("{APP_NAME} exclusive output (card {card})")),
            _ => return None,
        })
    };
    match (iface.as_str(), member.as_str()) {
        (IFACE, "RequestRelease") => msg.method_return().append1(false),
        ("org.freedesktop.DBus.Properties", "Get") => match msg.read2::<&str, &str>() {
            Ok((_, key)) => match prop(key) {
                Some(v) => msg.method_return().append1(Variant(v)),
                None => error(msg, "org.freedesktop.DBus.Error.UnknownProperty", "No such property"),
            },
            Err(_) => error(msg, "org.freedesktop.DBus.Error.InvalidArgs", "Expected interface and property"),
        },
        ("org.freedesktop.DBus.Properties", "GetAll") => {
            let mut map = PropMap::new();
            for key in ["Priority", "ApplicationName", "ApplicationDeviceName"] {
                if let Some(v) = prop(key) {
                    map.insert(key.to_string(), Variant(v));
                }
            }
            msg.method_return().append1(map)
        }
        _ => error(msg, "org.freedesktop.DBus.Error.UnknownMethod", "Unknown method"),
    }
}

fn error(msg: &Message, name: &'static str, text: &str) -> Message {
    let text = CString::new(text).unwrap_or_default();
    msg.error(&ErrorName::from(name), &text)
}

// ---------------------------------------------------------------------------
// Card lookup
// ---------------------------------------------------------------------------

/// Card index behind an ALSA device name: `hw:CARD=PCH,DEV=0`, `hw:1,0`,
/// `plughw:CARD=DAC`.
pub fn card_index(device: &str) -> Option<u32> {
    let rest = device.split_once(':')?.1;
    let card = rest
        .split(',')
        .find_map(|kv| kv.strip_prefix("CARD="))
        .unwrap_or_else(|| rest.split(',').next().unwrap_or(""));
    if let Ok(n) = card.parse() {
        return Some(n);
    }
    // /proc/asound/<id> is a symlink to cardN.
    let link = fs::read_link(format!("/proc/asound/{card}")).ok()?;
    link.to_str()?.strip_prefix("card")?.parse().ok()
}

/// The raw device for the card the desktop is playing through, so the
/// exclusive switch takes the output the user is already listening to.
/// Asks PipeWire first, then PulseAudio.
pub fn default_sink_device() -> Option<String> {
    let (card, dev) = wpctl_default_sink().or_else(pactl_default_sink)?;
    let id = fs::read_to_string(format!("/proc/asound/card{card}/id")).ok()?;
    Some(format!("hw:CARD={},DEV={dev}", id.trim()))
}

fn wpctl_default_sink() -> Option<(u32, u32)> {
    let out = Command::new("wpctl").args(["inspect", "@DEFAULT_AUDIO_SINK@"]).output().ok()?;
    if !out.status.success() {
        return None;
    }
    alsa_card_and_device(&String::from_utf8_lossy(&out.stdout))
}

fn pactl_default_sink() -> Option<(u32, u32)> {
    let name = Command::new("pactl").arg("get-default-sink").output().ok()?;
    let name = String::from_utf8_lossy(&name.stdout).trim().to_string();
    if name.is_empty() {
        return None;
    }
    let list = Command::new("pactl").args(["list", "sinks"]).output().ok()?;
    let list = String::from_utf8_lossy(&list.stdout);
    let block = list
        .split("\nSink #")
        .find(|b| b.lines().any(|l| l.trim() == format!("Name: {name}")))?;
    alsa_card_and_device(block)
}

/// Pulls the ALSA card and device numbers out of a property dump, as
/// either `alsa.card = "1"` or `api.alsa.card = "1"`.
fn alsa_card_and_device(props: &str) -> Option<(u32, u32)> {
    let value = |keys: &[&str]| -> Option<u32> {
        props.lines().find_map(|line| {
            let line = line.trim().trim_start_matches('*').trim();
            let (k, v) = line.split_once('=')?;
            keys.contains(&k.trim()).then(|| v.trim().trim_matches('"').parse().ok()).flatten()
        })
    };
    let card = value(&["api.alsa.card", "alsa.card"])?;
    let dev = value(&["api.alsa.pcm.device", "alsa.device"]).unwrap_or(0);
    Some((card, dev))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_card_from_device_names() {
        assert_eq!(card_index("hw:2,0"), Some(2));
        assert_eq!(card_index("plughw:3"), Some(3));
        assert_eq!(card_index("hw:CARD=7,DEV=0"), Some(7));
    }

    #[test]
    fn parses_wpctl_and_pactl_properties() {
        let wpctl = "id 52, type PipeWire:Interface:Node\n  * api.alsa.card = \"1\"\n    api.alsa.pcm.device = \"3\"\n";
        assert_eq!(alsa_card_and_device(wpctl), Some((1, 3)));
        let pactl = "\tName: alsa_output.usb\n\tProperties:\n\t\talsa.card = \"2\"\n\t\talsa.device = \"0\"\n";
        assert_eq!(alsa_card_and_device(pactl), Some((2, 0)));
    }

    /// Runs only under a session bus (`dbus-run-session cargo test`): a
    /// fake sound server holds the card and agrees to release it.
    #[test]
    fn takes_card_from_a_cooperating_owner() {
        let Ok(owner) = Connection::new_session() else {
            crate::log!("no session bus; skipping");
            return;
        };
        let card = 97;
        let name = format!("org.freedesktop.ReserveDevice1.Audio{card}");
        // Sound servers allow replacement so a higher priority can take over.
        assert!(matches!(owner.request_name(name.as_str(), true, false, true).unwrap(), RequestNameReply::PrimaryOwner));
        let released = Arc::new(AtomicBool::new(false));
        let flag = released.clone();
        owner.start_receive(
            MatchRule::new_method_call(),
            Box::new(move |msg: Message, conn: &Connection| {
                if msg.member().as_deref() == Some("RequestRelease") {
                    flag.store(true, Ordering::Relaxed);
                    let _ = conn.send(msg.method_return().append1(true));
                }
                true
            }),
        );
        let stop = Arc::new(AtomicBool::new(false));
        let stop_owner = stop.clone();
        let t = thread::spawn(move || {
            while !stop_owner.load(Ordering::Relaxed) {
                owner.process(Duration::from_millis(50)).unwrap();
            }
        });

        let r = Reservation::acquire(card).expect("reservation");
        assert!(released.load(Ordering::Relaxed));

        // A second claimant is refused while we hold it.
        let other = Connection::new_session().unwrap();
        let proxy = other.with_proxy(name.as_str(), format!("/org/freedesktop/ReserveDevice1/Audio{card}"), CALL_TIMEOUT);
        let (ok,): (bool,) = proxy.method_call(IFACE, "RequestRelease", (5i32,)).unwrap();
        assert!(!ok);

        drop(r);
        stop.store(true, Ordering::Relaxed);
        t.join().unwrap();
    }
}
