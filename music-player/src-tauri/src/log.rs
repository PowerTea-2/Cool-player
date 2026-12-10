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
    let _ = writeln!(std::io::stderr(), "{args}");
    if let Some(Some(file)) = FILE.get() {
        if let Ok(mut f) = file.lock() {
            let _ = writeln!(f, "{args}");
        }
    }
}

/// `eprintln!` that never panics, and also writes to the log file.
#[macro_export]
macro_rules! log {
    ($($arg:tt)*) => {
        $crate::log::write(format_args!($($arg)*))
    };
}
