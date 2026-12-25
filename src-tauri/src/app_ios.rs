//! The app side of iOS playback: runs the queue, answers the lock screen,
//! and keeps it up to date. All of it works while the page is suspended.

use super::AppState;
use ethereal_player::audio::{AudioCommand, PlayerHandle};
use ethereal_player::ios::{self, Artwork, Event, NowPlaying};
use ethereal_player::queue::{Queue, QueuedTrack};
use ethereal_player::scan;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

static QUEUE: Mutex<Option<Queue>> = Mutex::new(None);
static KEEP_AWAKE: AtomicBool = AtomicBool::new(false);

fn with_queue<T>(f: impl FnOnce(&mut Queue) -> T) -> T {
    let mut queue: MutexGuard<Option<Queue>> = QUEUE.lock().unwrap_or_else(|e| e.into_inner());
    f(queue.get_or_insert_with(Queue::default))
}

pub fn set_queue(audio: &PlayerHandle, tracks: Vec<QueuedTrack>) {
    ethereal_player::log!("[ui] library: {} tracks", tracks.len());
    let (before, after) = with_queue(|q| {
        let next = |q: &Queue| q.next().map(|t| t.path.clone());
        let before = next(q);
        q.set(tracks);
        (before, next(q))
    });
    // Music added while a track plays can change what follows it.
    if after != before {
        if let Some(path) = after {
            let _ = audio.send(AudioCommand::QueueNext(path));
        }
    }
}

pub fn current_track() -> Option<String> {
    with_queue(|q| q.current().map(|t| t.path.clone()))
}

pub fn set_keep_awake(on: bool) {
    KEEP_AWAKE.store(on, Ordering::Relaxed);
}

/// Plays `path` and has the engine ready the track after it.
pub fn play(audio: &PlayerHandle, path: &str) -> Result<(), String> {
    audio.send(AudioCommand::Load(path.to_string())).map_err(|e| e.to_string())?;
    advanced(audio, path);
    Ok(())
}

/// The engine is on `path` now: line up what follows it.
pub fn advanced(audio: &PlayerHandle, path: &str) {
    let next = with_queue(|q| {
        q.start(path);
        q.next().map(|t| t.path.clone())
    });
    if let Some(next) = next {
        let _ = audio.send(AudioCommand::QueueNext(next));
    }
}

pub fn start(app: &AppHandle) {
    let handle = app.clone();
    ios::listen(move |event| answer(&handle, event));
    let handle = app.clone();
    std::thread::spawn(move || mirror(&handle));

    // For the simulator check in .github/workflows/ios.yml, which can't tap:
    // plays this file from the music folder.
    if let Some(path) = std::env::var_os("ETHEREAL_PLAY").and_then(|name| Some(dirs::document_dir()?.join(name))) {
        let handle = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(8));
            let path = path.to_string_lossy().to_string();
            match play(&handle.state::<AppState>().audio, &path) {
                Ok(()) => drop(handle.emit("track-changed", path)),
                Err(e) => ethereal_player::log!("[ui] couldn't play {path}: {e}"),
            }
        });
    }
}

fn answer(app: &AppHandle, event: Event) {
    let state = app.state::<AppState>();
    let audio = &state.audio;
    let frame = audio.frame();
    let ended = !frame.playing && frame.duration_secs > 0.0 && frame.position_secs >= frame.duration_secs - 0.25;
    // Plays a track the page didn't ask for, and tells it.
    let play_other = |path: Option<String>| {
        if let Some(path) = path {
            if play(audio, &path).is_ok() {
                let _ = app.emit("track-changed", path);
            }
        }
    };
    let send = |command| {
        let _ = audio.send(command);
    };
    match event {
        Event::Play | Event::Toggle if ended => play_other(current_track()),
        Event::Play => send(AudioCommand::SetPlaying(true)),
        Event::Pause => send(AudioCommand::SetPlaying(false)),
        Event::Toggle => send(AudioCommand::TogglePause),
        Event::Next => play_other(with_queue(|q| q.next().map(|t| t.path.clone()))),
        Event::Previous if frame.position_secs > 3.0 => send(AudioCommand::Seek(0.0)),
        Event::Previous => play_other(with_queue(|q| q.previous().map(|t| t.path.clone()))),
        Event::Seek(seconds) => send(AudioCommand::Seek(seconds)),
        Event::Interrupted => send(AudioCommand::Interrupted),
        Event::Reset => send(AudioCommand::ReopenOutput),
    }
}

/// Shows the engine's state on the lock screen. iOS runs the clock itself
/// from the last position and rate, so this only speaks up when the track,
/// play/pause or the length changes, or the position jumps.
fn mirror(app: &AppHandle) {
    struct Shown {
        path: String,
        playing: bool,
        duration: f32,
        position: f32,
        at: Instant,
    }
    let mut shown: Option<Shown> = None;
    let mut art: Option<Artwork> = None;
    let mut awake = false;
    loop {
        std::thread::sleep(Duration::from_millis(400));
        let frame = app.state::<AppState>().audio.frame();

        let keep = frame.playing && KEEP_AWAKE.load(Ordering::Relaxed);
        if keep != awake {
            awake = keep;
            let _ = app.run_on_main_thread(move || ios::keep_screen_on(keep));
        }

        let Some(track) = with_queue(|q| q.current().cloned()) else { continue };
        let new_track = shown.as_ref().is_none_or(|s| s.path != track.path);
        let changed = shown.as_ref().is_none_or(|s| {
            let expected = s.position + if s.playing { s.at.elapsed().as_secs_f32() } else { 0.0 };
            s.playing != frame.playing || (s.duration - frame.duration_secs).abs() > 0.5 || (expected - frame.position_secs).abs() > 1.5
        });
        if !new_track && !changed {
            continue;
        }
        if new_track {
            ethereal_player::log!("[ui] now playing: {} by {}", track.title, track.artist);
            let from_file = |path: &str| scan::album_art(path).ok().flatten();
            art = from_file(&track.path)
                .or_else(|| track.art_path.as_deref().and_then(from_file))
                .and_then(|(_, data)| Artwork::new(&data));
        }
        ios::set_now_playing(
            &NowPlaying {
                title: &track.title,
                artist: &track.artist,
                album: &track.album,
                duration: frame.duration_secs as f64,
                position: frame.position_secs as f64,
                playing: frame.playing,
            },
            art.as_ref(),
        );
        shown = Some(Shown {
            path: track.path,
            playing: frame.playing,
            duration: frame.duration_secs,
            position: frame.position_secs,
            at: Instant::now(),
        });
    }
}
