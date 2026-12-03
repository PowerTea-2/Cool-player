use ethereal_player::audio::{AudioCommand, Diagnostics, FrameSnapshot, PlayerHandle};
use ethereal_player::scan::{self, Track};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;

struct AppState {
    audio: PlayerHandle,
}

// Heavy or blocking commands are `async` so Tauri runs them off the main
// thread — a sync command blocks the window's event loop (and every
// animation frame) for as long as it takes.

#[tauri::command]
async fn scan_folder(path: String) -> Result<Vec<Track>, String> {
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
async fn pick_folder(app: AppHandle) -> Option<String> {
    // Calls the dialog plugin's Rust API directly rather than going through
    // its JS bindings — sidesteps needing the @tauri-apps/plugin-dialog npm
    // package (and its own ACL permissions) in a project with no bundler.
    app.dialog()
        .file()
        .blocking_pick_folder()
        .map(|p| p.to_string())
}

#[tauri::command]
async fn get_album_art(path: String) -> Result<Option<String>, String> {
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

/// One call per animation frame: spectrum, bands, onsets, levels, position.
#[tauri::command]
fn get_frame(state: State<AppState>) -> FrameSnapshot {
    state.audio.frame()
}

/// Full engine report for the settings screen (polled a few times a second).
#[tauri::command]
async fn get_diagnostics(state: State<'_, AppState>) -> Result<Diagnostics, String> {
    state.audio.diagnostics().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_volume(state: State<AppState>, volume: f32) -> Result<(), String> {
    state
        .audio
        .send(AudioCommand::SetVolume(volume))
        .map_err(|e| e.to_string())
}

/// Enumerating ALSA devices opens each one, which takes a while; keep it
/// off the main thread.
#[tauri::command]
async fn list_audio_devices() -> Vec<String> {
    tauri::async_runtime::spawn_blocking(ethereal_player::fidelity::list_output_devices)
        .await
        .unwrap_or_default()
}

/// None (or an empty name) means automatic.
#[tauri::command]
fn set_output_device(state: State<AppState>, name: Option<String>) -> Result<(), String> {
    let name = name.filter(|n| !n.is_empty());
    state
        .audio
        .send(AudioCommand::SetOutputDevice(name))
        .map_err(|e| e.to_string())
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
            get_frame,
            get_diagnostics,
            set_volume,
            list_audio_devices,
            set_output_device,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
