use super::providers::{Apple, Archive, Deezer, MusicBrainz};
use super::*;
use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::sync::mpsc;

/// A stand-in service: answers each request with the next (status, body) and
/// reports the request lines it saw.
fn stand_in(answers: Vec<(u16, String)>) -> (String, mpsc::Receiver<String>) {
    let server = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", server.local_addr().unwrap());
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        for (status, body) in answers {
            let Ok((mut c, _)) = server.accept() else { return };
            let mut r = BufReader::new(c.try_clone().unwrap());
            let mut request = String::new();
            r.read_line(&mut request).unwrap();
            loop {
                let mut h = String::new();
                if r.read_line(&mut h).unwrap_or(0) == 0 || h == "\r\n" {
                    break;
                }
            }
            let _ = tx.send(request);
            let _ = write!(c, "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
        }
    });
    (base, rx)
}
fn labels(h: &Hit) -> Vec<(&str, bool)> {
    h.tags.iter().map(|t| (t.label, t.stated)).collect()
}

#[test]
fn reads_what_a_title_says_only_where_titles_say_it() {
    let read = |t| tags_in(t).iter().map(|t| t.label).collect::<Vec<_>>();
    assert_eq!(read("Live and Let Die"), Vec::<&str>::new());
    assert_eq!(read("Cover Me Up"), Vec::<&str>::new());
    assert_eq!(read("Let Die (Live at Wembley)"), ["Live"]);
    assert_eq!(read("Blue Monday - 2011 Remaster"), ["Remaster"]);
    assert_eq!(read("Song [Someone Remix] (Radio Edit)"), ["Remix", "Edit"]);
    assert_eq!(read("Halo (Originally Performed By Someone)"), ["Cover"]);
    assert_eq!(read("Artist - Song (Official Music Video)"), ["Official video"]);
    assert_eq!(read("Alive (Delivery)"), Vec::<&str>::new());
}

#[test]
fn apple_songs_videos_and_missing_fields() {
    let body = r#"{"resultCount":3,"results":[
      {"wrapperType":"track","kind":"song","trackName":"Song (Live)","artistName":"A","collectionName":"Al","artworkUrl100":"https://x/100x100bb.jpg","trackTimeMillis":215000,"releaseDate":"1999-02-01T00:00:00Z","trackViewUrl":"https://music.apple.com/1","primaryGenreName":"Rock"},
      {"wrapperType":"track","kind":"song","artistName":"no title","trackViewUrl":"https://music.apple.com/3"},
      {"wrapperType":"track","kind":"song","trackName":"no link"}]}"#;
    let video = r#"{"results":[{"wrapperType":"track","kind":"music-video","trackName":"Song","artistName":"A","trackViewUrl":"https://music.apple.com/2"}]}"#;
    let (base, seen) = stand_in(vec![(200, body.into()), (200, video.into())]);
    let hits = ask(&Apple, &base, Scope::Songs, "song & dance", false).unwrap();
    assert!(seen.recv().unwrap().contains("%26"), "the & is part of the words, not of the address");
    assert_eq!(hits.len(), 2);
    assert_eq!((hits[0].duration_secs, hits[0].year.as_deref(), hits[0].artwork.as_deref()), (Some(215.0), Some("1999"), Some("https://x/300x300bb.jpg")));
    assert_eq!(labels(&hits[0]), [("Live", false)]);
    assert_eq!((hits[1].kind, labels(&hits[1])), ("video", vec![("Music video", true)]));
    // What it didn't say isn't made up.
    assert_eq!((hits[1].album.clone(), hits[1].duration_secs, hits[1].year.clone(), hits[1].artwork.clone()), (None, None, None, None));
}

