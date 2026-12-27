//! The catalogues. All four are public, need no account or key, and
//! are asked only through the search service each one documents.

use super::{state, tags_in, Failure, Fetch, Hit, Provider, Scope, Source, LIMIT};
use serde_json::Value;
use std::time::Duration;

fn text(v: &Value) -> Option<String> {
    v.as_str().map(str::trim).filter(|s| !s.is_empty()).map(String::from)
}
/// A field that holds a text or a list of them.
fn first(v: &Value) -> Option<String> {
    text(v).or_else(|| v.get(0).and_then(text))
}
/// The year of a date, when there is one.
fn year(v: &Value) -> Option<String> {
    first(v).and_then(|d| d.get(..4).filter(|y| y.bytes().all(|b| b.is_ascii_digit())).map(String::from))
}
fn secure(url: Option<String>) -> Option<String> {
    url.filter(|u| u.starts_with("https://"))
}
fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    v[key].as_array().map_or(&[], |a| a)
}
/// The words alone, for the services whose queries have a syntax of their own.
fn plain(words: &str) -> String {
    let clean: String = words.chars().map(|c| if c.is_alphanumeric() || c == '\'' { c } else { ' ' }).collect();
    // AND, OR and NOT are operators there only in capitals.
    clean.split_whitespace().map(str::to_lowercase).collect::<Vec<_>>().join(" ")
}

// -------------------------------------------------------------- Apple Music

pub struct Apple;

impl Provider for Apple {
    fn source(&self) -> Source {
        Source { id: "apple", name: "Apple Music", nature: "Store catalogue: releases delivered by labels and distributors" }
    }
    fn base(&self) -> &'static str {
        "https://itunes.apple.com"
    }
    fn search(&self, get: &Fetch, base: &str, scope: Scope, words: &str) -> Result<Vec<Hit>, Failure> {
        let ask = |entity: &str, limit: usize| -> Result<Vec<Hit>, Failure> {
            let answer = get.json(&format!("{base}/search"), &[("term", words), ("media", "music"), ("entity", entity), ("limit", &limit.to_string())])?;
            Ok(list(&answer, "results").iter().filter_map(apple_hit).collect())
        };
        match scope {
            Scope::Songs => {
                // Asked apart: both in one question are often refused.
                let mut hits = ask("song", LIMIT)?;
                hits.extend(ask("musicVideo", LIMIT / 4).unwrap_or_default());
                Ok(hits)
            }
            Scope::Albums => ask("album", LIMIT),
            Scope::Artists => ask("musicArtist", LIMIT),
        }
    }
}

fn apple_hit(r: &Value) -> Option<Hit> {
    let artist = text(&r["artistName"]);
    let year = year(&r["releaseDate"]);
    // The same picture is served at any size; the one in the answer is small.
    let artwork = secure(text(&r["artworkUrl100"])).map(|u| u.replace("100x100bb", "300x300bb"));
    let note = text(&r["primaryGenreName"]);
    match r["wrapperType"].as_str()? {
        "track" => {
            let title = text(&r["trackName"])?;
            let video = r["kind"] == "music-video";
            let mut tags = tags_in(&title);
            if video {
                state(&mut tags, "Music video");
            }
            Some(Hit {
                kind: if video { "video" } else { "song" },
                tags,
                title,
                artist,
                album: text(&r["collectionName"]),
                artwork,
                duration_secs: r["trackTimeMillis"].as_f64().map(|ms| ms / 1000.0),
                year,
                note,
                url: text(&r["trackViewUrl"])?,
                ..Hit::default()
            })
        }
        "collection" => {
            let title = text(&r["collectionName"])?;
            Some(Hit { kind: "album", tags: tags_in(&title), title, artist, artwork, year, note, url: text(&r["collectionViewUrl"])?, ..Hit::default() })
        }
        "artist" => Some(Hit { kind: "artist", title: artist?, note, url: text(&r["artistLinkUrl"])?, ..Hit::default() }),
        _ => None,
    }
}

// ------------------------------------------------------------------- Deezer

pub struct Deezer;

