//! From a downloaded file to a track in the library: convert it if asked,
//! check that the player can play it, tag it, and only then put it in place.

use crate::programs::process::{self, Trouble};
use super::ytdlp::home_of;
use super::{Names, Problem, Quality, Target};
use crate::audio::SourceInfo;
use crate::decode::TrackDecoder;
use crate::scan::{self, Track};
use lofty::config::{ParseOptions, WriteOptions};
use lofty::file::TaggedFileExt;
use lofty::picture::{MimeType, Picture, PictureType};
use lofty::probe::Probe;
use lofty::tag::{Accessor, ItemKey, Tag, TagExt};
use std::ffi::OsString;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::time::Duration;

/// The file yt-dlp left, and the picture if there was one.
pub fn downloaded(folder: &Path) -> Result<(PathBuf, Option<PathBuf>), Problem> {
    let mut source = None;
    let mut cover = None;
    for e in fs::read_dir(folder).map_err(disk)?.flatten() {
        let p = e.path();
        let ext = p.extension().and_then(|x| x.to_str()).unwrap_or("").to_lowercase();
        match p.file_stem().and_then(|s| s.to_str()) {
            Some("source") if !matches!(ext.as_str(), "part" | "ytdl" | "temp") => source = Some(p),
            Some("cover") => cover = Some(p),
            _ => {}
        }
    }
    let source = source.filter(|p| p.metadata().is_ok_and(|m| m.len() > 0));
    Ok((source.ok_or_else(|| Problem::retry("The download ended without a file."))?, cover))
}

/// Turns `source` into what was asked for, in the same folder. `known` is
/// the codec the page named.
pub fn convert(ffmpeg: Option<&Path>, source: &Path, known: Option<&str>, target: Target, quality: Quality, length: Option<f64>, cancel: &AtomicBool, progress: &mut dyn FnMut(f64)) -> Result<PathBuf, Problem> {
    let ext = source.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
    let playable = |p: &Path| TrackDecoder::open(&p.to_string_lossy()).is_ok();
    let (home, codec): (&str, &[&str]) = match target {
        Target::Mp3 => (
            "mp3",
            match quality {
                Quality::Best => &["-c:a", "libmp3lame", "-q:a", "0"],
                Quality::Kbps320 => &["-c:a", "libmp3lame", "-b:a", "320k"],
                Quality::Kbps192 => &["-c:a", "libmp3lame", "-b:a", "192k"],
            },
        ),
        Target::Flac => ("flac", &["-c:a", "flac"]),
        Target::Original => {
            let known_home = known.and_then(home_of);
            let right = matches!(ext.as_str(), "mp3" | "m4a" | "flac" | "wav" | "ogg" | "aac") && known_home.is_none_or(|h| h == ext || ext == "aac");
            if right && playable(source) {
                return Ok(source.into());
            }
            match known_home {
                Some(h) => (h, &["-c:a", "copy"]),
                None => return Err(Problem::fixed("The player can't play this file as it is. Choose MP3 or FLAC instead.")),
            }
        }
    };
    let Some(ffmpeg) = ffmpeg else {
        return Err(Problem::retry("This needs FFmpeg, which isn't installed."));
    };
    let out = source.with_file_name(format!("track.{home}"));
    // Left by an attempt before this one.
    let _ = fs::remove_file(&out);
    let mut args: Vec<OsString> = ["-hide_banner", "-nostdin", "-v", "error", "-n"].map(OsString::from).into();
    // The file came from outside. Playlists and the like, which could make
    // FFmpeg open other files, aren't among what it may be.
    args.extend(["-protocol_whitelist", "file", "-format_whitelist", "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,mp3,ogg,flac,wav,w64,aiff,aac,mpegts,flv,asf,ac3,eac3,caf,ape,wv", "-i"].map(OsString::from));
    args.push(source.into());
    args.extend(["-map", "0:a:0", "-vn", "-sn", "-dn", "-map_metadata", "0"].map(OsString::from));
    args.extend(codec.iter().map(OsString::from));
    args.extend(["-progress", "pipe:1"].map(OsString::from));
    args.push(out.clone().into());
    process::run(ffmpeg, &args, cancel, Duration::from_secs(120), &mut |l| {
        // In microseconds, whatever the name says.
        if let (Some(us), Some(length)) = (l.strip_prefix("out_time_ms=").and_then(|t| t.parse::<f64>().ok()), length) {
            progress((us / 1e6 / length).clamp(0.0, 1.0));
        }
    })
    .map_err(|t| match t {
        Trouble::Cancelled => super::ytdlp::explain(Trouble::Cancelled),
        Trouble::Silent => Problem::retry("FFmpeg stopped responding."),
        Trouble::NoStart(e) => Problem { detail: Some(e), ..Problem::retry("FFmpeg couldn't be started.") },
        Trouble::Failed(said) => {
            let message = if said.contains("Unknown encoder") { "This copy of FFmpeg can't make this kind of file." } else { "FFmpeg couldn't convert this file." };
            Problem { detail: said.lines().rev().find(|l| !l.trim().is_empty()).map(|l| l.chars().take(400).collect()), ..Problem::retry(message) }
        }
    })?;
    Ok(out)
}

