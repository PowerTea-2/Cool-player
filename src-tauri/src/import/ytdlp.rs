//! What the player asks of yt-dlp, and how its answers are read.

use crate::programs::process::{self, Trouble};
use super::{Problem, Target};
use serde::Serialize;
use serde_json::Value;
use std::ffi::OsString;
use std::path::Path;
use std::sync::atomic::AtomicBool;
use std::time::Duration;

/// One format a page offers, with only what the page says about it.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Format {
    pub id: String,
    pub container: String,
    /// None when the source doesn't say.
    pub codec: Option<String>,
    pub bitrate_kbps: Option<f64>,
    pub sample_rate: Option<u32>,
    pub channels: Option<u32>,
    pub size: Option<u64>,
    /// The size is worked out from the bitrate, not stated.
    pub size_estimated: bool,
    pub note: Option<String>,
    pub language: Option<String>,
    /// None when the codec isn't known.
    pub lossless: Option<bool>,
    /// The sound is part of a video, which has to be downloaded with it.
    pub in_video: bool,
    /// What it can be saved as.
    pub targets: Vec<Choice>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Choice {
    pub target: Target,
    pub needs_ffmpeg: bool,
}

#[derive(Clone, Debug, Serialize)]
pub struct Inspection {
    pub url: String,
    pub site: String,
    pub title: String,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub uploader: Option<String>,
    pub duration_secs: Option<f64>,
    pub year: Option<String>,
    pub license: Option<String>,
    pub artwork: Option<String>,
    pub formats: Vec<Format>,
}

/// Only web addresses, and only as one plain word: yt-dlp gives other things
/// a meaning ("ytsearch:", "file:", "-option").
pub fn web_address(url: &str) -> Result<String, Problem> {
    let bad = |m: &str| Err(Problem::fixed(m));
    let url = url.trim();
    if url.is_empty() {
        return bad("Paste a link first.");
    }
    if url.chars().any(|c| c.is_whitespace() || c.is_control()) || url.len() > 4096 {
        return bad("That isn't one single link.");
    }
    match tauri::Url::parse(url) {
        Ok(u) if matches!(u.scheme(), "http" | "https") && u.host_str().is_some_and(|h| !h.is_empty()) => Ok(u.into()),
        Ok(_) => bad("Only links that start with https:// or http:// can be imported."),
        Err(_) => bad("That isn't a complete link. It should start with https://"),
    }
}

/// What every call starts with. The user's own yt-dlp settings are left out:
/// they could run commands, or save elsewhere.
fn common(ffmpeg: Option<&Path>) -> Vec<OsString> {
    let mut args: Vec<OsString> = ["--ignore-config", "--no-exec", "--no-playlist", "--no-mark-watched", "--socket-timeout", "20", "--retries", "3"].map(OsString::from).into();
    if let Some(p) = ffmpeg {
        args.push("--ffmpeg-location".into());
        args.push(p.into());
    }
    args
}

/// Reads what a page offers. Nothing is downloaded but the page.
pub fn inspect(program: &Path, url: &str, cancel: &AtomicBool) -> Result<Inspection, Problem> {
    let url = web_address(url)?;
    let mut args = common(None);
    args.extend(["--dump-single-json", "--skip-download", "--flat-playlist", "--no-warnings", "--"].map(OsString::from));
    args.push(url.clone().into());
    let mut json = String::new();
    process::run(program, &args, cancel, Duration::from_secs(120), &mut |l| {
        if l.starts_with('{') {
            json = l.to_string();
        }
    })
    .map_err(explain)?;
    let info: Value = serde_json::from_str(&json).map_err(|_| Problem::retry("yt-dlp gave an answer the player can't read. Updating it may help."))?;
    read(&url, &info)
}

fn text(v: &Value) -> Option<String> {
    v.as_str().map(str::trim).filter(|s| !s.is_empty() && *s != "none" && *s != "NA").map(String::from)
}

