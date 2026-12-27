//! Discover → Search: finds songs, albums and artists online and hands back
//! links to them. That is all it does. It reads from public catalogues over
//! HTTPS, and lists YouTube through the user's yt-dlp when there is one. It
//! keeps answers in memory, downloads nothing, writes no file, and knows
//! nothing of Import (`../import`), which knows nothing of it.
//!
//! A source is a `Provider`. Adding one means writing it in `providers.rs`
//! and listing it in `sources()`; the interface draws whatever is there.

pub mod commands;
mod providers;
mod youtube;

use crate::programs::tools;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

const USER_AGENT: &str = concat!("EtherealPlayer/", env!("CARGO_PKG_VERSION"));
/// How many results one source is asked for.
const LIMIT: usize = 20;
/// Catalogues change slowly; within this the same question isn't asked twice.
const KEPT_FOR: Duration = Duration::from_secs(30 * 60);
const KEPT: usize = 200;
const TRIES_MORE: u32 = 3;

/// What is being looked for.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Scope {
    Songs,
    Albums,
    Artists,
}

/// Something a result is besides the plain recording: "Live", "Remix"...
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Tag {
    pub label: &'static str,
    /// True when the source says so in a field of its own; false when it's
    /// only read from the words of the title.
    pub stated: bool,
}

/// One result, the same whichever source it came from. What a source doesn't
/// say stays None; nothing here is guessed.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Hit {
    /// "song", "video", "album", "artist" or "recording" (a whole upload).
    pub kind: &'static str,
    pub title: String,
    pub artist: Option<String>,
    /// Who put it there, where that needn't be the artist.
    pub uploader: Option<String>,
    pub album: Option<String>,
    pub artwork: Option<String>,
    pub duration_secs: Option<f64>,
    pub year: Option<String>,
    pub tags: Vec<Tag>,
    /// What the source adds in its own words, such as where it was recorded.
    pub note: Option<String>,
    pub url: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct Source {
    pub id: &'static str,
    pub name: &'static str,
    /// Who puts things there, which is what "official" can honestly mean.
    pub nature: &'static str,
}

/// Why a source has no answer, in words for the screen.
#[derive(Debug, PartialEq, Serialize)]
pub struct Failure {
    pub message: String,
    pub retry: bool,
}

pub(crate) trait Provider: Sync {
    fn source(&self) -> Source;
    /// Shortest time between two requests the service asks for.
    fn pause(&self) -> Duration {
        Duration::ZERO
    }
    /// `base` is where the service is; tests put a stand-in there.
    fn base(&self) -> &'static str;
    fn search(&self, get: &Fetch, base: &str, scope: Scope, words: &str) -> Result<Vec<Hit>, Failure>;
}

/// YouTube is listed by a separate program, which Android gives no way to run.
/// Without that program it goes last, where it says what it's missing.
fn sources() -> Vec<&'static dyn Provider> {
    let mut all: Vec<&'static dyn Provider> = vec![&providers::Apple, &providers::Deezer, &providers::Archive, &providers::MusicBrainz];
    if cfg!(not(target_os = "android")) {
        let place = if tools::ytdlp_path().is_some() { 0 } else { all.len() };
        all.insert(place, &youtube::YOUTUBE);
    }
    all
}

pub fn list() -> Vec<Source> {
    sources().iter().map(|p| p.source()).collect()
}

struct Memory {
    answers: HashMap<String, (Instant, Vec<Hit>)>,
    asked: HashMap<&'static str, Instant>,
}
static MEMORY: Mutex<Option<Memory>> = Mutex::new(None);

fn with_memory<T>(f: impl FnOnce(&mut Memory) -> T) -> T {
    let mut m = MEMORY.lock().unwrap_or_else(|e| e.into_inner());
    f(m.get_or_insert_with(|| Memory { answers: HashMap::new(), asked: HashMap::new() }))
}

/// Asks one source. Each is asked on its own, so one that is slow or down
/// holds nothing up.
pub fn search(source: &str, scope: Scope, query: &str) -> Result<Vec<Hit>, Failure> {
    let provider = sources().into_iter().find(|p| p.source().id == source);
    let provider = provider.ok_or_else(|| Failure { message: "There's no such source.".into(), retry: false })?;
    ask(provider, provider.base(), scope, query, true)
}

