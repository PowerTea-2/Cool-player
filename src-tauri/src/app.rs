//! The app around the engine: its commands and its window.

use crate::audio::{AudioCommand, Diagnostics, FrameSnapshot, PlayerHandle};
use crate::covers;
use crate::import::commands::{self as import, Import};
use crate::lyrics;
use crate::scan::{self, Track};
use crate::search::commands as search;
use crate::sysinfo::{self, GpuInfo};
use crate::desktop;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

pub struct AppState {
    pub audio: PlayerHandle,
}

#[derive(Serialize)]
struct PlatformInfo {
    os: &'static str,
    webview: String,
    /// "display" when animation can follow the monitor's refresh rate,
    /// "capped" when something holds it near 60 fps (see `display`).
    frame_pacing: &'static str,
    /// Linux: the monitor's real refresh rate and what paces the webview.
    display: Option<display::Report>,
    gpus: Vec<GpuInfo>,
}

/// Facts the webview can't see for itself: the real GPU (WebKitGTK reports
/// a fixed "Apple GPU"), the webview engine's version, the monitor's real
/// refresh rate, and what paces animation.
#[tauri::command]
async fn platform_info(window: tauri::WebviewWindow) -> PlatformInfo {
    let gpus = tauri::async_runtime::spawn_blocking(sysinfo::gpus).await.unwrap_or_default();
    let engine = if cfg!(target_os = "linux") {
        "WebKitGTK"
    } else if cfg!(windows) {
        "WebView2"
    } else if cfg!(target_os = "android") {
        "Android WebView"
    } else {
        "WKWebView"
    };
    let display = display::query(&window).await;
    let capped = display.as_ref().is_some_and(|d| d.findings.iter().any(|f| f.limits));
    PlatformInfo {
        os: std::env::consts::OS,
        webview: match tauri::webview_version() {
            Ok(v) => format!("{engine} {v}"),
            Err(_) => engine.to_string(),
        },
        frame_pacing: if capped { "capped" } else { "display" },
        display,
        gpus,
    }
}

/// What paces animation on Linux, and the fixes the app can make itself.
///
/// - WebKitGTK paces page rendering near 60 fps even on faster displays
///   (the `PreferPageRenderingUpdatesNear60FPS` feature, on by default).
///   The switch API exists from WebKitGTK 2.42; its symbols are looked up at
///   run time so an older WebKitGTK still starts, just capped.
/// - WebKitGTK reads the vblank of the monitor whose connector name GDK
///   reports. See [`display::gdk_screen_get_monitor_plug_name`].
/// - Everything else (permissions, the X11 window manager) is reported by
///   `pacing::diagnose` in words the user can act on.
#[cfg(target_os = "linux")]
mod display {
    use crate::pacing::{self, Backend, Connector, Facts, Finding};
    use gtk::gdk;
    use gtk::glib::translate::ToGlibPtr;
    use gtk::prelude::*;
    use serde::Serialize;
    use std::ffi::{c_char, c_int, c_void, CStr};
    use std::path::Path;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::OnceLock;
    use std::time::Duration;

    /// The 60 fps preference was found and switched off.
    static PREFERENCE_LIFTED: AtomicBool = AtomicBool::new(false);
    /// Whether WebKitGTK was built with libdrm; read once, off the main
    /// thread, as it means reading part of a large library.
    static WEBKIT_HAS_DRM: OnceLock<Option<bool>> = OnceLock::new();

    #[derive(Serialize)]
    pub struct Report {
        /// The monitor's refresh rate as the windowing system reports it.
        refresh_hz: Option<f64>,
        backend: Backend,
        /// The windowing system's name for the monitor.
        connector: Option<String>,
        pub findings: Vec<Finding>,
    }