/// What the finished file is, read from the file by the player's decoder.
/// This is also the proof that it plays.
pub fn measure(file: &Path, expected_secs: Option<f64>) -> Result<SourceInfo, Problem> {
    let path = file.to_string_lossy();
    let decoder = TrackDecoder::open(&path).map_err(|e| Problem { detail: Some(e.to_string()), ..Problem::fixed("The finished file can't be played, so it wasn't added.") })?;
    let info = SourceInfo::from_decoder(&path, &decoder);
    if let Some(expected) = expected_secs {
        if info.duration_secs > 0.0 && info.duration_secs < expected - (expected * 0.05).max(3.0) {
            return Err(Problem::retry(&format!(
                "Only {} of {} seconds arrived, so it wasn't added. The site may offer just a preview.",
                info.duration_secs.round(),
                expected.round()
            )));
        }
    }
    Ok(info)
}

/// Writes names and cover into `file`. What the source file already says
/// stays, unless the user typed something else; the page fills the gaps.
pub fn tag(file: &Path, source: &Path, page: &Names, typed: &Names, cover: Option<&Path>) -> Result<(), Problem> {
    let read = |p: &Path| Probe::open(p).and_then(|p| p.options(ParseOptions::new().read_properties(false)).read()).ok();
    let wrote = |e: lofty::error::LoftyError| Problem { detail: Some(e.to_string()), ..Problem::retry("The title and artist couldn't be written into the file.") };
    let mut out = read(file).ok_or_else(|| Problem::retry("The finished file couldn't be read back."))?;
    let kind = out.primary_tag_type();
    let mut tag = out.remove(kind).unwrap_or_else(|| Tag::new(kind));
    if source != file {
        if let Some(from) = read(source).and_then(|f| f.primary_tag().or(f.first_tag()).cloned()) {
            for item in from.items() {
                if tag.get(item.key()).is_none() {
                    tag.insert(item.clone());
                }
            }
            if tag.pictures().is_empty() {
                from.pictures().iter().for_each(|p| tag.push_picture(p.clone()));
            }
        }
    }
    let mut set = |key: ItemKey, typed: &Option<String>, page: &Option<String>| {
        let there = tag.get_string(&key).is_some_and(|s| !s.trim().is_empty());
        if let Some(text) = typed.as_ref().or(page.as_ref().filter(|_| !there)) {
            tag.insert_text(key, text.clone());
        }
    };
    set(ItemKey::TrackTitle, &typed.title, &page.title);
    set(ItemKey::TrackArtist, &typed.artist, &page.artist);
    set(ItemKey::AlbumTitle, &typed.album, &page.album);
    if let Some(year) = page.year.as_ref().and_then(|y| y.parse().ok()).filter(|_| tag.year().is_none()) {
        tag.set_year(year);
    }
    if tag.pictures().is_empty() {
        if let Some((mime, bytes)) = cover.and_then(picture) {
            tag.push_picture(Picture::new_unchecked(PictureType::CoverFront, Some(mime), None, bytes));
        }
    }
    tag.save_to_path(file, WriteOptions::default()).map_err(wrote)
}

/// A picture as JPEG or PNG, which every player can show; pages often have
/// WebP. A picture that can't be read is left out, not a reason to fail.
fn picture(path: &Path) -> Option<(MimeType, Vec<u8>)> {
    if path.metadata().ok()?.len() > 20_000_000 {
        return None;
    }
    let bytes = fs::read(path).ok()?;
    if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        return Some((MimeType::Jpeg, bytes));
    }
    if bytes.starts_with(b"\x89PNG") {
        return Some((MimeType::Png, bytes));
    }
    #[cfg(not(target_os = "android"))]
    {
        let picture = image::load_from_memory(&bytes).ok()?.to_rgb8();
        let mut jpeg = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 92).encode_image(&picture).ok()?;
        Some((MimeType::Jpeg, jpeg))
    }
    #[cfg(target_os = "android")]
    None
}

