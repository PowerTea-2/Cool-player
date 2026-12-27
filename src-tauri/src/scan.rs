use crate::cache;
use anyhow::Result;
use lofty::file::{AudioFile, TaggedFileExt};
use lofty::probe::Probe;
use lofty::tag::Accessor;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use walkdir::WalkDir;

const SUPPORTED_EXT: &[&str] = &["flac", "mp3", "m4a", "wav", "ogg", "aac"];

#[derive(Serialize, Deserialize, Clone)]
pub struct Track {
    pub path: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub duration_secs: f64,
    pub has_art: bool,
}

/// When a file last changed, in ms, and how long it is: the same again means
/// there's nothing new in it.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq)]
pub struct Stamp {
    pub modified: u64,
    pub bytes: u64,
}

impl Stamp {
    pub fn of(path: &Path) -> Option<Self> {
        let m = std::fs::metadata(path).ok()?;
        let since = m.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?;
        Some(Self { modified: since.as_millis() as u64, bytes: m.len() })
    }
}

/// One file of the last scan, as kept for the next.
#[derive(Serialize, Deserialize)]
struct Known {
    stamp: Stamp,
    track: Track,
}

/// Every playable file under a folder. Tags are read by several threads, and
/// only from files that are new or changed since the last scan.
pub fn scan_folder(folder: &str) -> Result<Vec<Track>> {
    let kept = cache::dir("library").map(|d| d.join(format!("{}.json", cache::key(folder))));
    let known = kept.as_ref().and_then(|k| std::fs::read(k).ok()).and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
    let (list, fresh) = scan(folder, known);
    if let (Some(k), true) = (kept, fresh) {
        let _ = k.parent().map(std::fs::create_dir_all);
        if let Ok(json) = serde_json::to_vec(&list) {
            let _ = std::fs::write(k, json);
        }
    }
    Ok(list.into_iter().map(|k| k.track).collect())
}

/// The folder's files in the order they're found, and whether that differs
/// from what was known.
fn scan(folder: &str, known: Vec<Known>) -> (Vec<Known>, bool) {
    let playable = |p: &Path| p.extension().and_then(|e| e.to_str()).is_some_and(|e| SUPPORTED_EXT.contains(&e.to_lowercase().as_str()));
    let paths: Vec<PathBuf> = WalkDir::new(folder)
        .into_iter()
        .filter_map(|e| e.ok())
        .filter(|e| playable(e.path()) && e.path().is_file())
        .map(|e| e.into_path())
        .collect();
    let before = known.len();
    let known: HashMap<String, Known> = known.into_iter().map(|k| (k.track.path.clone(), k)).collect();

    let next = AtomicUsize::new(0);
    let read = AtomicUsize::new(0);
    // Mostly waiting for the disk; more at once would only make one with
    // moving parts seek.
    let threads = std::thread::available_parallelism().map_or(2, |n| n.get()).clamp(2, 6);
    let mut found: Vec<(usize, Known)> = std::thread::scope(|s| {
        let work = || {
            let mut mine = Vec::new();
            loop {
                let i = next.fetch_add(1, Ordering::Relaxed);
                let Some(path) = paths.get(i) else { return mine };
                let stamp = Stamp::of(path);
                if let Some(k) = known.get(path.to_string_lossy().as_ref()).filter(|k| Some(k.stamp) == stamp) {
                    mine.push((i, Known { stamp: k.stamp, track: k.track.clone() }));
                } else if let Ok(track) = read_track(path) {
                    read.fetch_add(1, Ordering::Relaxed);
                    mine.push((i, Known { stamp: stamp.unwrap_or(Stamp { modified: 0, bytes: 0 }), track }));
                }
            }
        };
        let hands: Vec<_> = (0..threads).map(|_| s.spawn(work)).collect();
        // A file that brings its reader down costs that thread's share, not the scan.
        hands.into_iter().flat_map(|h| h.join().unwrap_or_default()).collect()
    });
    found.sort_unstable_by_key(|(i, _)| *i);
    let fresh = read.into_inner() > 0 || found.len() != before;
    (found.into_iter().map(|(_, k)| k).collect(), fresh)
}