    fn kernel_connectors() -> &'static [Connector] {
        static LIST: OnceLock<Vec<Connector>> = OnceLock::new();
        LIST.get_or_init(|| pacing::connectors(Path::new("/sys/class/drm")))
    }

    type PlugName = unsafe extern "C" fn(*mut c_void, c_int) -> *mut c_char;

    /// GDK's own gdk_screen_get_monitor_plug_name, past the override below.
    fn real_plug_name() -> Option<PlugName> {
        static REAL: OnceLock<usize> = OnceLock::new();
        let addr = *REAL.get_or_init(|| unsafe { libc::dlsym(libc::RTLD_NEXT, c"gdk_screen_get_monitor_plug_name".as_ptr()) as usize });
        // SAFETY: the symbol is GDK's, with this signature.
        (addr != 0).then(|| unsafe { std::mem::transmute::<usize, PlugName>(addr) })
    }

    /// Overrides GDK's function of the same name for this process (build.rs
    /// exports it so libwebkit2gtk's calls land here).
    ///
    /// WebKitGTK finds the monitor's vblank by looking this name up among
    /// the kernel's DRM connectors. Under X11 the name is whatever the X
    /// driver chose ("DisplayPort-0" with xf86-video-amdgpu, "DP-0" with
    /// NVIDIA's), which often isn't the kernel's ("DP-1"); WebKitGTK then
    /// gives up and paces at 60 Hz. Given no name, it matches by the
    /// monitor's physical size instead, which X and the kernel both read
    /// from the EDID. So a name the kernel doesn't know comes back as none.
    ///
    /// # Safety
    /// Called by GDK's users with a valid screen, as GDK's own.
    #[no_mangle]
    pub unsafe extern "C" fn gdk_screen_get_monitor_plug_name(screen: *mut c_void, monitor: c_int) -> *mut c_char {
        let Some(real) = real_plug_name() else {
            return std::ptr::null_mut();
        };
        let name = real(screen, monitor);
        let connectors = kernel_connectors();
        if name.is_null() || !connectors.iter().any(|c| c.connected) {
            return name;
        }
        let known = CStr::from_ptr(name).to_str().map_or(true, |n| pacing::kernel_knows(n, connectors));
        if known {
            return name;
        }
        gtk::glib::ffi::g_free(name.cast());
        std::ptr::null_mut()
    }

    /// `_NET_WM_FRAME_DRAWN` support: GTK only paces from the window
    /// manager's frame timings when it advertises this.
    fn wm_frame_sync(screen: &gdk::Screen) -> Option<bool> {
        type Supports = unsafe extern "C" fn(*mut c_void, *mut c_void) -> c_int;
        unsafe {
            let f = libc::dlsym(libc::RTLD_DEFAULT, c"gdk_x11_screen_supports_net_wm_hint".as_ptr());
            if f.is_null() {
                return None;
            }
            let supports: Supports = std::mem::transmute(f);
            let atom = gdk::ffi::gdk_atom_intern_static_string(c"_NET_WM_FRAME_DRAWN".as_ptr());
            let screen: *mut gdk::ffi::GdkScreen = screen.to_glib_none().0;
            Some(supports(screen.cast(), atom.cast()) != 0)
        }
    }

    /// Reads the display facts. Main thread only (GDK). `animating`: the
    /// page has been running long enough for WebKitGTK to have started
    /// its vblank reader, so its absence means something.
    pub fn read(window: Option<&gtk::ApplicationWindow>, animating: bool) -> Option<Report> {
        let display = gdk::Display::default()?;
        let backend = match display.type_().name() {
            "GdkX11Display" => Backend::X11,
            "GdkWaylandDisplay" => Backend::Wayland,
            _ => Backend::Other,
        };
        let monitor = window
            .and_then(|w| w.window())
            .and_then(|gw| display.monitor_at_window(&gw))
            .or_else(|| display.primary_monitor())
            .or_else(|| display.monitor(0))?;
        let refresh_hz = (monitor.refresh_rate() > 0).then(|| f64::from(monitor.refresh_rate()) / 1000.0);
        let screen = display.default_screen();
        // GTK3 names monitors through the screen, by index.
        let index = (0..display.n_monitors()).find(|&i| display.monitor(i).as_ref() == Some(&monitor));
        let plug = index.and_then(|i| unsafe {
            let screen: *mut gdk::ffi::GdkScreen = screen.to_glib_none().0;
            let raw = real_plug_name()?(screen.cast(), i);
            if raw.is_null() {
                return None;
            }
            let name = CStr::from_ptr(raw).to_string_lossy().into_owned();
            gtk::glib::ffi::g_free(raw.cast());
            Some(name)
        });
        let connectors = kernel_connectors();
        let closed = pacing::closed_nodes(Path::new("/dev/dri"), connectors);
        // Checked before the probe, which opens nodes of its own.
        let webkit_reads_vblank = animating.then(pacing::vblank::node_held);
        // WebKitGTK sees the name through the override above.
        let webkit_name = plug.as_deref().filter(|p| pacing::kernel_knows(p, connectors));
        let size_mm = (monitor.width_mm().max(0) as u32, monitor.height_mm().max(0) as u32);
        let vblank = pacing::vblank::probe(Path::new("/dev/dri"), webkit_name, size_mm);
        let findings = pacing::diagnose(&Facts {
            preference_lifted: PREFERENCE_LIFTED.load(Ordering::Relaxed),
            timer_forced: std::env::var("WEBKIT_FORCE_VBLANK_TIMER").is_ok_and(|v| v != "0"),
            backend,
            plug: plug.as_deref(),
            connectors,
            closed_nodes: &closed,
            wm_frame_sync: if backend == Backend::X11 { wm_frame_sync(&screen) } else { None },
            vblank: Some(vblank),
            webkit_reads_vblank,
            webkit_has_drm: WEBKIT_HAS_DRM.get().copied().flatten(),
        });
        Some(Report { refresh_hz, backend, connector: plug, findings })
    }

    /// [`read`] from any thread, by way of the main thread.
    pub async fn query(window: &tauri::WebviewWindow) -> Option<Report> {
        let (tx, rx) = std::sync::mpsc::channel();
        let w = window.clone();
        window
            .run_on_main_thread(move || {
                let _ = tx.send(read(w.gtk_window().ok().as_ref(), true));
            })
            .ok()?;
        tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(Duration::from_secs(2)).ok().flatten()).await.ok().flatten()
    }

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
    /// 60 fps preference was found and switched off.
    fn lift_preference(settings: *mut c_void) -> bool {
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

    /// Lifts what the app can at startup, and logs what it can't.
    pub fn unlock_frame_rate(window: &tauri::WebviewWindow) {
        let w = window.clone();
        let _ = window.with_webview(move |wv| {
            use webkit2gtk::WebViewExt;
            let Some(settings) = WebViewExt::settings(&wv.inner()) else { return };
            let ptr: *mut webkit2gtk::ffi::WebKitSettings = settings.to_glib_none().0;
            PREFERENCE_LIFTED.store(lift_preference(ptr.cast()), Ordering::Relaxed);
            let Some(report) = read(w.gtk_window().ok().as_ref(), false) else { return };
            let hz = report.refresh_hz.map_or("unknown".into(), |hz| format!("{hz:.0} Hz"));
            crate::log!("[ui] display: {hz}, {:?}, output {}", report.backend, report.connector.as_deref().unwrap_or("unnamed"));
            // Whether WebKitGTK reads the vblank only shows once the page
            // animates, so the findings are logged a few seconds in.
            std::thread::spawn(move || {
                WEBKIT_HAS_DRM.get_or_init(pacing::vblank::webkit_has_drm);
                std::thread::sleep(Duration::from_secs(5));
                let win = w.clone();
                let _ = w.run_on_main_thread(move || {
                    let Some(report) = read(win.gtk_window().ok().as_ref(), true) else { return };
                    if report.findings.is_empty() {
                        crate::log!("[ui] frame pacing: nothing the player can see holds the page below the display");
                    }
                    for f in &report.findings {
                        crate::log!("[ui] frame pacing: {}", f.text);
                    }
                });
            });
        });
    }
}

