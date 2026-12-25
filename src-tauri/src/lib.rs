pub mod audio;
pub mod beat;
pub mod decode;
pub mod fidelity;
pub mod import;
#[cfg(target_os = "ios")]
pub mod ios;
pub mod log;
pub mod lyrics;
pub mod pacing;
pub mod queue;
pub mod scan;
pub mod resample;
#[cfg(target_os = "linux")]
pub mod reserve;
pub mod sysinfo;

// On a phone the app is this library, started by the Xcode project's own
// main. The module names the crate as the executable does.
#[cfg(mobile)]
extern crate self as ethereal_player;
#[cfg(mobile)]
mod app;

#[cfg(mobile)]
#[tauri::mobile_entry_point]
fn start() {
    app::run();
}
