// Windows release builds open no console window beside the app; the log
// goes to a file instead (see `ethereal_player_lib::log`).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    ethereal_player_lib::run();
}