pub fn read_track(path: &Path) -> Result<Track> {
    let tagged = Probe::open(path)?.read()?;
    let properties = tagged.properties();
    let tag = tagged.primary_tag();

    let (title, artist, album, has_art) = match tag {
        Some(t) => (
            t.title().map(|s| s.to_string()).unwrap_or_else(|| fallback_title(path)),
            t.artist().map(|s| s.to_string()).unwrap_or_else(|| "Unknown Artist".into()),
            t.album().map(|s| s.to_string()).unwrap_or_else(|| "Unknown Album".into()),
            !t.pictures().is_empty(),
        ),
        None => (fallback_title(path), "Unknown Artist".into(), "Unknown Album".into(), false),
    };

    Ok(Track {
        path: path.to_string_lossy().to_string(),
        title,
        artist,
        album,
        duration_secs: properties.duration().as_secs_f64(),
        has_art,
    })
}

fn fallback_title(path: &Path) -> String {
    path.file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Unknown Title")
        .to_string()
}

/// A file's embedded cover, as stored.
pub struct Art {
    pub mime: String,
    pub data: Vec<u8>,
}

impl Art {
    pub fn data_uri(&self) -> String {
        format!("data:{};base64,{}", self.mime, base64_encode(&self.data))
    }
}

/// The embedded cover art, if present.
pub fn album_art(path: &str) -> Result<Option<Art>> {
    let tagged = Probe::open(path)?.read()?;
    let Some(tag) = tagged.primary_tag() else {
        return Ok(None);
    };
    let Some(pic) = tag.pictures().first() else {
        return Ok(None);
    };
    let mime = pic.mime_type().map(|m| m.as_str()).unwrap_or("image/jpeg").to_string();
    Ok(Some(Art { mime, data: pic.data().to_vec() }))
}

// minimal base64 encode, avoids pulling in extra dep for one call site
pub(crate) fn base64_encode(data: &[u8]) -> String {
    const CHARS: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((data.len() + 2) / 3 * 4);
    for chunk in data.chunks(3) {
        let b0 = chunk[0];
        let b1 = *chunk.get(1).unwrap_or(&0);
        let b2 = *chunk.get(2).unwrap_or(&0);
        out.push(CHARS[(b0 >> 2) as usize] as char);
        out.push(CHARS[(((b0 & 0x03) << 4) | (b1 >> 4)) as usize] as char);
        out.push(if chunk.len() > 1 {
            CHARS[(((b1 & 0x0f) << 2) | (b2 >> 6)) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            CHARS[(b2 & 0x3f) as usize] as char
        } else {
            '='
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A silent WAV of `n` samples, the smallest file with a length to read.
    fn wav(n: u32) -> Vec<u8> {
        let mut f = b"RIFF".to_vec();
        f.extend((36 + n * 2).to_le_bytes());
        f.extend(b"WAVEfmt ");
        f.extend(16u32.to_le_bytes());
        for v in [1u16, 1] {
            f.extend(v.to_le_bytes());
        }
        f.extend(8000u32.to_le_bytes());
        f.extend(16000u32.to_le_bytes());
        for v in [2u16, 16] {
            f.extend(v.to_le_bytes());
        }
        f.extend(b"data");
        f.extend((n * 2).to_le_bytes());
        f.resize(f.len() + n as usize * 2, 0);
        f
    }

    #[test]
    fn a_second_scan_reads_only_what_changed() {
        let dir = std::env::temp_dir().join(format!("ethereal-scan-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("album")).unwrap();
        for i in 0..20 {
            std::fs::write(dir.join(format!("album/{i:02}.wav")), wav(8000)).unwrap();
        }
        std::fs::write(dir.join("cover.jpg"), b"x").unwrap();
        let folder = dir.to_str().unwrap();

        let (first, fresh) = scan(folder, Vec::new());
        assert_eq!((first.len(), fresh), (20, true));
        let order: Vec<_> = first.iter().map(|k| k.track.path.clone()).collect();

        // What is known is believed while the file stays the same.
        let mut known = first;
        known[3].track.title = "from the last scan".into();
        let (second, fresh) = scan(folder, known);
        assert!(!fresh);
        assert_eq!(second[3].track.title, "from the last scan");
        assert_eq!(second.iter().map(|k| k.track.path.clone()).collect::<Vec<_>>(), order);

        // Changed or gone, it isn't.
        std::fs::write(&order[3], wav(16000)).unwrap();
        std::fs::remove_file(&order[4]).unwrap();
        let (third, fresh) = scan(folder, second);
        assert_eq!((third.len(), fresh), (19, true));
        assert_ne!(third[3].track.title, "from the last scan");
        assert!((third[3].track.duration_secs - 2.0).abs() < 0.01);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
