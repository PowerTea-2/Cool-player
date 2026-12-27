//! Lyrics for a track, from the first place that has them:
//!
//! 1. an `.lrc` file next to the audio file (same name),
//! 2. lyrics embedded in the file's tags (USLT, LYRICS, ©lyr),
//! 3. LRCLIB (lrclib.net), a free community lyrics database, when online
//!    lookup is allowed. Answers are cached on disk, misses for a week.
//!
//! Synced lyrics are LRC: `[mm:ss.xx]line`. Enhanced LRC adds word times
//! inside the line: `[00:12.00]<00:12.00>Hold <00:12.40>on`.

use anyhow::{anyhow, Result};
use lofty::config::ParseOptions;
use lofty::file::TaggedFileExt;
use lofty::tag::ItemKey;
use lofty::probe::Probe;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const LRCLIB: &str = "https://lrclib.net";
const USER_AGENT: &str = concat!("EtherealPlayer/", env!("CARGO_PKG_VERSION"));
/// How far LRCLIB's recorded length may be from the file's and still count
/// as the same recording.
const DURATION_TOLERANCE_SECS: f64 = 4.0;
const MISS_TTL_SECS: u64 = 7 * 24 * 3600;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct LyricWord {
    pub time: f64,
    pub text: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct LyricLine {
    /// Start, in seconds. Negative when the lyrics carry no timing.
    pub time: f64,
    /// Empty for a timed pause between lines.
    pub text: String,
    /// Per-word start times (enhanced LRC); empty when only lines are timed.
    pub words: Vec<LyricWord>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Lyrics {
    /// "file", "tags" or "lrclib".
    pub source: String,
    /// The .lrc path, the tag kind, or the site.
    pub origin: String,
    pub synced: bool,
    pub instrumental: bool,
    pub lines: Vec<LyricLine>,
}

/// What the lookup found, and where it looked.
#[derive(Clone, Debug, Serialize)]
pub struct LyricsReport {
    pub lyrics: Option<Lyrics>,
    pub searched: Vec<String>,
    /// Set when a source failed (as opposed to having nothing).
    pub error: Option<String>,
}

pub struct Query<'a> {
    pub path: &'a str,
    pub title: &'a str,
    pub artist: &'a str,
    pub album: &'a str,
    pub duration_secs: f64,
    pub online: bool,
}

pub fn find(q: &Query) -> LyricsReport {
    let mut report = LyricsReport { lyrics: None, searched: Vec::new(), error: None };

    report.searched.push(".lrc file".into());
    if let Some(l) = from_sidecar(Path::new(q.path)) {
        report.lyrics = Some(l);
        return report;
    }
    report.searched.push("tags".into());
    if let Some(l) = from_tags(Path::new(q.path)) {
        report.lyrics = Some(l);
        return report;
    }
    if !q.online {
        return report;
    }
    let (artist, title) = names(q);
    if artist.is_empty() || title.is_empty() {
        return report;
    }
    report.searched.push("LRCLIB".into());
    let key = cache_key(&artist, &title, q.album, q.duration_secs);
    if let Some(hit) = cache_read(&key) {
        report.lyrics = hit;
        return report;
    }
    match lrclib(&agent(true), LRCLIB, &artist, &title, q.album, q.duration_secs) {
        Ok(found) => {
            cache_write(&key, &found);
            report.lyrics = found;
        }
        Err(e) => report.error = Some(format!("Couldn't reach lrclib.net: {e}")),
    }
    report
}

/// Artist and title for the online lookup. Untagged files are often named
/// "Artist - Title", which is better than nothing.
fn names(q: &Query) -> (String, String) {
    let unknown = q.artist.is_empty() || q.artist == "Unknown Artist";
    if unknown {
        if let Some((a, t)) = q.title.split_once(" - ") {
            return (a.trim().to_string(), t.trim().to_string());
        }
        return (String::new(), String::new());
    }
    (q.artist.trim().to_string(), q.title.trim().to_string())
}

// ------------------------------------------------------------------ local

fn from_sidecar(audio: &Path) -> Option<Lyrics> {
    let lrc = sidecar_path(audio)?;
    let bytes = std::fs::read(&lrc).ok()?;
    let text = String::from_utf8_lossy(&bytes);
    let (synced, lines) = parse_lrc(text.trim_start_matches('\u{feff}'));
    if lines.iter().all(|l| l.text.is_empty()) {
        return None;
    }
    Some(Lyrics {
        source: "file".into(),
        origin: lrc.to_string_lossy().into_owned(),
        synced,
        instrumental: false,
        lines,
    })
}

/// `song.lrc` beside `song.flac`, matching the extension in any case.
fn sidecar_path(audio: &Path) -> Option<PathBuf> {
    let stem = audio.file_stem()?.to_string_lossy().into_owned();
    let dir = audio.parent()?;
    let exact = dir.join(format!("{stem}.lrc"));
    if exact.is_file() {
        return Some(exact);
    }
    std::fs::read_dir(dir).ok()?.flatten().map(|e| e.path()).find(|p| {
        p.extension().is_some_and(|e| e.eq_ignore_ascii_case("lrc"))
            && p.file_stem().is_some_and(|s| s.to_string_lossy() == stem)
    })
}

fn from_tags(audio: &Path) -> Option<Lyrics> {
    let tagged = Probe::open(audio)
        .ok()?
        .options(ParseOptions::new().read_cover_art(false))
        .read()
        .ok()?;
    let mut best: Option<(bool, Vec<LyricLine>, String)> = None;
    for tag in tagged.tags() {
        for item in tag.items() {
            let named = match item.key() {
                ItemKey::Lyrics => true,
                ItemKey::Unknown(k) => {
                    let k = k.to_ascii_uppercase();
                    k == "UNSYNCEDLYRICS" || k == "SYNCEDLYRICS" || k == "LYRICS"
                }
                _ => false,
            };
            let Some(text) = item.value().text().filter(|t| named && !t.trim().is_empty()) else {
                continue;
            };
            let (synced, lines) = parse_lrc(text);
            // A synced copy beats a plain one when a file carries both.
            if best.as_ref().is_none_or(|(s, _, _)| synced && !*s) {
                best = Some((synced, lines, format!("{:?}", tag.tag_type())));
            }
        }
    }
    let (synced, lines, kind) = best?;
    Some(Lyrics { source: "tags".into(), origin: kind, synced, instrumental: false, lines })
}

// ------------------------------------------------------------------ LRC

/// Parses LRC (and enhanced LRC). Text with no time stamps comes back as
/// unsynced lines. Returns (synced, lines).
pub fn parse_lrc(text: &str) -> (bool, Vec<LyricLine>) {
    let mut timed: Vec<LyricLine> = Vec::new();
    let mut plain: Vec<String> = Vec::new();
    let mut offset_ms: f64 = 0.0;

    for raw in text.lines() {
        let mut rest = raw.trim();
        let mut times = Vec::new();
        let mut had_tag = false;
        while let Some(body) = rest.strip_prefix('[') {
            let Some(end) = body.find(']') else { break };
            let tag = &body[..end];
            if let Some(t) = parse_stamp(tag) {
                times.push(t);
            } else if let Some(v) = tag.strip_prefix("offset:") {
                offset_ms = v.trim().parse().unwrap_or(0.0);
            } else if !tag.contains(':') {
                break; // a literal bracket in the lyric itself
            }
            had_tag = true;
            rest = body[end + 1..].trim_start();
        }
        if !times.is_empty() {
            let (text, words) = split_words(rest);
            for t in times {
                timed.push(LyricLine { time: t, text: text.clone(), words: words.clone() });
            }
        } else if !had_tag {
            plain.push(rest.to_string());
        }
    }

    if !timed.is_empty() {
        // [offset:+N] moves the lyrics N ms earlier.
        let shift = offset_ms / 1000.0;
        for l in &mut timed {
            l.time = (l.time - shift).max(0.0);
            for w in &mut l.words {
                w.time = (w.time - shift).max(0.0);
            }
        }
        timed.sort_by(|a, b| a.time.total_cmp(&b.time));
        return (true, timed);
    }

    // Plain text: keep single blank lines as stanza breaks.
    let mut lines: Vec<LyricLine> = Vec::new();
    for p in plain {
        if p.is_empty() && lines.last().is_none_or(|l| l.text.is_empty()) {
            continue;
        }
        lines.push(LyricLine { time: -1.0, text: p, words: Vec::new() });
    }
    while lines.last().is_some_and(|l| l.text.is_empty()) {
        lines.pop();
    }
    (false, lines)
}

/// `mm:ss`, `mm:ss.xx`, `mm:ss.xxx` or `mm:ss:xx`, in seconds.
fn parse_stamp(s: &str) -> Option<f64> {
    let digits = |x: &str| !x.is_empty() && x.bytes().all(|b| b.is_ascii_digit());
    let parts: Vec<&str> = s.trim().split(':').collect();
    let (min, sec, frac) = match parts.as_slice() {
        [m, s] => match s.split_once('.') {
            Some((s, f)) => (*m, s, Some(f)),
            None => (*m, *s, None),
        },
        [m, s, f] => (*m, *s, Some(*f)),
        _ => return None,
    };
    if !digits(min) || !digits(sec) || frac.is_some_and(|f| !digits(f)) {
        return None;
    }
    let mut t = min.parse::<f64>().ok()? * 60.0 + sec.parse::<f64>().ok()?;
    if let Some(f) = frac {
        t += f.parse::<f64>().ok()? / 10f64.powi(f.len() as i32);
    }
    Some(t)
}

/// Splits enhanced-LRC word stamps out of a line: "<00:01.00>Hold <00:01.50>on"
/// gives ("Hold on", [(1.0, "Hold "), (1.5, "on")]).
fn split_words(line: &str) -> (String, Vec<LyricWord>) {
    if !line.contains('<') {
        return (line.trim().to_string(), Vec::new());
    }
    let mut text = String::new();
    let mut words: Vec<LyricWord> = Vec::new();
    let mut rest = line;
    while !rest.is_empty() {
        if let Some(body) = rest.strip_prefix('<') {
            if let Some(end) = body.find('>') {
                if let Some(t) = parse_stamp(&body[..end]) {
                    words.push(LyricWord { time: t, text: String::new() });
                    rest = &body[end + 1..];
                    continue;
                }
            }
        }
        let first = rest.chars().next().map_or(1, char::len_utf8);
        let next = rest[first..].find('<').map_or(rest.len(), |i| i + first);
        let chunk = &rest[..next];
        text.push_str(chunk);
        if let Some(w) = words.last_mut() {
            w.text.push_str(chunk);
        }
        rest = &rest[next..];
    }
    // A trailing stamp only marks where the last word ends.
    words.retain(|w| !w.text.trim().is_empty());
    (text.trim().to_string(), words)
}

// ----------------------------------------------------------------- LRCLIB

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LrclibRecord {
    #[serde(default)]
    album_name: Option<String>,
    #[serde(default)]
    duration: Option<f64>,
    #[serde(default)]
    instrumental: bool,
    #[serde(default)]
    plain_lyrics: Option<String>,
    #[serde(default)]
    synced_lyrics: Option<String>,
}

fn agent(proxy_from_env: bool) -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(8))
        .user_agent(USER_AGENT)
        .try_proxy_from_env(proxy_from_env)
        .build()
}