/// Other platforms: the webview follows the display on its own.
#[cfg(not(target_os = "linux"))]
mod display {
    #[derive(serde::Serialize)]
    pub struct Report {
        pub findings: Vec<crate::pacing::Finding>,
    }

    pub async fn query(_window: &tauri::WebviewWindow) -> Option<Report> {
        None
    }
}

// Heavy or blocking commands are `async` so Tauri runs them off the main
// thread — a sync command blocks the window's event loop (and every
// animation frame) for as long as it takes.

#[tauri::command]
async fn scan_folder(path: String) -> Result<Vec<Track>, String> {
    tauri::async_runtime::spawn_blocking(move || scan::scan_folder(&path))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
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
    // On a phone the system's music index is the library (`music_library`).
    #[cfg(target_os = "android")]
    {
        let _ = app;
        return None;
    }
    #[cfg(not(target_os = "android"))]
    use tauri_plugin_dialog::DialogExt;
    #[cfg(not(target_os = "android"))]
    // Calls the dialog plugin's Rust API directly rather than going through
    // its JS bindings — sidesteps needing the @tauri-apps/plugin-dialog npm
    // package (and its own ACL permissions) in a project with no bundler.
    app.dialog()
        .file()
        .blocking_pick_folder()
        .map(|p| p.to_string())
}

/// The cover in a file: about `size` pixels, or as stored for none or 0.
#[tauri::command]
async fn get_album_art(path: String, size: Option<u32>) -> Result<Option<String>, String> {
    // Reading a file and shrinking a picture block, and the threads that run
    // commands are the ones that hand the visuals their frames.
    tauri::async_runtime::spawn_blocking(move || covers::cover(&path, size))
        .await
        .map_err(|e| e.to_string())?
        .map(|art| art.map(|a| a.data_uri()))
        .map_err(|e| e.to_string())
}