impl Provider for Deezer {
    fn source(&self) -> Source {
        Source { id: "deezer", name: "Deezer", nature: "Streaming catalogue: releases delivered by labels and distributors" }
    }
    fn base(&self) -> &'static str {
        "https://api.deezer.com"
    }
    fn search(&self, get: &Fetch, base: &str, scope: Scope, words: &str) -> Result<Vec<Hit>, Failure> {
        let what = match scope {
            Scope::Songs => "track",
            Scope::Albums => "album",
            Scope::Artists => "artist",
        };
        let answer = get.json(&format!("{base}/search/{what}"), &[("q", words), ("limit", &LIMIT.to_string())])?;
        // Deezer reports trouble inside an answer that otherwise looks fine.
        if let Some(e) = answer.get("error").filter(|e| e.is_object()) {
            let busy = e["code"] == 4;
            return Err(Failure {
                message: if busy { "It's busy or was asked too often. Try again in a minute.".into() } else { "It couldn't answer this search.".into() },
                retry: true,
            });
        }
        Ok(list(&answer, "data").iter().filter_map(|r| deezer_hit(r, scope)).collect())
    }
}

fn deezer_hit(r: &Value, scope: Scope) -> Option<Hit> {
    let url = text(&r["link"])?;
    let artist = text(&r["artist"]["name"]);
    match scope {
        Scope::Songs => {
            let title = text(&r["title"])?;
            Some(Hit {
                kind: "song",
                tags: tags_in(&title),
                title,
                artist,
                album: text(&r["album"]["title"]),
                artwork: secure(text(&r["album"]["cover_medium"])),
                duration_secs: r["duration"].as_f64().filter(|d| *d > 0.0),
                url,
                ..Hit::default()
            })
        }
        Scope::Albums => {
            let title = text(&r["title"])?;
            let note = r["nb_tracks"].as_u64().map(|n| format!("{n} {}", if n == 1 { "track" } else { "tracks" }));
            Some(Hit { kind: "album", tags: tags_in(&title), title, artist, artwork: secure(text(&r["cover_medium"])), note, url, ..Hit::default() })
        }
        Scope::Artists => {
            let note = r["nb_album"].as_u64().map(|n| format!("{n} {}", if n == 1 { "release" } else { "releases" }));
            Some(Hit { kind: "artist", title: text(&r["name"])?, artwork: secure(text(&r["picture_medium"])), note, url, ..Hit::default() })
        }
    }
}

// --------------------------------------------------------- Internet Archive

pub struct Archive;

impl Provider for Archive {
    fn source(&self) -> Source {
        Source { id: "archive", name: "Internet Archive", nature: "Community uploads: concerts, netlabels and old records" }
    }
    fn base(&self) -> &'static str {
        "https://archive.org"
    }
    fn search(&self, get: &Fetch, base: &str, scope: Scope, words: &str) -> Result<Vec<Hit>, Failure> {
        let words = plain(words);
        if words.is_empty() {
            return Ok(Vec::new());
        }
        let about = match scope {
            Scope::Songs => format!("({words})"),
            Scope::Albums => format!("title:({words})"),
            Scope::Artists => format!("creator:({words})"),
        };
        // Its music; the rest of its audio is podcasts, sermons and radio.
        let q = format!("{about} AND mediatype:(audio OR etree) AND collection:(etree OR netlabels OR audio_music OR 78rpm)");
        let fields = ["identifier", "title", "creator", "date", "collection", "venue"].map(|f| ("fl[]", f));
        let limit = LIMIT.to_string();
        let mut query = vec![("q", q.as_str()), ("rows", &limit), ("page", "1"), ("output", "json"), ("sort[]", "downloads desc")];
        query.extend(fields);
        let answer = get.json(&format!("{base}/advancedsearch.php"), &query)?;
        Ok(list(&answer["response"], "docs").iter().filter_map(archive_hit).collect())
    }
}

fn archive_hit(r: &Value) -> Option<Hit> {
    let id = text(&r["identifier"]).filter(|i| i.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b)))?;
    let title = first(&r["title"])?;
    let mut tags = tags_in(&title);
    // etree is the Archive's collection of live concerts and nothing else.
    if r["collection"] == "etree" || list(r, "collection").iter().any(|c| c == "etree") {
        state(&mut tags, "Live");
    }
    Some(Hit {
        kind: "recording",
        tags,
        title,
        artist: first(&r["creator"]),
        artwork: Some(format!("https://archive.org/services/img/{id}")),
        year: year(&r["date"]),
        note: first(&r["venue"]),
        url: format!("https://archive.org/details/{id}"),
        ..Hit::default()
    })
}

