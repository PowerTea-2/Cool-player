//! What the sound cards are really running at, from the kernel (Linux).
//!
//! The engine only knows the format it handed over. Behind a sound server,
//! or ALSA's plug layer, the card may run at another one; ALSA publishes
//! the format of every open stream in /proc/asound.

use serde::Serialize;
use std::fs;
use std::path::Path;

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct HwStream {
    /// ALSA's short name for the card, e.g. "PCH".
    pub card: String,
    /// The PCM device on that card.
    pub device: u32,
    /// ALSA's own format name, e.g. "S32_LE".
    pub format: String,
    pub rate: u32,
    pub channels: u32,
}

/// (format, rate, channels) from a hw_params file; None while it's closed.
fn parse(text: &str) -> Option<(String, u32, u32)> {
    let field = |name: &str| {
        text.lines()
            .filter_map(|l| l.split_once(':'))
            .find(|(k, _)| k.trim() == name)
            .and_then(|(_, v)| v.split_whitespace().next())
    };
    Some((field("format")?.to_string(), field("rate")?.parse().ok()?, field("channels")?.parse().ok()?))
}

/// Every playback stream open under an /proc/asound tree.
fn read(root: &Path) -> Vec<HwStream> {
    let mut found = Vec::new();
    for card in fs::read_dir(root).into_iter().flatten().flatten() {
        let name = card.file_name().to_string_lossy().into_owned();
        // "card0" is the directory; the named entries are links to it.
        if !name.strip_prefix("card").is_some_and(|n| n.parse::<u32>().is_ok()) {
            continue;
        }
        let id = fs::read_to_string(card.path().join("id")).map(|s| s.trim().to_string()).unwrap_or(name);
        for pcm in fs::read_dir(card.path()).into_iter().flatten().flatten() {
            // pcm0p plays, pcm0c records.
            let pcm_name = pcm.file_name().to_string_lossy().into_owned();
            let Some(device) = pcm_name.strip_prefix("pcm").and_then(|n| n.strip_suffix('p')).and_then(|n| n.parse().ok()) else {
                continue;
            };
            for sub in fs::read_dir(pcm.path()).into_iter().flatten().flatten() {
                let Ok(text) = fs::read_to_string(sub.path().join("hw_params")) else { continue };
                if let Some((format, rate, channels)) = parse(&text) {
                    found.push(HwStream { card: id.clone(), device, format, rate, channels });
                }
            }
        }
    }
    found.sort_by(|a, b| (&a.card, a.device).cmp(&(&b.card, b.device)));
    found
}

/// The cards playing now. Empty where the kernel doesn't say.
pub fn playing() -> Vec<HwStream> {
    if cfg!(target_os = "linux") {
        read(Path::new("/proc/asound"))
    } else {
        Vec::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const OPEN: &str = "access: MMAP_INTERLEAVED\nformat: S32_LE\nsubformat: STD\nchannels: 2\nrate: 48000 (48000/1)\nperiod_size: 1024\nbuffer_size: 32768\n";

    #[test]
    fn reads_the_format_of_an_open_stream() {
        assert_eq!(parse(OPEN), Some(("S32_LE".into(), 48_000, 2)));
        assert_eq!(parse("closed\n"), None);
    }

    #[test]
    fn lists_only_playback_streams_that_are_open() {
        let root = std::env::temp_dir().join(format!("ethereal-hwparams-{}", std::process::id()));
        for (pcm, text) in [("pcm0p", OPEN), ("pcm1p", "closed\n"), ("pcm0c", OPEN)] {
            let dir = root.join("card0").join(pcm).join("sub0");
            fs::create_dir_all(&dir).unwrap();
            fs::write(dir.join("hw_params"), text).unwrap();
        }
        fs::write(root.join("card0/id"), "PCH\n").unwrap();
        let found = read(&root);
        fs::remove_dir_all(&root).unwrap();
        assert_eq!(found, [HwStream { card: "PCH".into(), device: 0, format: "S32_LE".into(), rate: 48_000, channels: 2 }]);
    }
}
