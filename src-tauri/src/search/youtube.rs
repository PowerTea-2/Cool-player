//! YouTube, listed through the user's own yt-dlp: its official search takes a
//! key from Google that each user would have to get. yt-dlp is only told to
//! list what a search page shows. It downloads nothing and keeps no cache.

use super::{state, tags_in, Failure, Fetch, Hit, Provider, Scope, Source, LIMIT};
use crate::programs::process::{self, Trouble};
use crate::programs::tools;
use serde_json::Value;
use std::ffi::OsString;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// Holds the way yt-dlp is found.
pub struct YouTube(pub fn() -> Option<PathBuf>);
pub static YOUTUBE: YouTube = YouTube(tools::ytdlp_path);

/// The search under way. A new one ends it: nobody waits for it any more.
static LAST: Mutex<Option<Arc<AtomicBool>>> = Mutex::new(None);

impl Provider for YouTube {
    fn source(&self) -> Source {
        Source { id: "youtube", name: "YouTube", nature: "Uploads by anyone, artists and labels among them" }
    }
    fn base(&self) -> &'static str {
        "https://www.youtube.com"
    }
    fn search(&self, _: &Fetch, _: &str, scope: Scope, words: &str) -> Result<Vec<Hit>, Failure> {
        let failed = |message: String| Failure { message, retry: true };
        let program = (self.0)().ok_or_else(|| failed(format!("YouTube is searched through yt-dlp, which isn't installed. To install it, run: {}", tools::install().0)))?;
        let cancel = Arc::new(AtomicBool::new(false));
        if let Some(last) = LAST.lock().unwrap_or_else(|e| e.into_inner()).replace(cancel.clone()) {
            last.store(true, Ordering::Relaxed);
        }
        let mut json = String::new();
        process::run(&program, &arguments(scope, words), &cancel, Duration::from_secs(40), &mut |l| {
            if l.starts_with('{') {
                json = l.to_string();
            }
        })
        .map_err(|t| match t {
            Trouble::Cancelled => failed("Stopped for a newer search.".into()),
            Trouble::Silent => failed("It took too long to answer.".into()),
            Trouble::NoStart(_) => failed("yt-dlp couldn't be started.".into()),
            Trouble::Failed(said) => {
                crate::log!("[search] yt-dlp: {}", said.lines().last().unwrap_or(""));
                let low = said.to_lowercase();
                let unreachable = ["failed to resolve", "timed out", "connection", "proxy", "unreachable"].iter().any(|w| low.contains(w));
                failed(if unreachable { "Couldn't reach it. Check your connection." } else { "yt-dlp couldn't search YouTube. Updating it may help." }.into())
            }
        })?;
        let answer: Value = serde_json::from_str(&json).map_err(|_| failed("The answer couldn't be read.".into()))?;
        Ok(read(&answer, scope))
    }
}

pub fn arguments(scope: Scope, words: &str) -> Vec<OsString> {
    let mut args: Vec<OsString> = ["--ignore-config", "--no-exec", "--no-cache-dir", "--skip-download", "--flat-playlist", "--dump-single-json", "--no-warnings", "--socket-timeout", "15", "--playlist-end"].map(OsString::from).into();
    args.push(LIMIT.to_string().into());
    args.push("--".into());
    // YouTube's own filters, as its results page puts them in the address.
    let page = |filter: &str| tauri::Url::parse_with_params("https://www.youtube.com/results", [("search_query", words), ("sp", filter)]).map(String::from).unwrap_or_default();
    args.push(match scope {
        Scope::Songs => format!("ytsearch{LIMIT}:{words}").into(),
        Scope::Albums => page("EgIQAw==").into(),  // playlists
        Scope::Artists => page("EgIQAg==").into(), // channels
    });
    args
}

pub fn read(answer: &Value, scope: Scope) -> Vec<Hit> {
    answer["entries"].as_array().map_or(&[][..], |e| e).iter().filter_map(|e| hit(e, scope)).collect()
}

fn text(v: &Value) -> Option<String> {
    v.as_str().map(str::trim).filter(|s| !s.is_empty()).map(String::from)
}

/// The smallest picture that is still sharp in the list, else the largest.
fn picture(e: &Value) -> Option<String> {
    let all = e["thumbnails"].as_array()?;
    let width = |t: &&Value| t["width"].as_u64().unwrap_or(0);
    let best = all.iter().filter(|t| width(t) >= 160).min_by_key(width).or_else(|| all.iter().max_by_key(width))?;
    // Channel pictures come without "https:".
    text(&best["url"]).map(|u| if u.starts_with("//") { format!("https:{u}") } else { u }).filter(|u| u.starts_with("https://"))
}

fn hit(e: &Value, scope: Scope) -> Option<Hit> {
    let title = text(&e["title"]).or_else(|| text(&e["channel"]))?;
    let url = text(&e["url"])?;
    let verified = (e["channel_is_verified"] == true).then(|| "Verified channel".to_string());
    let artwork = picture(e);
    if scope == Scope::Artists {
        return Some(Hit { kind: "channel", title, artwork, note: verified, url, ..Hit::default() });
    }
    let channel = text(&e["channel"]).or_else(|| text(&e["uploader"]));
    // "Artist - Topic" channels are YouTube's own, filled with what labels
    // and distributors deliver.
    let artist = channel.as_deref().and_then(|c| c.strip_suffix(" - Topic")).map(String::from);
    let mut tags = tags_in(&title);
    if scope == Scope::Songs {
        if artist.is_some() {
            state(&mut tags, "Official audio");
        }
        if e["live_status"] == "is_live" {
            state(&mut tags, "Broadcasting now");
        }
    }
    Some(Hit {
        kind: if scope == Scope::Albums { "playlist" } else { "video" },
        tags,
        title,
        uploader: channel.filter(|_| artist.is_none()),
        artist,
        artwork,
        duration_secs: e["duration"].as_f64().filter(|d| *d > 0.0),
        note: verified,
        url,
        ..Hit::default()
    })
}
