use crate::programs::process::{run, Trouble};
use super::ytdlp::{explain, read, read_progress, web_address};
use super::*;
use serde_json::json;
use std::fs;

/// A folder of its own for one test, gone afterwards.
struct Room(PathBuf);
impl Room {
    fn new(name: &str) -> Self {
        let p = std::env::temp_dir().join(format!("ethereal-import-test-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&p);
        fs::create_dir_all(p.join("library")).unwrap();
        Self(p)
    }
    fn library(&self) -> PathBuf {
        self.0.join("library")
    }
    fn files(&self) -> Vec<String> {
        let mut f: Vec<_> = fs::read_dir(self.library()).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        f.sort();
        f
    }
}
impl Drop for Room {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn request(room: &Room, target: Target) -> Request {
    Request {
        url: "https://example.org/track".into(),
        format_id: "a1".into(),
        codec: Some("pcm_s16le".into()),
        target,
        quality: Quality::Best,
        page: Names { title: Some("Tone".into()), artist: Some("Tester".into()), ..Names::default() },
        typed: Names::default(),
        duration_secs: Some(1.0),
        folder: room.library(),
        anyway: false,
    }
}

#[test]
fn takes_web_addresses_only() {
    assert_eq!(web_address("  https://example.org/a?b=c ").unwrap(), "https://example.org/a?b=c");
    for bad in ["", "ytsearch:song", "file:///etc/passwd", "--exec=rm", "example.org/a", "https://a.org https://b.org", "https://", "ftp://a.org/x"] {
        assert!(web_address(bad).is_err(), "{bad}");
    }
}

#[test]
fn formats_carry_only_what_the_page_states() {
    let info = json!({"title": "Artist - Song", "uploader": "Someone", "duration": 200.5, "webpage_url": "https://example.org/x", "formats": [
        {"format_id": "sb0", "ext": "mhtml", "acodec": "none", "vcodec": "none"},
        {"format_id": "139", "ext": "m4a", "acodec": "mp4a.40.5", "vcodec": "none", "abr": 48.8, "asr": 22050, "audio_channels": 2, "filesize": 1000},
        {"format_id": "251", "ext": "webm", "acodec": "opus", "vcodec": "none", "abr": 130.2, "asr": 48000, "audio_channels": 2, "filesize_approx": 3000.0},
        {"format_id": "x", "ext": "wav", "acodec": "pcm_s16le", "vcodec": "none"},
        {"format_id": "18", "ext": "mp4", "acodec": "mp4a.40.2", "vcodec": "avc1"},
        {"format_id": "d", "ext": "m4a", "acodec": "mp4a.40.2", "vcodec": "none", "has_drm": true}]});
    let i = read("https://example.org/x", &info).unwrap();
    assert_eq!(i.formats.iter().map(|f| f.id.as_str()).collect::<Vec<_>>(), ["x", "251", "139"]);
    let (wav, opus, aac) = (&i.formats[0], &i.formats[1], &i.formats[2]);
    assert_eq!((wav.lossless, wav.bitrate_kbps, wav.sample_rate, wav.size), (Some(true), None, None, None));
    assert_eq!((opus.lossless, opus.size, opus.size_estimated), (Some(false), Some(3000), true));
    // The player can't play Opus, so it isn't offered as it is.
    assert_eq!(opus.targets.iter().map(|c| c.target).collect::<Vec<_>>(), [Target::Mp3, Target::Flac]);
    assert_eq!(aac.targets[0], super::ytdlp::Choice { target: Target::Original, needs_ffmpeg: false });
    // No artist was stated, so there is none; the uploader stays the uploader.
    assert_eq!((i.artist, i.uploader.as_deref()), (None, Some("Someone")));
}

#[test]
fn says_no_to_lists_broadcasts_protected_and_silent_pages() {
    let no = |v| read("https://example.org", &v).unwrap_err().message;
    assert!(no(json!({"_type": "playlist", "entries": [{}, {}]})).contains("a list of 2"));
    assert!(no(json!({"is_live": true, "formats": []})).contains("live broadcast"));
    assert!(no(json!({"formats": [{"format_id": "1", "ext": "m4a", "acodec": "aac", "has_drm": true}]})).contains("protected"));
    assert!(no(json!({"formats": [{"format_id": "1", "ext": "mp4", "acodec": "none", "vcodec": "avc1"}]})).contains("no audio"));
}

#[test]
fn explains_failures() {
    let of = |s: &str| explain(Trouble::Failed(format!("WARNING: x\nERROR: {s}\n")));
    assert!(of("[youtube] a: Private video. Sign in if you've been granted access").message.contains("private"));
    assert!(of("Unsupported URL: https://a.org").message.contains("doesn't know this site"));
    assert!(of("[youtube] a: Video unavailable. This video has been removed").message.contains("any more"));
    assert!(of("unable to download video data: HTTP Error 403: Forbidden").retry);
    assert!(!of("[x] This video is DRM protected").retry);
    assert!(explain(Trouble::Cancelled).cancelled);
}

#[test]
fn reads_progress_and_ignores_the_rest() {
    let p = read_progress("ethereal|50|NA|200.7|1000.5").unwrap();
    assert_eq!((p.done, p.total, p.speed), (50, Some(200), Some(1000.5)));
    let p = read_progress("ethereal|50|100|NA|NA").unwrap();
    assert_eq!((p.total, p.speed), (Some(100), None));
    assert!(read_progress("[download] 50%").is_none() && read_progress("ethereal|NA|NA").is_none());
}

#[test]
fn names_files_safely() {
    use super::finish::file_name;
    assert_eq!(file_name("AC/DC", "What?: \"It\""), "AC_DC - What__ _It_");
    assert_eq!(file_name("", "../../etc/passwd"), "_.._etc_passwd");
    assert_eq!(file_name("", "con"), "_con");
    assert_eq!(file_name("", " .. "), "Imported track");
    assert!(file_name("ä".repeat(300).as_str(), "x").len() <= 180);
}

#[test]
fn knows_how_old_a_version_is() {
    use crate::programs::tools::released;
    assert_eq!(released("2024.02.29"), Some(19_782));
    assert_eq!(released("2024.03.01.123456"), Some(19_783));
    assert_eq!(released("nightly"), None);
}

#[test]
fn never_writes_over_a_file() {
    let room = Room::new("place");
    let new = room.0.join("track.mp3");
    fs::write(&new, "new").unwrap();
    fs::write(room.library().join("A - T.mp3"), "old").unwrap();
    let to = super::finish::place(&new, &room.library(), "A", "T").unwrap();
    assert!(to.ends_with("A - T (2).mp3"));
    assert_eq!(fs::read_to_string(room.library().join("A - T.mp3")).unwrap(), "old");
    assert_eq!(room.files(), ["A - T (2).mp3", "A - T.mp3"]);
}

/// The queue, with scripts standing in for the programs.
#[cfg(unix)]
mod queue {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    fn wav(secs: u32) -> Vec<u8> {
        let data = 8000 * 2 * secs;
        let mut b = Vec::new();
        b.extend(b"RIFF");
        b.extend((36 + data).to_le_bytes());
        b.extend(b"WAVEfmt ");
        b.extend(16u32.to_le_bytes());
        b.extend([1, 0, 1, 0]);
        b.extend(8000u32.to_le_bytes());
        b.extend(16000u32.to_le_bytes());
        b.extend([2, 0, 16, 0]);
        b.extend(b"data");
        b.extend(data.to_le_bytes());
        b.resize(44 + data as usize, 0);
        b
    }

    /// A yt-dlp that notes its arguments, then does `then` in the folder it
    /// was told to download to.
    fn stand_in(room: &Room, then: &str) -> Queue {
        let script = room.0.join("yt-dlp");
        fs::write(room.0.join("tone.wav"), wav(1)).unwrap();
        fs::write(&script, format!("#!/bin/sh\nroom='{}'\nprintf '%s\\n' \"$@\" >> \"$room/args\"\nwhile [ $# -gt 0 ]; do [ \"$1\" = --paths ] && cd \"$2\"; shift; done\n{then}\n", room.0.display())).unwrap();
        fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();
        let tools = Tools { supported: true, ytdlp: Some(tools::Ytdlp { path: script, version: "1".into(), age_days: None, old: false, update: String::new() }), ..Tools::default() };
        Queue::new(room.0.join("staging"), Arc::new(move || tools.clone()), Arc::new(|_| {}))
    }
    fn wait(q: &Queue, until: impl Fn(&Job) -> bool) -> Job {
        for _ in 0..500 {
            if let Some(j) = q.jobs().into_iter().last().filter(&until) {
                return j;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        panic!("still {:?}", q.jobs());
    }
    fn staged(room: &Room) -> usize {
        fs::read_dir(room.0.join("staging")).map_or(0, |d| d.count())
    }

    #[test]
    fn adds_a_track_and_tells_what_it_is() {
        let room = Room::new("adds");
        let q = stand_in(&room, "cp \"$room/tone.wav\" source.wav");
        q.add(request(&room, Target::Original)).unwrap();
        let j = wait(&q, |j| j.stage.over());
        let made = j.made.expect("made");
        assert_eq!((made.sample_rate, made.bits_per_sample, made.lossless, made.converted), (8000, Some(16), true, false));
        assert_eq!(room.files(), ["Tester - Tone.wav"]);
        // Found by the library's own scan, with its names.
        let t = &crate::scan::scan_folder(&room.library().to_string_lossy()).unwrap()[0];
        assert_eq!((t.title.as_str(), t.artist.as_str()), ("Tone", "Tester"));
        assert_eq!(staged(&room), 0);
        // The address goes last, after "--", as one argument.
        let args = fs::read_to_string(room.0.join("args")).unwrap();
        assert!(args.ends_with("--\nhttps://example.org/track\n") && args.starts_with("--ignore-config\n--no-exec\n"), "{args}");

        // The same again is noticed, and only added when asked to.
        let again = q.add(request(&room, Target::Original)).unwrap();
        assert_eq!(wait(&q, |j| j.id == again.id && j.stage.over()).stage, Stage::Duplicate);
        assert_eq!(room.files().len(), 1);
        q.retry(again.id, true);
        assert_eq!(wait(&q, |j| j.stage.over()).stage, Stage::Done);
        assert_eq!(room.files(), ["Tester - Tone (2).wav", "Tester - Tone.wav"]);
    }

    #[test]
    fn a_failure_leaves_nothing_and_can_be_retried() {
        let room = Room::new("fails");
        let q = stand_in(&room, "if [ -e \"$room/ok\" ]; then cp \"$room/tone.wav\" source.wav; else echo half > source.wav.part; echo 'ERROR: [x] Unable to download: timed out' >&2; exit 1; fi");
        let id = q.add(request(&room, Target::Original)).unwrap().id;
        let j = wait(&q, |j| j.stage.over());
        assert_eq!(j.stage, Stage::Failed);
        assert!(j.problem.unwrap().retry);
        assert_eq!((room.files().len(), staged(&room)), (0, 0));
        fs::write(room.0.join("ok"), "").unwrap();
        q.retry(id, false);
        assert_eq!(wait(&q, |j| j.stage.over()).stage, Stage::Done);
        q.forget(id);
        assert!(q.jobs().is_empty() && room.files().len() == 1);
    }

    #[test]
    fn a_file_that_does_not_play_or_is_cut_short_is_not_added() {
        for (name, then) in [("junk", "echo '<html>not music</html>' > source.wav"), ("empty", ": > source.wav"), ("none", "true")] {
            let room = Room::new(name);
            let q = stand_in(&room, then);
            q.add(request(&room, Target::Original)).unwrap();
            assert_eq!(wait(&q, |j| j.stage.over()).stage, Stage::Failed, "{name}");
            assert!(room.files().is_empty());
        }
        let room = Room::new("short");
        let q = stand_in(&room, "cp \"$room/tone.wav\" source.wav");
        q.add(Request { duration_secs: Some(180.0), ..request(&room, Target::Original) }).unwrap();
        assert!(wait(&q, |j| j.stage.over()).problem.unwrap().message.contains("Only 1 of 180"));
        assert!(room.files().is_empty());
    }

    #[test]
    fn cancelling_ends_the_program_and_what_it_started() {
        let room = Room::new("cancel");
        // Starts a program of its own, as yt-dlp does with FFmpeg.
        let q = stand_in(&room, "sleep 60 & echo $! > \"$room/child\"; echo 'ethereal|10|100|NA|5'; wait");
        let first = q.add(request(&room, Target::Original)).unwrap().id;
        let j = wait(&q, |j| j.progress.is_some());
        assert_eq!((j.stage, j.progress, j.speed), (Stage::Downloading, Some(0.1), Some(5.0)));
        // The same thing isn't put in line twice; another waits its turn.
        assert!(q.add(request(&room, Target::Original)).is_err());
        let second = q.add(Request { format_id: "a2".into(), ..request(&room, Target::Original) }).unwrap().id;
        q.cancel(second);
        assert_eq!(wait(&q, |j| j.stage.over()).id, second);
        q.cancel(first);
        for _ in 0..200 {
            if q.jobs()[0].stage == Stage::Cancelled {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(q.jobs()[0].stage, Stage::Cancelled);
        let child = fs::read_to_string(room.0.join("child")).unwrap();
        let gone = (0..100).any(|_| {
            std::thread::sleep(Duration::from_millis(20));
            // Ended: no entry, or one only waiting to be collected.
            fs::read_to_string(format!("/proc/{}/stat", child.trim())).map_or(true, |s| s.contains(") Z"))
        });
        assert!(gone || !cfg!(target_os = "linux"));
        assert_eq!((room.files().len(), staged(&room)), (0, 0));
    }

    #[test]
    fn a_missing_ffmpeg_only_stops_what_needs_it() {
        let room = Room::new("noffmpeg");
        let q = stand_in(&room, "cp \"$room/tone.wav\" source.wav");
        q.add(request(&room, Target::Mp3)).unwrap();
        assert!(wait(&q, |j| j.stage.over()).problem.unwrap().message.contains("needs FFmpeg"));
        assert!(!room.0.join("args").exists(), "nothing is downloaded for it");
        q.add(request(&room, Target::Original)).unwrap();
        assert_eq!(wait(&q, |j| j.stage.over()).stage, Stage::Done);
    }

    #[test]
    fn a_silent_program_is_given_up_on() {
        let quiet = run(Path::new("/bin/sh"), &["-c".into(), "sleep 30".into()], &AtomicBool::new(false), Duration::from_millis(200), &mut |_| {});
        assert_eq!(quiet, Err(Trouble::Silent));
    }
}

/// The whole way with the real yt-dlp and FFmpeg, against a web server of the
/// test's own: `cargo test --lib real_tools -- --ignored --nocapture`.
#[test]
#[ignore = "needs yt-dlp and FFmpeg"]
fn real_tools() {
    use std::io::{BufRead, BufReader, Write};
    let found = tools::find();
    println!("{found:#?}");
    let (yt, ff) = (found.ytdlp.expect("yt-dlp"), found.ffmpeg.expect("ffmpeg"));
    let room = Room::new("real");
    let site = room.0.join("site");
    fs::create_dir_all(&site).unwrap();
    let make = |name: &str, codec: &[&str]| {
        let mut a: Vec<std::ffi::OsString> = ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=6:sample_rate=48000"].map(Into::into).into();
        a.extend(codec.iter().map(Into::into));
        a.extend(["-metadata", "title=Real Title", "-metadata", "artist=Real Artist", "-ac", "2"].map(Into::into));
        a.push(site.join(name).into());
        run(&ff.path, &a, &AtomicBool::new(false), Duration::from_secs(60), &mut |_| {}).unwrap();
    };
    make("a.mp3", &["-c:a", "libmp3lame", "-b:a", "128k"]);
    make("b.flac", &["-c:a", "flac"]);
    make("c.webm", &["-c:a", "libopus"]);
    make("d.m4a", &["-c:a", "aac"]);
    make("e.mp4", &["-f", "lavfi", "-i", "color=s=64x64:d=6", "-c:a", "aac", "-pix_fmt", "yuv420p"]);
    // Says it's an MP3 but tells FFmpeg to open another file.
    fs::write(site.join("evil.mp3"), format!("ffconcat version 1.0\nfile '{}'\n", site.join("a.mp3").display())).unwrap();

    let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", server.local_addr().unwrap());
    std::thread::spawn(move || {
        for c in server.incoming().flatten() {
            let site = site.clone();
            std::thread::spawn(move || {
                let mut c = c;
                let mut r = BufReader::new(c.try_clone().unwrap());
                let mut first = String::new();
                let _ = r.read_line(&mut first);
                let mut from = 0;
                loop {
                    let mut h = String::new();
                    if r.read_line(&mut h).unwrap_or(0) < 3 {
                        break;
                    }
                    if let Some(n) = h.to_lowercase().strip_prefix("range: bytes=").and_then(|v| v.split('-').next()?.parse::<usize>().ok()) {
                        from = n;
                    }
                }
                let name = first.split(' ').nth(1).unwrap_or("/").trim_start_matches('/').to_string();
                let Ok(body) = fs::read(site.join(&name)) else {
                    let _ = write!(c, "HTTP/1.1 404 No\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                    return;
                };
                let kind = match name.rsplit('.').next().unwrap() {
                    "mp3" => "audio/mpeg",
                    "flac" => "audio/flac",
                    "webm" => "audio/webm",
                    "m4a" => "audio/mp4",
                    _ => "video/mp4",
                };
                let part = &body[from.min(body.len())..];
                let _ = write!(c, "HTTP/1.1 {}\r\nContent-Type: {kind}\r\nAccept-Ranges: bytes\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", if from > 0 { "206 Partial" } else { "200 OK" }, part.len());
                if !first.starts_with("HEAD") {
                    let _ = c.write_all(part);
                }
            });
        }
    });

    let q = Queue::new(room.0.join("staging"), Arc::new(tools::find), Arc::new(|_| {}));
    let go = |file: &str, target: Target, anyway: bool| {
        let i = ytdlp::inspect(&yt.path, &format!("{base}/{file}"), &AtomicBool::new(false)).unwrap();
        let f = i.formats[0].clone();
        println!("\n{file}: {f:?}");
        let page = Names { title: Some(i.title), artist: i.artist, album: i.album, year: i.year };
        let r = Request { url: i.url, format_id: f.id, codec: f.codec, target, quality: Quality::Best, page, typed: Names::default(), duration_secs: i.duration_secs, folder: room.library(), anyway };
        let id = q.add(r).unwrap().id;
        for _ in 0..1500 {
            if let Some(j) = q.jobs().into_iter().find(|j| j.id == id && j.stage.over()) {
                println!("{:?} {:?} {:?}", j.stage, j.made, j.problem);
                return j;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        panic!("too slow");
    };
    let made = |j: Job| j.made.expect("made");

    // As it is; the file's own names win over the page's, which is "a".
    let j = go("a.mp3", Target::Original, false);
    assert_eq!((j.title.as_str(), j.artist.as_deref()), ("Real Title", Some("Real Artist")));
    let m = made(j);
    assert_eq!((m.codec.as_str(), m.sample_rate, m.lossless, m.bitrate_kbps), ("mp3", 48_000, false, 128.0));
    assert_eq!(go("a.mp3", Target::Original, false).stage, Stage::Duplicate);
    // Lossless to MP3 is MP3: lossy, and with no bit depth.
    let m = made(go("b.flac", Target::Mp3, true));
    assert_eq!((m.codec.as_str(), m.lossless, m.bits_per_sample, m.converted), ("mp3", false, None, true));
    assert!(made(go("b.flac", Target::Original, true)).lossless);
    assert_eq!(made(go("c.webm", Target::Mp3, true)).codec, "mp3");
    assert_eq!(made(go("c.webm", Target::Flac, true)).codec, "flac");
    assert_eq!(made(go("d.m4a", Target::Original, true)).codec, "aac");
    assert_eq!(made(go("e.mp4", Target::Mp3, true)).codec, "mp3");
    assert_eq!(go("evil.mp3", Target::Mp3, true).stage, Stage::Failed);
    let gone = ytdlp::inspect(&yt.path, &format!("{base}/nothing.mp3"), &AtomicBool::new(false)).unwrap_err();
    println!("{gone:?}");
    assert!(gone.message.contains("any more"));
    for t in crate::scan::scan_folder(&room.library().to_string_lossy()).unwrap() {
        println!("{} by {}", t.title, t.artist);
        assert_eq!((t.title.as_str(), t.artist.as_str()), ("Real Title", "Real Artist"));
        assert!((t.duration_secs - 6.0).abs() < 0.2);
    }
    assert_eq!(room.files().len(), 7);
}