/// Exact match first (LRCLIB matches the length within a couple of
/// seconds), then a search for the closest recording.
fn lrclib(agent: &ureq::Agent, base: &str, artist: &str, title: &str, album: &str, duration: f64) -> Result<Option<Lyrics>> {
    let mut get = agent
        .get(&format!("{base}/api/get"))
        .query("artist_name", artist)
        .query("track_name", title);
    if !album.is_empty() && album != "Unknown Album" {
        get = get.query("album_name", album);
    }
    if duration > 0.0 {
        get = get.query("duration", &format!("{}", duration.round() as i64));
    }
    match get.call() {
        Ok(r) => {
            let rec: LrclibRecord = r.into_json()?;
            if let Some(l) = record_lyrics(rec) {
                return Ok(Some(l));
            }
        }
        Err(ureq::Error::Status(404, _)) => {}
        Err(e) => return Err(anyhow!(short_error(e))),
    }

    let found: Vec<LrclibRecord> = match agent
        .get(&format!("{base}/api/search"))
        .query("artist_name", artist)
        .query("track_name", title)
        .call()
    {
        Ok(r) => r.into_json()?,
        Err(ureq::Error::Status(404, _)) => return Ok(None),
        Err(e) => return Err(anyhow!(short_error(e))),
    };
    Ok(best_match(found, album, duration).and_then(record_lyrics))
}