// -------------------------------------------------------------- MusicBrainz

pub struct MusicBrainz;

impl Provider for MusicBrainz {
    fn source(&self) -> Source {
        Source { id: "musicbrainz", name: "MusicBrainz", nature: "Community database: details and links, nothing to listen to" }
    }
    fn base(&self) -> &'static str {
        "https://musicbrainz.org"
    }
    fn pause(&self) -> Duration {
        Duration::from_millis(1100)
    }
    fn search(&self, get: &Fetch, base: &str, scope: Scope, words: &str) -> Result<Vec<Hit>, Failure> {
        let words = plain(words);
        if words.is_empty() {
            return Ok(Vec::new());
        }
        let (what, key) = match scope {
            Scope::Songs => ("recording", "recordings"),
            Scope::Albums => ("release-group", "release-groups"),
            Scope::Artists => ("artist", "artists"),
        };
        // dismax takes the words as they are and looks in every field.
        let answer = get.json(&format!("{base}/ws/2/{what}"), &[("query", &words), ("dismax", "true"), ("fmt", "json"), ("limit", &LIMIT.to_string())])?;
        Ok(list(&answer, key).iter().filter_map(|r| musicbrainz_hit(r, scope)).collect())
    }
}

fn musicbrainz_hit(r: &Value, scope: Scope) -> Option<Hit> {
    let id = text(&r["id"]).filter(|i| i.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-'))?;
    let credit: String = list(r, "artist-credit").iter().map(|a| format!("{}{}", a["name"].as_str().unwrap_or(""), a["joinphrase"].as_str().unwrap_or(""))).collect();
    let artist = Some(credit).filter(|c| !c.is_empty());
    let note = text(&r["disambiguation"]);
    // Release groups say outright what kind of album they are.
    let kinds = |tags: &mut Vec<super::Tag>, group: &Value| {
        for kind in list(group, "secondary-types") {
            match kind.as_str() {
                Some("Live") => state(tags, "Live"),
                Some("Remix") => state(tags, "Remix"),
                Some("Demo") => state(tags, "Demo"),
                Some("Compilation") => state(tags, "Compilation"),
                Some("Soundtrack") => state(tags, "Soundtrack"),
                _ => {}
            }
        }
    };
    match scope {
        Scope::Songs => {
            let title = text(&r["title"])?;
            let mut tags = tags_in(&title);
            let video = r["video"] == true;
            if video {
                state(&mut tags, "Video");
            }
            // "live, 1994-02-08: Wembley" is how a live recording is told
            // from the studio one.
            if note.as_deref().is_some_and(|n| n.to_lowercase().split(|c: char| !c.is_alphanumeric()).any(|w| w == "live")) {
                state(&mut tags, "Live");
            }
            let release = list(r, "releases").first();
            Some(Hit {
                kind: if video { "video" } else { "song" },
                tags,
                title,
                artist,
                album: release.and_then(|x| text(&x["title"])),
                duration_secs: r["length"].as_f64().map(|ms| ms / 1000.0),
                year: year(&r["first-release-date"]),
                note,
                url: format!("https://musicbrainz.org/recording/{id}"),
                ..Hit::default()
            })
        }
        Scope::Albums => {
            let title = text(&r["title"])?;
            let mut tags = tags_in(&title);
            kinds(&mut tags, r);
            match r["primary-type"].as_str() {
                Some("Single") => state(&mut tags, "Single"),
                Some("EP") => state(&mut tags, "EP"),
                _ => {}
            }
            Some(Hit {
                kind: "album",
                tags,
                title,
                artist,
                // Not every one has a cover; the interface shows none then.
                artwork: Some(format!("https://coverartarchive.org/release-group/{id}/front-250")),
                year: year(&r["first-release-date"]),
                note,
                url: format!("https://musicbrainz.org/release-group/{id}"),
                ..Hit::default()
            })
        }
        Scope::Artists => {
            let place = text(&r["area"]["name"]);
            let note = [note, place].into_iter().flatten().collect::<Vec<_>>().join(", ");
            Some(Hit { kind: "artist", title: text(&r["name"])?, note: Some(note).filter(|n| !n.is_empty()), url: format!("https://musicbrainz.org/artist/{id}"), ..Hit::default() })
        }
    }
}
