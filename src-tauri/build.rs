fn main() {
    // Linux: export main.rs's override of gdk_screen_get_monitor_plug_name
    // from the executable, so libwebkit2gtk's calls land on it (an
    // executable's dynamic symbols come first in symbol lookup).
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("linux") {
        println!("cargo:rustc-link-arg-bins=-Wl,--export-dynamic-symbol=gdk_screen_get_monitor_plug_name");
    }
    tauri_build::build()
}