fn short_error(e: ureq::Error) -> String {
    match e {
        ureq::Error::Status(code, _) => format!("HTTP {code}"),
        ureq::Error::Transport(t) => t.kind().to_string(),
    }
}

/// Closest length within tolerance; synced lyrics and a matching album
/// break ties.
fn best_match(records: Vec<LrclibRecord>, album: &str, duration: f64) -> Option<LrclibRecord> {
    let score = |r: &LrclibRecord| -> Option<f64> {
        let has_text = r.synced_lyrics.as_deref().is_some_and(|s| !s.trim().is_empty())
            || r.plain_lyrics.as_deref().is_some_and(|s| !s.trim().is_empty());
        if !has_text && !r.instrumental {
            return None;
        }
        let diff = match (duration > 0.0, r.duration) {
            (true, Some(d)) => (d - duration).abs(),
            (true, None) => return None,
            (false, _) => 0.0,
        };
        if diff > DURATION_TOLERANCE_SECS {
            return None;
        }
        let synced = r.synced_lyrics.as_deref().is_some_and(|s| !s.trim().is_empty());
        let same_album = r.album_name.as_deref().is_some_and(|a| a.eq_ignore_ascii_case(album));
        Some(diff - if synced { 2.0 } else { 0.0 } - if same_album { 1.0 } else { 0.0 })
    };
    records
        .into_iter()
        .filter_map(|r| score(&r).map(|s| (s, r)))
        .min_by(|a, b| a.0.total_cmp(&b.0))
        .map(|(_, r)| r)
}