pub fn read(url: &str, info: &Value) -> Result<Inspection, Problem> {
    if info["_type"] == "playlist" || info["entries"].is_array() {
        let n = info["entries"].as_array().map_or(0, |e| e.len());
        let what = if n > 1 { format!("a list of {n}") } else { "a list".into() };
        return Err(Problem::fixed(&format!("This link is {what}, not a single track. Open it and copy the link of the track you want.")));
    }
    if info["is_live"] == true {
        return Err(Problem::fixed("This is a live broadcast. It can be imported once it has ended and is published as a recording."));
    }
    let all = info["formats"].as_array().map_or(&[][..], |f| f);
    let open: Vec<&Value> = all.iter().filter(|f| f["has_drm"] != true && f["format_id"].is_string()).collect();
    if open.is_empty() && !all.is_empty() {
        return Err(Problem::fixed("This is protected against copying, so it can't be imported."));
    }
    let silent = |f: &Value| f["acodec"] == "none";
    let has_video = |f: &Value| text(&f["vcodec"]).is_some() || (f["vcodec"].is_null() && f["acodec"].is_null() && f["height"].is_number());
    let mut formats: Vec<Format> = open.iter().filter(|f| f["vcodec"] == "none" && !silent(f)).filter_map(|f| format(f, false)).collect();
    if formats.is_empty() {
        // A page may have only videos. The smallest few do: the sound in the
        // larger ones is rarely another.
        formats = open.iter().filter(|f| !silent(f) && (has_video(f) || f["vcodec"].is_null())).filter_map(|f| format(f, true)).take(4).collect();
    } else {
        formats.sort_by(|a, b| (b.lossless == Some(true)).cmp(&(a.lossless == Some(true))).then(b.bitrate_kbps.unwrap_or(0.0).total_cmp(&a.bitrate_kbps.unwrap_or(0.0))));
    }
    if formats.is_empty() {
        return Err(Problem::fixed("There's no audio at this link."));
    }
    let artist = text(&info["artist"])
        .or_else(|| info["artists"].as_array().map(|a| a.iter().filter_map(|x| x.as_str()).collect::<Vec<_>>().join(", ")).filter(|s| !s.is_empty()))
        .or_else(|| text(&info["creator"]));
    Ok(Inspection {
        url: text(&info["webpage_url"]).and_then(|u| web_address(&u).ok()).unwrap_or_else(|| url.into()),
        site: text(&info["webpage_url_domain"]).or_else(|| text(&info["extractor_key"])).unwrap_or_default(),
        title: text(&info["track"]).or_else(|| text(&info["title"])).unwrap_or_else(|| "Untitled".into()),
        artist,
        album: text(&info["album"]),
        uploader: text(&info["uploader"]).or_else(|| text(&info["channel"])),
        duration_secs: info["duration"].as_f64().filter(|d| *d > 0.0),
        year: info["release_year"].as_u64().map(|y| y.to_string()).or_else(|| text(&info["release_date"]).and_then(|d| d.get(..4).map(String::from))),
        license: text(&info["license"]),
        artwork: text(&info["thumbnail"]).filter(|u| u.starts_with("https://") || u.starts_with("http://")),
        formats,
    })
}

fn format(f: &Value, in_video: bool) -> Option<Format> {
    let id = text(&f["format_id"])?;
    // Has to fit between the quotes of a format selector.
    if id.len() > 200 || id.contains(['"', '\\']) || id.chars().any(char::is_control) {
        return None;
    }
    let container = text(&f["ext"])?;
    let codec = text(&f["acodec"]).or_else(|| (!in_video && matches!(container.as_str(), "mp3" | "flac" | "opus")).then(|| container.clone()));
    let codec = codec.map(|c| family(&c).to_string());
    let stated = f["filesize"].as_u64();
    Some(Format {
        targets: targets(codec.as_deref(), &container, in_video),
        lossless: codec.as_deref().map(|c| matches!(c, "flac" | "alac" | "wavpack" | "ape") || (c.starts_with("pcm") && !c.ends_with("law"))),
        bitrate_kbps: f["abr"].as_f64().or_else(|| f["tbr"].as_f64().filter(|_| !in_video)).filter(|b| *b > 0.0),
        sample_rate: f["asr"].as_u64().and_then(|r| u32::try_from(r).ok()).filter(|r| *r > 0),
        channels: f["audio_channels"].as_u64().and_then(|c| u32::try_from(c).ok()).filter(|c| *c > 0),
        size: stated.or_else(|| f["filesize_approx"].as_f64().map(|s| s as u64)).filter(|s| *s > 0),
        size_estimated: stated.is_none(),
        note: text(&f["format_note"]),
        language: text(&f["language"]),
        id,
        container,
        codec,
        in_video,
    })
}

/// "mp4a.40.2" and the like, by the name people know.
fn family(codec: &str) -> &str {
    let c = codec.split('.').next().unwrap_or(codec);
    match c {
        "mp4a" if matches!(codec, "mp4a.6B" | "mp4a.69" | "mp4a.40.34") => "mp3",
        "mp4a" => "aac",
        "fLaC" => "flac",
        "Opus" => "opus",
        _ => c,
    }
}

/// What a format can become. "Original" is offered when the player can play
/// the codec: as the file it comes in, or moved untouched into one the
/// library reads. With the codec unknown, the file is tried as it is.
fn targets(codec: Option<&str>, container: &str, in_video: bool) -> Vec<Choice> {
    let readable = matches!(container, "mp3" | "m4a" | "flac" | "wav" | "ogg" | "aac");
    let mut all = Vec::new();
    match codec {
        Some(c) => {
            if let Some(home) = home_of(c) {
                let as_is = !in_video && (container == home || (container == "aac" && c == "aac"));
                all.push(Choice { target: Target::Original, needs_ffmpeg: !as_is });
            }
        }
        None if readable && !in_video => all.push(Choice { target: Target::Original, needs_ffmpeg: false }),
        None => {}
    }
    all.push(Choice { target: Target::Mp3, needs_ffmpeg: true });
    all.push(Choice { target: Target::Flac, needs_ffmpeg: true });
    all
}

