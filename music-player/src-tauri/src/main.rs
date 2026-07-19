use ethereal_player::audio::{AudioCommand, PlayerHandle};
use ethereal_player::scan::{self, Track};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;

struct AppState {
    audio: PlayerHandle,
}

#[derive(Serialize)]
struct Position {
    position_secs: f32,
    duration_secs: f32,
}

#[derive(Serialize)]
struct Bands {
    bass: f32,
    mid: f32,
    treble: f32,
}

#[tauri::command]
fn scan_folder(path: String) -> Result<Vec<Track>, String> {
    scan::scan_folder(&path).map_err(|e| e.to_string())
}

#[tauri::command]
fn default_music_dir() -> Option<String> {
    // XDG_MUSIC_DIR on Linux, ~/Music on macOS, the Music known-folder on
    // Windows — used to auto-populate the library on launch without
    // requiring the user to hunt for the folder picker first.
    dirs::audio_dir().map(|p| p.to_string_lossy().to_string())
}

#[tauri::command]
fn pick_folder(app: AppHandle) -> Option<String> {
    // Calls the dialog plugin's Rust API directly rather than going through
    // its JS bindings — sidesteps needing the @tauri-apps/plugin-dialog npm
    // package (and its own ACL permissions) in a project with no bundler.
    app.dialog()
        .file()
        .blocking_pick_folder()
        .map(|p| p.to_string())
}

#[tauri::command]
fn get_album_art(path: String) -> Result<Option<String>, String> {
    scan::extract_album_art(&path).map_err(|e| e.to_string())
}

#[tauri::command]
fn load_and_play(state: State<AppState>, path: String) -> Result<(), String> {
    // Load decodes in the background and starts playback itself once ready
    // (see audio.rs) — no separate Play needed, and sending one here would
    // race the decode: it could land on the still-playing previous track
    // before the new one is ready.
    state
        .audio
        .send(AudioCommand::Load(path))
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn queue_next(state: State<AppState>, path: String) -> Result<(), String> {
    // Decoded ahead of time on a background thread. If its native format
    // matches what's currently playing, the engine gaplessly hands off to
    // it the instant the current track ends (sample-accurate, no fade). If
    // the format differs, it can't be sample-accurate across a device
    // reopen, so the engine plays it via a fresh (small-gap) session
    // instead once the current track ends — see audio.rs's queue_next.
    state
        .audio
        .send(AudioCommand::QueueNext(path))
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn toggle_pause(state: State<AppState>) -> Result<(), String> {
    state
        .audio
        .send(AudioCommand::TogglePause)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn seek(state: State<AppState>, seconds: f64) -> Result<(), String> {
    state
        .audio
        .send(AudioCommand::Seek(seconds))
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn get_bands(state: State<AppState>) -> Result<Bands, String> {
    // bass/mid/treble, each independently normalized 0.0-1.0, polled by the
    // frontend's animation loop: bass drives the UI beat-pulse, mid drives
    // firefly bounce height, treble drives firefly glow brightness.
    let (bass, mid, treble) = state.audio.current_bands();
    Ok(Bands { bass, mid, treble })
}

#[tauri::command]
fn get_position(state: State<AppState>) -> Result<Position, String> {
    let (position_secs, duration_secs) = state.audio.current_position();
    Ok(Position {
        position_secs,
        duration_secs,
    })
}

#[tauri::command]
fn list_audio_devices() -> Vec<String> {
    // Diagnostic for "no audio but other apps work fine" — compare against
    // the "[audio] output: ..." line logged to the terminal when a track
    // loads, to see if the wrong device got picked.
    ethereal_player::fidelity::list_output_devices()
}

#[derive(Serialize)]
#[serde(tag = "kind")]
enum FidelityInfo {
    #[serde(rename = "exclusive")]
    Exclusive { rate: u32, depth: String },
    #[serde(rename = "best_effort")]
    BestEffort { reason: String },
    #[serde(rename = "unknown")]
    Unknown,
}

#[tauri::command]
fn get_fidelity(state: State<AppState>) -> FidelityInfo {
    use ethereal_player::decode::SourceFormat;
    use ethereal_player::fidelity::{FallbackReason, FidelityTier};

    match state.audio.current_fidelity() {
        None => FidelityInfo::Unknown,
        Some(FidelityTier::ExclusiveBitPerfect { rate, depth }) => FidelityInfo::Exclusive {
            rate,
            depth: match depth {
                SourceFormat::Pcm16 => "16-bit".to_string(),
                SourceFormat::Pcm24 => "24-bit".to_string(),
                SourceFormat::Float32 => "float".to_string(),
            },
        },
        Some(FidelityTier::BestEffort { reason }) => FidelityInfo::BestEffort {
            reason: match reason {
                FallbackReason::ExclusiveDenied => "exclusive access denied".to_string(),
                FallbackReason::UnsupportedFormat => "exclusive mode unavailable".to_string(),
            },
        },
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            // PlayerHandle needs an AppHandle so it can emit "track-changed"
            // from the audio thread when a gapless handoff auto-advances to
            // the next track — built here rather than in .manage() below
            // since the AppHandle only exists once the app is set up.
            let handle = app.handle().clone();
            let error_handle = handle.clone();
            app.manage(AppState {
                audio: PlayerHandle::spawn(
                    move |path| {
                        let _ = handle.emit("track-changed", path);
                    },
                    move |message| {
                        let _ = error_handle.emit("audio-error", message);
                    },
                ),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            scan_folder,
            default_music_dir,
            pick_folder,
            get_album_art,
            load_and_play,
            queue_next,
            toggle_pause,
            seek,
            get_bands,
            get_position,
            get_fidelity,
            list_audio_devices,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