fn record_lyrics(r: LrclibRecord) -> Option<Lyrics> {
    let origin = "lrclib.net".to_string();
    if let Some(s) = r.synced_lyrics.filter(|s| !s.trim().is_empty()) {
        let (synced, lines) = parse_lrc(&s);
        return Some(Lyrics { source: "lrclib".into(), origin, synced, instrumental: r.instrumental, lines });
    }
    if let Some(p) = r.plain_lyrics.filter(|s| !s.trim().is_empty()) {
        let (_, lines) = parse_lrc(&p);
        return Some(Lyrics { source: "lrclib".into(), origin, synced: false, instrumental: r.instrumental, lines });
    }
    r.instrumental.then(|| Lyrics { source: "lrclib".into(), origin, synced: false, instrumental: true, lines: Vec::new() })
}

// ------------------------------------------------------------------ cache

#[derive(Serialize, Deserialize)]
struct CacheEntry {
    fetched_at: u64,
    lyrics: Option<Lyrics>,
}

fn now_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

fn cache_key(artist: &str, title: &str, album: &str, duration: f64) -> String {
    // FNV-1a: stable across runs and platforms, unlike the std hasher.
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    let input = format!("{}\0{}\0{}\0{}", artist.to_lowercase(), title.to_lowercase(), album.to_lowercase(), duration.round() as i64);
    for b in input.bytes() {
        h ^= b as u64;
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{h:016x}")
}

fn cache_dir() -> Option<PathBuf> {
    #[cfg(target_os = "android")]
    let cache = crate::android::cache_dir()?;
    #[cfg(not(target_os = "android"))]
    let cache = dirs::cache_dir()?.join("ethereal-player");
    Some(cache.join("lyrics"))
}

/// Some(hit) when the cache has an answer (which may be "none").
fn cache_read(key: &str) -> Option<Option<Lyrics>> {
    let bytes = std::fs::read(cache_dir()?.join(format!("{key}.json"))).ok()?;
    let entry: CacheEntry = serde_json::from_slice(&bytes).ok()?;
    if entry.lyrics.is_none() && now_secs().saturating_sub(entry.fetched_at) > MISS_TTL_SECS {
        return None;
    }
    Some(entry.lyrics)
}

fn cache_write(key: &str, lyrics: &Option<Lyrics>) {
    let Some(dir) = cache_dir() else { return };
    if std::fs::create_dir_all(&dir).is_err() {
        return;
    }
    let entry = CacheEntry { fetched_at: now_secs(), lyrics: lyrics.clone() };
    if let Ok(json) = serde_json::to_vec(&entry) {
        let _ = std::fs::write(dir.join(format!("{key}.json")), json);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;

    #[test]
    fn parses_lrc_with_metadata_repeats_and_offset() {
        let text = "[ar:Someone]\n[ti:Song]\n[offset:+500]\n[00:10.00]First\n[00:20.50][01:05.25]Chorus line\n[00:15.00]\n";
        let (synced, lines) = parse_lrc(text);
        assert!(synced);
        let got: Vec<(f64, &str)> = lines.iter().map(|l| (l.time, l.text.as_str())).collect();
        assert_eq!(got, vec![(9.5, "First"), (14.5, ""), (20.0, "Chorus line"), (64.75, "Chorus line")]);
    }

    #[test]
    fn parses_stamp_variants() {
        assert_eq!(parse_stamp("01:02"), Some(62.0));
        assert_eq!(parse_stamp("01:02.5"), Some(62.5));
        assert_eq!(parse_stamp("01:02.250"), Some(62.25));
        assert_eq!(parse_stamp("01:02:50"), Some(62.5));
        assert_eq!(parse_stamp("ar:Name"), None);
        assert_eq!(parse_stamp("1:2:3:4"), None);
    }

    #[test]
    fn parses_enhanced_word_times() {
        let (_, lines) = parse_lrc("[00:12.00]<00:12.00>Hold <00:12.40>on <00:13.10>tight<00:14.00>");
        assert_eq!(lines[0].text, "Hold on tight");
        let words: Vec<(f64, &str)> = lines[0].words.iter().map(|w| (w.time, w.text.as_str())).collect();
        assert_eq!(words, vec![(12.0, "Hold "), (12.4, "on "), (13.1, "tight")]);
    }

    #[test]
    fn plain_text_is_unsynced_with_stanza_breaks() {
        let (synced, lines) = parse_lrc("One\nTwo\n\n\n[not a tag] Three\n\n");
        assert!(!synced);
        let got: Vec<&str> = lines.iter().map(|l| l.text.as_str()).collect();
        assert_eq!(got, vec!["One", "Two", "", "[not a tag] Three"]);
        assert!(lines.iter().all(|l| l.time < 0.0));
    }

    #[test]
    fn reads_sidecar_lrc() {
        let dir = std::env::temp_dir().join(format!("ethereal-lrc-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let audio = dir.join("Track.flac");
        std::fs::write(&audio, b"").unwrap();
        std::fs::write(dir.join("Track.LRC"), "\u{feff}[00:01.00]Hello\n").unwrap();
        let l = from_sidecar(&audio).expect("sidecar");
        assert_eq!(l.source, "file");
        assert!(l.synced);
        assert_eq!(l.lines[0].text, "Hello");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn untagged_file_names_give_artist_and_title() {
        let q = Query { path: "", title: "Band - Song", artist: "Unknown Artist", album: "", duration_secs: 0.0, online: true };
        assert_eq!(names(&q), ("Band".to_string(), "Song".to_string()));
    }

    /// Serves canned answers on localhost: a 404 for the exact lookup, then
    /// search results, the way LRCLIB answers a near miss.
    fn serve(responses: Vec<(u16, &'static str)>) -> (String, std::thread::JoinHandle<Vec<String>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let handle = std::thread::spawn(move || {
            let mut seen = Vec::new();
            for (code, body) in responses {
                let (mut stream, _) = listener.accept().unwrap();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut first = String::new();
                reader.read_line(&mut first).unwrap();
                seen.push(first.trim().to_string());
                let mut line = String::new();
                while reader.read_line(&mut line).unwrap() > 2 {
                    line.clear();
                }
                let reply = format!(
                    "HTTP/1.1 {code} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                stream.write_all(reply.as_bytes()).unwrap();
            }
            seen
        });
        (base, handle)
    }

    #[test]
    fn lrclib_falls_back_to_search_and_picks_the_closest_recording() {
        let search = r#"[
            {"albumName":"Live","duration":260.0,"instrumental":false,"plainLyrics":"x","syncedLyrics":"[00:01.00]live"},
            {"albumName":"Studio","duration":201.0,"instrumental":false,"plainLyrics":"a\nb","syncedLyrics":null},
            {"albumName":"Studio","duration":199.0,"instrumental":false,"plainLyrics":"a","syncedLyrics":"[00:02.00]studio"}
        ]"#;
        let (base, server) = serve(vec![(404, r#"{"code":404}"#), (200, search)]);
        let l = lrclib(&agent(false), &base, "Band", "Song & Dance", "Studio", 200.4).unwrap().expect("match");
        assert!(l.synced);
        assert_eq!(l.lines[0].text, "studio");
        let seen = server.join().unwrap();
        assert!(seen[0].starts_with("GET /api/get?artist_name=Band&track_name=Song+%26+Dance&album_name=Studio&duration=200"), "{}", seen[0]);
        assert!(seen[1].starts_with("GET /api/search?"), "{}", seen[1]);
    }

    #[test]
    fn lrclib_exact_hit_and_instrumental() {
        let (base, server) = serve(vec![(200, r#"{"duration":180,"instrumental":true,"plainLyrics":null,"syncedLyrics":null}"#)]);
        let l = lrclib(&agent(false), &base, "Band", "Interlude", "", 180.0).unwrap().expect("record");
        assert!(l.instrumental && l.lines.is_empty());
        server.join().unwrap();
    }

    #[test]
    fn cache_key_is_stable_and_case_blind() {
        assert_eq!(cache_key("Band", "Song", "LP", 200.2), cache_key("band", "SONG", "lp", 199.6));
        assert_ne!(cache_key("Band", "Song", "LP", 200.0), cache_key("Band", "Song", "LP", 230.0));
    }
}
