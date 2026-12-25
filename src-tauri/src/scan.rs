use anyhow::Result;
use lofty::file::{AudioFile, TaggedFileExt};
use lofty::probe::Probe;
use lofty::tag::Accessor;
use serde::Serialize;
use std::path::Path;
use walkdir::WalkDir;

pub const SUPPORTED_EXT: &[&str] = &["flac", "mp3", "m4a", "wav", "ogg", "aac"];

pub const UNKNOWN_ARTIST: &str = "Unknown Artist";
pub const UNKNOWN_ALBUM: &str = "Unknown Album";

#[derive(Serialize, Clone)]
pub struct Track {
    pub path: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub duration_secs: f64,
    pub has_art: bool,
}

pub fn scan_folder(folder: &str) -> Result<Vec<Track>> {
    let mut tracks = Vec::new();

    for entry in WalkDir::new(folder).into_iter().filter_map(|e| e.ok()) {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_lowercase();
        if !SUPPORTED_EXT.contains(&ext.as_str()) {
            continue;
        }
        if let Ok(track) = read_track(path) {
            tracks.push(track);
        }
    }

    Ok(tracks)
}

pub fn read_track(path: &Path) -> Result<Track> {
    let tagged = Probe::open(path)?.read()?;
    let properties = tagged.properties();
    let tag = tagged.primary_tag();

    let (title, artist, album, has_art) = match tag {
        Some(t) => (
            t.title().map(|s| s.to_string()).unwrap_or_else(|| fallback_title(path)),
            t.artist().map(|s| s.to_string()).unwrap_or_else(|| UNKNOWN_ARTIST.into()),
            t.album().map(|s| s.to_string()).unwrap_or_else(|| UNKNOWN_ALBUM.into()),
            !t.pictures().is_empty(),
        ),
        None => (fallback_title(path), UNKNOWN_ARTIST.into(), UNKNOWN_ALBUM.into(), false),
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

/// The embedded cover art, if present: its MIME type and the image file.
pub fn album_art(path: &str) -> Result<Option<(String, Vec<u8>)>> {
    let tagged = Probe::open(path)?.read()?;
    let Some(pic) = tagged.primary_tag().and_then(|tag| tag.pictures().first()) else {
        return Ok(None);
    };
    let mime = pic.mime_type().map(|m| m.as_str()).unwrap_or("image/jpeg");
    Ok(Some((mime.to_string(), pic.data().to_vec())))
}

/// [`album_art`] as a base64 data-URI.
pub fn extract_album_art(path: &str) -> Result<Option<String>> {
    Ok(album_art(path)?.map(|(mime, data)| format!("data:{mime};base64,{}", base64_encode(&data))))
}

// minimal base64 encode, avoids pulling in extra dep for one call site
fn base64_encode(data: &[u8]) -> String {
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