/// The kind of file the library expects a codec in; None when the player
/// can't play it.
pub fn home_of(codec: &str) -> Option<&'static str> {
    match codec {
        "mp3" => Some("mp3"),
        "aac" | "alac" => Some("m4a"),
        "flac" => Some("flac"),
        "vorbis" => Some("ogg"),
        c if c.starts_with("pcm_s") || c.starts_with("pcm_f") => Some("wav"),
        _ => None,
    }
}

pub struct Progress {
    pub done: u64,
    pub total: Option<u64>,
    pub speed: Option<f64>,
}

/// Downloads one format into `folder` as `source.<ext>`, with the page's
/// picture beside it as `cover.<ext>`.
pub fn download(program: &Path, ffmpeg: Option<&Path>, url: &str, format: &str, folder: &Path, cancel: &AtomicBool, progress: &mut dyn FnMut(Progress)) -> Result<(), Problem> {
    let url = web_address(url)?;
    if format.contains(['"', '\\']) || format.chars().any(char::is_control) {
        return Err(Problem::fixed("That format's name can't be used."));
    }
    let mut args = common(ffmpeg);
    args.extend(["--newline", "--progress", "--no-mtime", "--abort-on-unavailable-fragments", "--write-thumbnail", "--no-write-info-json", "--progress-delta", "0.2"].map(OsString::from));
    // Every number in bytes, on a line nothing else can look like.
    args.push("--progress-template".into());
    args.push("download:ethereal|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s".into());
    // By its id in quotes: bare, "mp3" would mean any MP3.
    args.push("--format".into());
    args.push(format!("b*[format_id=\"{format}\"]").into());
    args.push("--paths".into());
    args.push(folder.into());
    args.extend(["--output", "source.%(ext)s", "--output", "thumbnail:cover.%(ext)s", "--"].map(OsString::from));
    args.push(url.into());
    process::run(program, &args, cancel, Duration::from_secs(180), &mut |l| {
        if let Some(p) = read_progress(l) {
            progress(p);
        }
    })
    .map_err(explain)
}

pub fn read_progress(line: &str) -> Option<Progress> {
    let mut n = line.trim().strip_prefix("ethereal|")?.split('|').map(|x| x.parse::<f64>().ok().filter(|v| v.is_finite() && *v >= 0.0));
    let done = n.next()?? as u64;
    let total = n.next()?.or(n.next()?).map(|t| t as u64).filter(|t| *t > 0);
    Some(Progress { done, total, speed: n.next().flatten() })
}

/// What went wrong, in words. yt-dlp's own line goes along as the detail.
pub fn explain(t: Trouble) -> Problem {
    let said = match t {
        Trouble::Cancelled => return Problem { cancelled: true, ..Problem::retry("Cancelled.") },
        Trouble::Silent => return Problem::retry("The site stopped answering."),
        Trouble::NoStart(e) => return Problem { detail: Some(e), ..Problem::retry("yt-dlp couldn't be started.") },
        Trouble::Failed(said) => said,
    };
    let line = said.lines().rev().find(|l| l.starts_with("ERROR:")).or_else(|| said.lines().rev().find(|l| !l.trim().is_empty())).unwrap_or("").trim_start_matches("ERROR:").trim();
    let detail: String = line.chars().take(400).collect();
    let low = line.to_lowercase();
    let has = |words: &[&str]| words.iter().any(|w| low.contains(w));
    // Order matters: a private page is also "unavailable".
    let (message, retry) = if has(&["drm"]) {
        ("This is protected against copying, so it can't be imported.", false)
    } else if has(&["unsupported url"]) {
        ("yt-dlp doesn't know this site, or there's no audio on the page.", false)
    } else if has(&["private"]) {
        ("This is private.", false)
    } else if has(&["sign in", "log in", "login", "members", "subscriber", "premium", "purchase", "cookies"]) {
        ("The site only gives this to people who are signed in or have paid for it. The player doesn't sign in for you.", false)
    } else if has(&["your country", "your location", "geo"]) {
        ("The site doesn't offer this where you are.", false)
    } else if has(&["requested format is not available"]) {
        ("The site no longer offers this format. Inspect the link again.", false)
    } else if has(&["http error 404", "http error 410", "removed", "not available", "unavailable", "does not exist", "deleted", "terminated"]) {
        ("There's nothing at this link any more, or it was never public.", false)
    } else if has(&["http error 429", "too many requests"]) {
        ("The site was asked too often. Try again later.", true)
    } else if has(&["http error 403", "forbidden"]) {
        ("The site refused. If it works in a browser, updating yt-dlp may help.", true)
    } else if has(&["no space left", "disk full", "not enough space"]) {
        ("The disk is full.", true)
    } else if has(&["unable to download", "failed to resolve", "timed out", "connection", "network", "getaddrinfo", "http error 5"]) {
        ("Couldn't reach the site. Check your connection.", true)
    } else if has(&["ffmpeg"]) {
        ("This source needs FFmpeg, which wasn't found or didn't work.", true)
    } else {
        ("yt-dlp couldn't import this. Updating it may help.", true)
    };
    Problem { message: message.into(), detail: Some(detail).filter(|d| !d.is_empty()), retry, cancelled: false }
}
