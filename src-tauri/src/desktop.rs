//! What any part of the interface may ask of the system around it: open a
//! web page in the user's browser, and use the clipboard.

use tauri::AppHandle;
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_opener::OpenerExt;

/// Opens a page in the browser. Web addresses only: the system would start
/// other programs for other kinds.
#[tauri::command(async)]
pub fn open_link(app: AppHandle, url: String) -> Result<(), String> {
    app.opener().open_url(web_only(&url)?, None::<&str>).map_err(|e| e.to_string())
}

fn web_only(url: &str) -> Result<String, String> {
    match tauri::Url::parse(url) {
        Ok(u) if matches!(u.scheme(), "http" | "https") && u.host_str().is_some() => Ok(u.into()),
        _ => Err("not a web address".into()),
    }
}

// Through the system rather than the page: WebKitGTK refuses a page the
// clipboard's contents.
#[tauri::command(async)]
pub fn copy_text(app: AppHandle, text: String) -> Result<(), String> {
    app.clipboard().write_text(text).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn paste_text(app: AppHandle) -> Result<String, String> {
    app.clipboard().read_text().map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    #[test]
    fn opens_web_pages_and_nothing_else() {
        assert!(super::web_only("https://example.org/a?b=c&d").is_ok());
        for bad in ["file:///etc/passwd", "javascript:alert(1)", "C:\\Windows\\calc.exe", "mailto:a@b", "-x", ""] {
            assert!(super::web_only(bad).is_err(), "{bad}");
        }
    }
}
