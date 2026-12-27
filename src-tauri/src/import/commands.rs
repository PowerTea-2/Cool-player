//! What the interface may ask of Import.

use crate::programs::tools::{self, Tools};
use super::ytdlp::{self, Inspection};
use super::{Job, Problem, Queue, Request};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, State};

pub struct Import {
    pub queue: Queue,
    /// The inspection under way; a new one ends it.
    looking: Mutex<Arc<AtomicBool>>,
}

impl Import {
    pub fn new(app: AppHandle) -> Self {
        let notify = move |job: &Job| {
            let _ = app.emit("import-job", job);
        };
        Self { queue: Queue::standard(Arc::new(notify)), looking: Mutex::default() }
    }

    fn look(&self) -> Arc<AtomicBool> {
        let fresh = Arc::new(AtomicBool::new(false));
        let last = std::mem::replace(&mut *self.looking.lock().unwrap_or_else(|e| e.into_inner()), fresh.clone());
        last.store(true, Ordering::Relaxed);
        fresh
    }

    /// Ends every program Import started.
    pub fn stop(&self) {
        self.look();
        self.queue.stop();
    }
}

/// Android gives apps no way to run programs like these.
const HERE: bool = !cfg!(target_os = "android");

#[tauri::command]
pub async fn import_tools() -> Tools {
    if !HERE {
        return Tools::default();
    }
    tauri::async_runtime::spawn_blocking(tools::find).await.unwrap_or_default()
}

/// What a link offers. Downloads nothing.
#[tauri::command]
pub async fn import_inspect(state: State<'_, Import>, url: String) -> Result<Inspection, Problem> {
    let cancel = state.look();
    tauri::async_runtime::spawn_blocking(move || {
        let url = ytdlp::web_address(&url)?;
        let tool = if HERE { tools::find().ytdlp } else { None };
        let tool = tool.ok_or_else(|| Problem::retry("yt-dlp isn't installed."))?;
        ytdlp::inspect(&tool.path, &url, &cancel)
    })
    .await
    .unwrap_or_else(|e| Err(Problem::retry(&e.to_string())))
}

#[tauri::command]
pub fn import_stop_inspecting(state: State<Import>) {
    state.look();
}

#[tauri::command(async)]
pub fn import_start(state: State<Import>, request: Request) -> Result<Job, Problem> {
    if !HERE {
        return Err(Problem::fixed("Importing isn't possible on Android."));
    }
    state.queue.add(request)
}

#[tauri::command]
pub fn import_jobs(state: State<Import>) -> Vec<Job> {
    state.queue.jobs()
}

#[tauri::command]
pub fn import_cancel(state: State<Import>, id: u64) {
    state.queue.cancel(id);
}

#[tauri::command]
pub fn import_retry(state: State<Import>, id: u64, anyway: bool) {
    state.queue.retry(id, anyway);
}

#[tauri::command]
pub fn import_forget(state: State<Import>, id: u64) {
    state.queue.forget(id);
}
