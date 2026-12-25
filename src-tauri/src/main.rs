// Windows release builds open no console window beside the app; the log
// goes to a file instead (see `ethereal_player::log`).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

// Compiled into the executable rather than the library: on Linux it
// overrides a GDK function, which only works from the executable's own
// symbols (see build.rs). Phones have no executable of ours, so there the
// library includes the same module instead (see lib.rs).
mod app;

fn main() {
    app::run();
}
