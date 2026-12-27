//! The app's log: each line goes to stderr and to a file.
//!
//! An app started from a desktop menu has no terminal, so the file is the
//! only place its `[audio]` and `[ui]` lines can be read afterwards. And a
//! launcher may hand it a stderr that stops working (a pipe it closes):
//! `eprintln!` panics then, and a panic on the audio thread would stop all
//! sound. Lines written here never panic.

use std::fs::File;
use std::io::Write;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

static FILE: OnceLock<Option<Mutex<File>>> = OnceLock::new();

/// Where the log goes: `$XDG_STATE_HOME/ethereal-player/ethereal-player.log`
/// on Linux (`~/.local/state/...`), the local app-data folder elsewhere.
/// None on Android, whose log is the system's.
pub fn path() -> Option<PathBuf> {
    Some(dirs::state_dir().or_else(dirs::data_local_dir)?.join("ethereal-player").join("ethereal-player.log"))
}

/// Starts a fresh log file for this run, and sends panics to it too.
/// Lines logged before this only reach stderr.
pub fn init() {
    FILE.get_or_init(|| {
        let path = path()?;
        std::fs::create_dir_all(path.parent()?).ok()?;
        File::create(&path).ok().map(Mutex::new)
    });
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        write(format_args!("[panic] {info}"));
        previous(info);
    }));
}

/// Writes one line. Errors are dropped: a log must never stop the app.
pub fn write(args: std::fmt::Arguments) {
    #[cfg(target_os = "android")]
    logcat(args);
    #[cfg(not(target_os = "android"))]
    let _ = writeln!(std::io::stderr(), "{args}");
    if let Some(Some(file)) = FILE.get() {
        if let Ok(mut f) = file.lock() {
            let _ = writeln!(f, "{args}");
        }
    }
}

/// A phone has no stderr to read; its log is `adb logcat -s EtherealPlayer`.
#[cfg(target_os = "android")]
fn logcat(args: std::fmt::Arguments) {
    use std::ffi::{c_char, c_int, CString};
    #[link(name = "log")]
    extern "C" {
        fn __android_log_write(prio: c_int, tag: *const c_char, text: *const c_char) -> c_int;
    }
    const INFO: c_int = 4;
    if let Ok(text) = CString::new(args.to_string()) {
        // SAFETY: both strings are NUL-terminated and outlive the call.
        unsafe { __android_log_write(INFO, c"EtherealPlayer".as_ptr(), text.as_ptr()) };
    }
}

/// `eprintln!` that never panics, and also writes to the log file.
#[macro_export]
macro_rules! log {
    ($($arg:tt)*) => {
        $crate::log::write(format_args!($($arg)*))
    };
}
