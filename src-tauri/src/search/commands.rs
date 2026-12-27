//! What the interface may ask of Search.

use super::{Failure, Hit, Scope, Source};

#[tauri::command]
pub fn search_sources() -> Vec<Source> {
    super::list()
}

#[tauri::command]
pub async fn search_music(source: String, scope: Scope, query: String) -> Result<Vec<Hit>, Failure> {
    tauri::async_runtime::spawn_blocking(move || super::search(&source, scope, &query))
        .await
        .unwrap_or_else(|e| Err(Failure { message: e.to_string(), retry: true }))
}