fn ask(provider: &dyn Provider, base: &str, scope: Scope, query: &str, proxy: bool) -> Result<Vec<Hit>, Failure> {
    let words = query.split_whitespace().collect::<Vec<_>>().join(" ");
    if words.is_empty() {
        return Ok(Vec::new());
    }
    let words: String = words.chars().take(200).collect();
    let id = provider.source().id;
    let key = format!("{id}\0{base}\0{scope:?}\0{}", words.to_lowercase());
    let known = with_memory(|m| m.answers.get(&key).filter(|(at, _)| at.elapsed() < KEPT_FOR).map(|(_, hits)| hits.clone()));
    if let Some(hits) = known {
        return Ok(hits);
    }
    // Takes the next free slot, then waits for it without holding the lock.
    let wait = with_memory(|m| {
        let now = Instant::now();
        let slot = m.asked.get(id).map_or(now, |last| now.max(*last + provider.pause()));
        m.asked.insert(id, slot);
        slot - now
    });
    std::thread::sleep(wait);
    let mut hits = provider.search(&Fetch::new(proxy), base, scope, &words)?;
    hits.retain(|h| !h.title.is_empty() && h.url.starts_with("https://"));
    with_memory(|m| {
        if m.answers.len() >= KEPT {
            m.answers.retain(|_, (at, _)| at.elapsed() < KEPT_FOR);
            if let Some(oldest) = (m.answers.len() >= KEPT).then(|| m.answers.iter().min_by_key(|(_, (at, _))| *at).map(|(k, _)| k.clone())).flatten() {
                m.answers.remove(&oldest);
            }
        }
        m.answers.insert(key, (Instant::now(), hits.clone()));
    });
    Ok(hits)
}

/// HTTPS GET of JSON, with failures put into words.
/// The second field is the length of a "second" between tries, short in tests.
pub(crate) struct Fetch(ureq::Agent, Duration);

impl Fetch {
    fn new(proxy: bool) -> Self {
        Self(ureq::AgentBuilder::new().timeout(Duration::from_secs(12)).user_agent(USER_AGENT).try_proxy_from_env(proxy).build(), if cfg!(test) && !proxy { Duration::from_millis(5) } else { Duration::from_millis(1100) })
    }

    fn json(&self, url: &str, query: &[(&str, &str)]) -> Result<serde_json::Value, Failure> {
        let request = query.iter().fold(self.0.get(url), |r, (k, v)| r.query(k, v));
        let failed = |message: String| Failure { message, retry: true };
        // Turned away by a service that is busy, a moment later the same
        // request usually gets through. MusicBrainz says how long to wait.
        let mut answer = request.clone().call();
        for wait in 1..=TRIES_MORE {
            let Err(ureq::Error::Status(403 | 429 | 503, r)) = &answer else { break };
            let asked = r.header("Retry-After").and_then(|s| s.parse().ok()).unwrap_or(1);
            if asked > 5 {
                break;
            }
            std::thread::sleep(self.1 * wait.max(asked));
            answer = request.clone().call();
        }
        match answer {
            Ok(r) => r.into_json().map_err(|_| failed("The answer couldn't be read.".into())),
            // Apple answers 403 to a client that asks too often.
            Err(ureq::Error::Status(403 | 429 | 503, _)) => Err(failed("It's busy or was asked too often. Try again in a minute.".into())),
            Err(ureq::Error::Status(code, _)) => Err(failed(format!("It answered with an error (HTTP {code})."))),
            Err(ureq::Error::Transport(_)) => Err(failed("Couldn't reach it. Check your connection.".into())),
        }
    }
}

/// What a title says about the recording, read only from the parts titles
/// keep for that: in brackets, or after a dash. "Live and Let Die" is not a
/// live recording; "Let Die (Live)" is.
fn tags_in(title: &str) -> Vec<Tag> {
    const MARKS: &[(&str, &[&str])] = &[
        ("Live", &["live"]),
        ("Remix", &["remix", "rework", "bootleg", "extended mix", "club mix", "dub mix"]),
        ("Cover", &["cover", "tribute", "originally performed by", "in the style of", "made famous by"]),
        ("Karaoke", &["karaoke"]),
        ("Instrumental", &["instrumental"]),
        ("Acoustic", &["acoustic", "unplugged"]),
        ("Demo", &["demo"]),
        ("Remaster", &["remaster", "remastered"]),
        ("Official video", &["official video", "official music video"]),
        ("Official audio", &["official audio"]),
        ("Lyric video", &["lyric video", "lyrics video", "lyrics"]),
        ("Visualizer", &["visualizer", "visualiser"]),
        ("Edit", &["radio edit", "single edit", "edit"]),
        ("Altered speed", &["sped up", "slowed", "nightcore"]),
    ];
    let mut asides = String::new();
    let mut depth = 0;
    for c in title.chars() {
        match c {
            '(' | '[' => depth += 1,
            ')' | ']' => depth -= 1,
            _ if depth > 0 => {
                asides.push(c);
                continue;
            }
            _ => {}
        }
        asides.push(' ');
    }
    for part in title.split(" - ").skip(1).chain(title.split(" – ").skip(1)) {
        asides.push(' ');
        asides.push_str(part);
    }
    let words = asides.to_lowercase().split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ");
    let words = format!(" {words} ");
    MARKS.iter().filter(|(_, marks)| marks.iter().any(|m| words.contains(&format!(" {m} ")))).map(|(label, _)| Tag { label, stated: false }).collect()
}

/// Adds what the source itself states, in place of the same thing guessed.
fn state(tags: &mut Vec<Tag>, label: &'static str) {
    tags.retain(|t| t.label != label);
    tags.insert(0, Tag { label, stated: true });
}

#[cfg(test)]
mod tests;