#[test]
fn deezer_reports_trouble_inside_a_good_answer() {
    let (base, _) = stand_in(vec![
        (200, r#"{"error":{"type":"Exception","message":"Quota limit exceeded","code":4}}"#.into()),
        (200, r#"{"data":[{"title":"S","link":"https://www.deezer.com/track/1","duration":100,"artist":{"name":"A"},"album":{"title":"B","cover_medium":"https://c/1.jpg"}}]}"#.into()),
    ]);
    let e = ask(&Deezer, &base, Scope::Songs, "s", false).unwrap_err();
    assert!(e.retry && e.message.contains("too often"));
    // A failure isn't kept: the retry goes out and works.
    let hits = ask(&Deezer, &base, Scope::Songs, "s", false).unwrap();
    assert_eq!((hits[0].artist.as_deref(), hits[0].album.as_deref()), (Some("A"), Some("B")));
}

#[test]
fn archive_knows_concerts_and_cannot_be_given_a_query_of_its_own() {
    let body = r#"{"response":{"docs":[{"identifier":"gd77-05-08","title":"Live at Barton Hall","creator":["The Band"],"date":"1977-05-08T00:00:00Z","collection":["GratefulDead","etree"],"venue":"Barton Hall"},{"identifier":"../evil","title":"x"}]}}"#;
    let (base, seen) = stand_in(vec![(200, body.into())]);
    let hits = ask(&Archive, &base, Scope::Songs, "band) OR mediatype:(software", false).unwrap();
    let asked = seen.recv().unwrap();
    assert!(asked.contains("band") && !asked.contains("mediatype%3A%28software"), "{asked}");
    assert_eq!(hits.len(), 1);
    assert_eq!((labels(&hits[0]), hits[0].duration_secs), (vec![("Live", true)], None));
    assert_eq!(hits[0].url, "https://archive.org/details/gd77-05-08");
}

#[test]
fn musicbrainz_states_live_and_joins_credits() {
    let body = r#"{"recordings":[{"id":"ab-12","title":"T","length":61500,"disambiguation":"live, 1994-02-08: Paris","artist-credit":[{"name":"A","joinphrase":" & "},{"name":"B"}],"releases":[{"title":"R"}],"first-release-date":"1994"}]}"#;
    let (base, _) = stand_in(vec![(200, body.into())]);
    let hits = ask(&MusicBrainz, &base, Scope::Songs, "t", false).unwrap();
    assert_eq!((hits[0].artist.as_deref(), hits[0].duration_secs, labels(&hits[0])), (Some("A & B"), Some(61.5), vec![("Live", true)]));
}

#[test]
fn asks_once_and_puts_failures_into_words() {
    let (base, seen) = stand_in(vec![(200, r#"{"data":[]}"#.into()), (500, "{}".into())]);
    for q in ["same words", "  Same   WORDS "] {
        assert_eq!(ask(&Deezer, &base, Scope::Albums, q, false), Ok(vec![]));
    }
    assert_eq!(seen.try_iter().count(), 1);
    assert_eq!(ask(&Deezer, &base, Scope::Albums, "", false), Ok(vec![]));
    assert!(ask(&Deezer, &base, Scope::Albums, "other", false).unwrap_err().message.contains("HTTP 500"));
    assert!(ask(&Deezer, "http://127.0.0.1:9", Scope::Albums, "gone", false).unwrap_err().message.contains("connection"));
    assert!(!search("nowhere", Scope::Songs, "x").unwrap_err().retry);
}

#[test]
fn a_busy_service_is_asked_again_and_then_left_alone() {
    let busy = || (503, "{}".to_string());
    let (base, seen) = stand_in(vec![busy(), busy(), (200, r#"{"artists":[{"id":"ab","name":"N"}]}"#.into())]);
    assert_eq!(ask(&MusicBrainz, &base, Scope::Artists, "n", false).unwrap()[0].title, "N");
    assert_eq!(seen.try_iter().count(), 3);
    let (base, seen) = stand_in((0..9).map(|_| busy()).collect());
    assert!(ask(&MusicBrainz, &base, Scope::Artists, "n", false).unwrap_err().retry);
    assert_eq!(seen.try_iter().count(), 1 + TRIES_MORE as usize);
}

/// Search and Import are two features that happen to share a screen. This
/// reads the source to keep it so: no call from one to the other, and nothing
/// in Search that could write a file. The one program it runs, yt-dlp, is told
/// to list and never to download.
#[test]
fn search_and_import_stay_apart() {
    let code = |s: &str| s.lines().filter(|l| !l.trim_start().starts_with("//")).collect::<Vec<_>>().join("\n");
    for (name, file) in [
        ("mod.rs", include_str!("mod.rs")),
        ("commands.rs", include_str!("commands.rs")),
        ("providers.rs", include_str!("providers.rs")),
        ("youtube.rs", include_str!("youtube.rs")),
        ("ui", include_str!("../../../src/js/ui/discover/search.js")),
    ] {
        let file = code(file);
        for banned in ["import::", "Command::", "std::fs", "ffmpeg", "import_", "discover/import", "./import.js", "scan::"] {
            assert!(!file.contains(banned), "search/{name} mentions {banned}");
        }
    }
    for (name, file) in [
        ("mod.rs", include_str!("../import/mod.rs")),
        ("commands.rs", include_str!("../import/commands.rs")),
        ("ytdlp.rs", include_str!("../import/ytdlp.rs")),
        ("finish.rs", include_str!("../import/finish.rs")),
        ("ui", include_str!("../../../src/js/ui/discover/import.js")),
    ] {
        let file = code(file);
        for banned in ["search::", "search_", "./search.js", "discover/search"] {
            assert!(!file.contains(banned), "import/{name} mentions {banned}");
        }
    }
}

#[test]
fn youtube_is_listed_and_never_downloaded() {
    let arg = |scope, words: &str| youtube::arguments(scope, words).iter().map(|a| a.to_string_lossy().into_owned()).collect::<Vec<_>>();
    let songs = arg(Scope::Songs, "--exec rm & x");
    for wanted in ["--ignore-config", "--flat-playlist", "--skip-download", "--no-cache-dir", "--dump-single-json"] {
        assert!(songs.iter().any(|a| a == wanted), "{wanted}");
    }
    assert_eq!(songs[songs.len() - 2..], ["--", "ytsearch20:--exec rm & x"]);
    assert!(arg(Scope::Albums, "a&b=c").last().unwrap().starts_with("https://www.youtube.com/results?search_query=a%26b%3Dc&sp="));

    let json = serde_json::json!({"entries": [
        {"id": "a", "title": "Band - Song (Official Video)", "url": "https://www.youtube.com/watch?v=a", "duration": 200.0, "channel": "BandVEVO", "channel_is_verified": true, "thumbnails": [{"url": "https://i.ytimg.com/s.jpg", "width": 100}, {"url": "https://i.ytimg.com/m.jpg", "width": 360}, {"url": "https://i.ytimg.com/l.jpg", "width": 720}]},
        {"id": "b", "title": "Song", "url": "https://www.youtube.com/watch?v=b", "channel": "Band - Topic"},
        {"id": "c", "title": null, "url": "https://www.youtube.com/watch?v=c"}]});
    let hits = youtube::read(&json, Scope::Songs);
    assert_eq!(hits.len(), 2);
    // An uploader isn't an artist, unless the channel is the artist's own
    // one that YouTube makes.
    assert_eq!((hits[0].artist.as_deref(), hits[0].uploader.as_deref(), hits[0].artwork.as_deref()), (None, Some("BandVEVO"), Some("https://i.ytimg.com/m.jpg")));
    assert_eq!((labels(&hits[0]), hits[0].note.as_deref()), (vec![("Official video", false)], Some("Verified channel")));
    assert_eq!((hits[1].artist.as_deref(), labels(&hits[1]), hits[1].duration_secs), (Some("Band"), vec![("Official audio", true)], None));
}

#[test]
fn youtube_without_its_program_says_so() {
    let e = ask(&youtube::YouTube(|| None), "none", Scope::Songs, "x", false).unwrap_err();
    assert!(e.message.contains("yt-dlp") && e.message.contains("install"), "{}", e.message);
}

/// The real services: `cargo test --lib live_sources -- --ignored --nocapture`.
#[test]
#[ignore = "goes online"]
fn live_sources() {
    let mut silent = Vec::new();
    for s in list() {
        for (scope, words) in [(Scope::Songs, "grateful dead ripple"), (Scope::Albums, "kind of blue"), (Scope::Artists, "miles davis")] {
            match search(s.id, scope, words) {
                Ok(hits) => {
                    println!("\n{} {scope:?}: {}", s.name, hits.len());
                    hits.iter().take(3).for_each(|h| println!("  {h:?}"));
                    if hits.is_empty() {
                        silent.push(format!("{} {scope:?}: nothing", s.name));
                    }
                }
                Err(e) => silent.push(format!("{} {scope:?}: {}", s.name, e.message)),
            }
        }
    }
    assert!(silent.is_empty(), "{silent:#?}");
}
