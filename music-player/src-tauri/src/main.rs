use ethereal_player::audio::{AudioCommand, Diagnostics, FrameSnapshot, PlayerHandle};
use ethereal_player::lyrics;
use ethereal_player::scan::{self, Track};
use ethereal_player::sysinfo::{self, GpuInfo};
use serde::Serialize;
use std::sync::atomic::{AtomicU8, Ordering};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;

struct AppState {
    audio: PlayerHandle,
}

/// Whether the webview's 60 fps pacing was lifted: 0 not attempted (not
/// Linux), 1 lifted, 2 this WebKitGTK has no switch for it.
static FRAME_PACING: AtomicU8 = AtomicU8::new(0);

#[derive(Serialize)]
struct PlatformInfo {
    os: &'static str,
    webview: String,
    /// "display" when animation follows the monitor's refresh rate,
    /// "capped" when the webview holds it near 60 fps.
    frame_pacing: &'static str,
    gpus: Vec<GpuInfo>,
}

/// Facts the webview can't see for itself: the real GPU (WebKitGTK reports
/// a fixed "Apple GPU"), the webview engine's version, and frame pacing.
#[tauri::command]
async fn platform_info() -> PlatformInfo {
    let gpus = tauri::async_runtime::spawn_blocking(sysinfo::gpus).await.unwrap_or_default();
    let engine = if cfg!(target_os = "linux") {
        "WebKitGTK"
    } else if cfg!(windows) {
        "WebView2"
    } else {
        "WKWebView"
    };
    PlatformInfo {
        os: std::env::consts::OS,
        webview: match tauri::webview_version() {
            Ok(v) => format!("{engine} {v}"),
            Err(_) => engine.to_string(),
        },
        frame_pacing: match FRAME_PACING.load(Ordering::Relaxed) {
            2 => "capped",
            _ => "display",
        },
        gpus,
    }
}

/// WebKitGTK paces page rendering near 60 fps even on faster displays
/// (the `PreferPageRenderingUpdatesNear60FPS` feature, on by default), so a
/// 144 or 180 Hz monitor would still animate at 60. The feature switch API
/// exists from WebKitGTK 2.42; its symbols are looked up at run time so an
/// older WebKitGTK still starts, just capped.
#[cfg(target_os = "linux")]
mod webkit_pacing {
    use std::ffi::{c_char, c_int, c_void, CStr};

    type GetAll = unsafe extern "C" fn() -> *mut c_void;
    type ListLen = unsafe extern "C" fn(*mut c_void) -> usize;
    type ListGet = unsafe extern "C" fn(*mut c_void, usize) -> *mut c_void;
    type Ident = unsafe extern "C" fn(*mut c_void) -> *const c_char;
    type SetEnabled = unsafe extern "C" fn(*mut c_void, *mut c_void, c_int);
    type Unref = unsafe extern "C" fn(*mut c_void);

    unsafe fn sym(name: &CStr) -> *mut c_void {
        libc::dlsym(libc::RTLD_DEFAULT, name.as_ptr())
    }

    /// `settings` is the webview's `WebKitSettings*`. Returns whether the
    /// feature was found and switched off.
    pub fn follow_display_refresh(settings: *mut c_void) -> bool {
        unsafe {
            let ptrs = [
                sym(c"webkit_settings_get_all_features"),
                sym(c"webkit_feature_list_get_length"),
                sym(c"webkit_feature_list_get"),
                sym(c"webkit_feature_get_identifier"),
                sym(c"webkit_settings_set_feature_enabled"),
                sym(c"webkit_feature_list_unref"),
            ];
            if ptrs.iter().any(|p| p.is_null()) {
                return false;
            }
            let get_all: GetAll = std::mem::transmute(ptrs[0]);
            let len: ListLen = std::mem::transmute(ptrs[1]);
            let get: ListGet = std::mem::transmute(ptrs[2]);
            let ident: Ident = std::mem::transmute(ptrs[3]);
            let set_enabled: SetEnabled = std::mem::transmute(ptrs[4]);
            let unref: Unref = std::mem::transmute(ptrs[5]);

            let list = get_all();
            if list.is_null() {
                return false;
            }
            let mut found = false;
            for i in 0..len(list) {
                let feature = get(list, i);
                let id = ident(feature);
                if !id.is_null() && CStr::from_ptr(id).to_bytes() == b"PreferPageRenderingUpdatesNear60FPS" {
                    set_enabled(settings, feature, 0);
                    found = true;
                }
            }
            unref(list);
            found
        }
    }
}

#[cfg(target_os = "linux")]
fn unlock_frame_rate(window: &tauri::WebviewWindow) {
    let _ = window.with_webview(|wv| {
        use webkit2gtk::glib::translate::ToGlibPtr;
        use webkit2gtk::WebViewExt;
        let Some(settings) = wv.inner().settings() else { return };
        let ptr: *mut webkit2gtk::ffi::WebKitSettings = settings.to_glib_none().0;
        let lifted = webkit_pacing::follow_display_refresh(ptr.cast());
        FRAME_PACING.store(if lifted { 1 } else { 2 }, Ordering::Relaxed);
        if !lifted {
            eprintln!("[ui] this WebKitGTK can't lift its 60 fps pacing (needs 2.42 or newer)");
        }
    });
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

/// Lyrics from a .lrc beside the file, the file's tags, or (when `online`)
/// LRCLIB. Disk and network work, so it runs off the main thread.
#[tauri::command]
async fn get_lyrics(
    path: String,
    title: String,
    artist: String,
    album: String,
    duration: f64,
    online: bool,
) -> lyrics::LyricsReport {
    tauri::async_runtime::spawn_blocking(move || {
        lyrics::find(&lyrics::Query {
            path: &path,
            title: &title,
            artist: &artist,
            album: &album,
            duration_secs: duration,
            online,
        })
    })
    .await
    .unwrap_or_else(|e| lyrics::LyricsReport { lyrics: None, searched: Vec::new(), error: Some(e.to_string()) })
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

/// Take the sound card for this app alone (Linux), or give it back.
#[tauri::command]
fn set_exclusive(state: State<AppState>, on: bool) -> Result<(), String> {
    state
        .audio
        .send(AudioCommand::SetExclusive(on))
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
            #[cfg(target_os = "linux")]
            for window in app.webview_windows().values() {
                unlock_frame_rate(window);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            scan_folder,
            default_music_dir,
            pick_folder,
            get_album_art,
            get_lyrics,
            load_and_play,
            queue_next,
            toggle_pause,
            seek,
            get_frame,
            get_diagnostics,
            set_volume,
            list_audio_devices,
            set_output_device,
            set_exclusive,
            platform_info,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