/// The phone's own music index, asking for access first when `ask` is set.
/// None when the user hasn't given access.
#[tauri::command]
async fn music_library(ask: bool) -> Result<Option<Vec<Track>>, String> {
    #[cfg(target_os = "android")]
    return tauri::async_runtime::spawn_blocking(move || crate::android::music_library(ask))
        .await
        .map_err(|e| e.to_string())?;
    #[cfg(not(target_os = "android"))]
    {
        let _ = ask;
        Err("only on a phone".into())
    }
}

/// The track in the engine, for a window that slept through a change.
#[tauri::command]
fn now_playing(state: State<AppState>) -> Option<String> {
    state.audio.now_playing()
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

/// The play order. The engine readies the next track itself: gaplessly
/// (sample-accurate, no fade) when its format matches, through a reopened
/// device with a small gap when it doesn't. See audio.rs's queue_next.
#[tauri::command]
fn set_queue(state: State<AppState>, paths: Vec<String>) -> Result<(), String> {
    state
        .audio
        .send(AudioCommand::SetQueue(paths))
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

/// Turns the track by hand, at `rate` times its own speed and backward when
/// negative. Repeated while it is held; without a rate, lets it go.
#[tauri::command]
fn jog(state: State<AppState>, rate: Option<f32>) -> Result<(), String> {
    state.audio.send(AudioCommand::Jog(rate)).map_err(|e| e.to_string())
}

/// One call per animation frame: spectrum, bands, onsets, levels, position.
/// Runs on the async pool, not the main thread the webview draws from:
/// the snapshot lock is shared with the analysis thread. `wave` asks for the
/// waveform too, which only the oscilloscope theme draws.
#[tauri::command(async)]
fn get_frame(state: State<AppState>, wave: Option<bool>) -> FrameSnapshot {
    state.audio.frame(wave.unwrap_or(false))
}

/// Full engine report for the settings screen (polled a few times a second).
#[tauri::command]
async fn get_diagnostics(state: State<'_, AppState>) -> Result<Diagnostics, String> {
    let mut d = state.audio.diagnostics().map_err(|e| e.to_string())?;
    // Read here rather than in the engine, whose control thread has a tick
    // to keep.
    d.hardware = crate::hwparams::playing();
    Ok(d)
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
    tauri::async_runtime::spawn_blocking(crate::fidelity::list_output_devices)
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    crate::log::init();
    let builder = tauri::Builder::default().plugin(tauri_plugin_opener::init()).plugin(tauri_plugin_clipboard_manager::init());
    #[cfg(not(target_os = "android"))]
    let builder = builder.plugin(tauri_plugin_dialog::init());
    builder
        .setup(|app| {
            // PlayerHandle needs an AppHandle so it can emit "track-changed"
            // from the audio thread when a gapless handoff auto-advances to
            // the next track — built here rather than in .manage() below
            // since the AppHandle only exists once the app is set up.
            let handle = app.handle().clone();
            let error_handle = handle.clone();
            #[cfg(target_os = "android")]
            let on_playback = crate::android::media_controls(handle.clone());
            // Desktop media controls aren't wired yet.
            #[cfg(not(target_os = "android"))]
            let on_playback = |_| {};
            app.manage(Import::new(handle.clone()));
            app.manage(AppState {
                audio: PlayerHandle::spawn(
                    move |path| {
                        let _ = handle.emit("track-changed", path);
                    },
                    move |message| {
                        let _ = error_handle.emit("audio-error", message);
                    },
                    on_playback,
                ),
            });
            #[cfg(target_os = "linux")]
            for window in app.webview_windows().values() {
                display::unlock_frame_rate(window);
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
            set_queue,
            now_playing,
            music_library,
            toggle_pause,
            seek,
            jog,
            get_frame,
            get_diagnostics,
            set_volume,
            list_audio_devices,
            set_output_device,
            set_exclusive,
            platform_info,
            desktop::open_link,
            desktop::copy_text,
            desktop::paste_text,
            search::search_sources,
            search::search_music,
            import::import_tools,
            import::import_inspect,
            import::import_stop_inspecting,
            import::import_start,
            import::import_jobs,
            import::import_cancel,
            import::import_retry,
            import::import_forget,
        ])
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|app, event| {
            // Nothing Import started outlives the player.
            if let tauri::RunEvent::Exit = event {
                app.state::<Import>().stop();
            }
        });
}