/// The track in the library this would repeat, if any: the same title and
/// artist, and as good as the same length.
pub fn twin(library: &Path, title: &str, artist: &str, secs: Option<f64>) -> Option<Track> {
    let same = |a: &str, b: &str| {
        let plain = |s: &str| s.chars().filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).collect::<String>();
        let (a, b) = (plain(a), plain(b));
        !a.is_empty() && a == b
    };
    scan::scan_folder(&library.to_string_lossy())
        .ok()?
        .into_iter()
        .find(|t| same(&t.title, title) && same(&t.artist, artist) && secs.is_none_or(|s| t.duration_secs <= 0.0 || (t.duration_secs - s).abs() <= 3.0))
}

/// Moves the finished file into the library under a name of its own. It
/// appears there whole or not at all, and never in place of another file.
pub fn place(file: &Path, library: &Path, artist: &str, title: &str) -> Result<PathBuf, Problem> {
    let ext = file.extension().and_then(|e| e.to_str()).unwrap_or("mp3").to_string();
    let stem = file_name(artist, title);
    let id = crate::cache::key(&file.to_string_lossy());
    // Copied in first, under a name the library doesn't read: it may be on
    // another disk, and a copy can stop half way.
    let waiting = library.join(format!(".ethereal-{id}.part"));
    let give_up = |e| {
        let _ = fs::remove_file(&waiting);
        Err(disk(e))
    };
    if let Err(e) = fs::copy(file, &waiting).and_then(|_| fs::File::open(&waiting)?.sync_all().or(Ok(()))) {
        return give_up(e);
    }
    for n in 1..1000 {
        let name = if n == 1 { format!("{stem}.{ext}") } else { format!("{stem} ({n}).{ext}") };
        let to = library.join(name);
        // A link fails if the name is taken, in one step.
        match fs::hard_link(&waiting, &to) {
            Ok(()) => {
                let _ = fs::remove_file(&waiting);
                return Ok(to);
            }
            Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
            Err(_) => {}
        }
        // Memory cards and some shares have no links: take the name with an
        // empty file, then put ours in its place.
        match fs::File::options().write(true).create_new(true).open(&to) {
            Ok(_) => match fs::rename(&waiting, &to) {
                Ok(()) => return Ok(to),
                Err(e) => {
                    let _ = fs::remove_file(&to);
                    return give_up(e);
                }
            },
            Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
            Err(e) => return give_up(e),
        }
    }
    give_up(std::io::Error::other("too many files of that name"))
}

/// "Artist - Title" as every system accepts it for a file.
pub fn file_name(artist: &str, title: &str) -> String {
    let whole = if artist.trim().is_empty() { title.to_string() } else { format!("{} - {}", artist.trim(), title.trim()) };
    let clean: String = whole.chars().map(|c| if c.is_control() || "/\\:*?\"<>|".contains(c) { '_' } else { c }).collect();
    let mut name = String::new();
    for c in clean.trim().trim_start_matches('.').chars() {
        // Most systems allow 255 bytes; this leaves room for " (2).flac".
        if name.len() + c.len_utf8() > 180 {
            break;
        }
        name.push(c);
    }
    let name = name.trim().trim_end_matches('.').trim_end().to_string();
    let first = name.split('.').next().unwrap_or("").trim().to_uppercase();
    let reserved = matches!(first.as_str(), "CON" | "PRN" | "AUX" | "NUL") || (first.len() == 4 && (first.starts_with("COM") || first.starts_with("LPT")) && first.ends_with(|c: char| c.is_ascii_digit()));
    match name.as_str() {
        "" => "Imported track".into(),
        _ if reserved => format!("_{name}"),
        _ => name,
    }
}

pub fn disk(e: std::io::Error) -> Problem {
    let message = match e.kind() {
        ErrorKind::PermissionDenied => "The player isn't allowed to write to the library folder.",
        ErrorKind::StorageFull => "The disk is full.",
        _ => "The file couldn't be saved.",
    };
    Problem { detail: Some(e.to_string()), ..Problem::retry(message) }
}
