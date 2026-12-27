//! The phone's side of the app: what the system gives to Kotlin only.
//!
//! `Engine.kt` hands itself over when the app starts and is called from any
//! thread from then on, without going through the activity or the webview,
//! which may both be gone while music plays. In the other direction, media
//! buttons, the notification and audio focus arrive as commands.

use crate::app::AppState;
use crate::audio::{AudioCommand, Playback};
use crate::scan::{self, Track};
use jni::objects::{GlobalRef, JByteArray, JObject, JString, JValue};
use jni::sys::{jboolean, jdouble, jint};
use jni::{JNIEnv, JavaVM};
use std::path::PathBuf;
use std::sync::mpsc::{self, Sender};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Manager};

struct Bridge {
    vm: JavaVM,
    engine: GlobalRef,
    cache: PathBuf,
}

static BRIDGE: OnceLock<Bridge> = OnceLock::new();
static APP: OnceLock<AppHandle> = OnceLock::new();
/// Whoever is waiting for the permission dialog.
static ASKING: Mutex<Option<Sender<bool>>> = Mutex::new(None);

/// Runs `f` with this thread attached to the Java VM. A Java exception
/// becomes an error here rather than ending the app at the next call.
fn with_engine<T>(f: impl FnOnce(&mut JNIEnv, &JObject) -> jni::errors::Result<T>) -> Result<T, String> {
    let bridge = BRIDGE.get().ok_or("the app hasn't started yet")?;
    let mut env = bridge.vm.attach_current_thread().map_err(|e| e.to_string())?;
    // Threads that stay attached never free their local references on
    // their own; the frame does it for them.
    let result = env.with_local_frame(16, |env| f(env, bridge.engine.as_obj()));
    if env.exception_check().unwrap_or(false) {
        let _ = env.exception_describe();
        let _ = env.exception_clear();
    }
    result.map_err(|e| e.to_string())
}

pub fn cache_dir() -> Option<PathBuf> {
    BRIDGE.get().map(|b| b.cache.clone())
}

/// The system's music index. Blocks while the permission dialog is up.
pub fn music_library(ask: bool) -> Result<Option<Vec<Track>>, String> {
    let allowed = with_engine(|env, engine| env.call_method(engine, "hasAccess", "()Z", &[])?.z())?;
    if !allowed && !(ask && ask_access()?) {
        return Ok(None);
    }
    let json: String = with_engine(|env, engine| {
        let list = JString::from(env.call_method(engine, "musicLibrary", "()Ljava/lang/String;", &[])?.l()?);
        let list = env.get_string(&list)?.into();
        Ok(list)
    })?;
    serde_json::from_str(&json).map(Some).map_err(|e| e.to_string())
}

fn ask_access() -> Result<bool, String> {
    let (tx, rx) = mpsc::channel();
    *ASKING.lock().unwrap() = Some(tx);
    with_engine(|env, engine| env.call_method(engine, "requestAccess", "()V", &[])?.v())?;
    // Long enough to read the dialog; an activity that dies with it open
    // never answers.
    Ok(rx.recv_timeout(Duration::from_secs(300)).unwrap_or(false))
}

/// A cover at most `size` pixels on its short side, as a JPEG.
pub fn shrink(image: &[u8], size: u32) -> Option<Vec<u8>> {
    with_engine(|env, engine| {
        let bytes = env.byte_array_from_slice(image)?;
        let out = env.call_method(engine, "shrink", "([BI)[B", &[(&bytes).into(), JValue::Int(size as i32)])?.l()?;
        if out.is_null() {
            return Ok(None);
        }
        env.convert_byte_array(JByteArray::from(out)).map(Some)
    })
    .ok()
    .flatten()
}

/// Keeps the notification, lock screen and headset in step with the engine.
/// Reading tags and calling Java happen on a thread of their own, never on
/// the engine's.
pub fn media_controls(app: AppHandle) -> impl Fn(Playback) + Send + 'static {
    let _ = APP.set(app);
    let (tx, rx) = mpsc::channel::<Playback>();
    std::thread::spawn(move || {
        let mut described = String::new();
        while let Ok(p) = rx.recv() {
            if p.path != described {
                let track = scan::read_track(std::path::Path::new(&p.path)).ok();
                let art = scan::album_art(&p.path).ok().flatten();
                if let Err(e) = describe(&p, track.as_ref(), art.as_ref().map(|a| a.data.as_slice())) {
                    crate::log!("[media] {e}");
                }
                described = p.path.clone();
            }
            let sent = with_engine(|env, engine| {
                env.call_method(engine, "playback", "(ZD)V", &[JValue::Bool(p.playing as jboolean), JValue::Double(p.position_secs)])?
                    .v()
            });
            if let Err(e) = sent {
                crate::log!("[media] {e}");
            }
        }
    });
    move |p| {
        let _ = tx.send(p);
    }
}

fn describe(p: &Playback, track: Option<&Track>, art: Option<&[u8]>) -> Result<(), String> {
    let file_name = || std::path::Path::new(&p.path).file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let title = track.map_or_else(file_name, |t| t.title.clone());
    with_engine(|env, engine| {
        let title = env.new_string(title)?;
        let artist = env.new_string(track.map_or("", |t| t.artist.as_str()))?;
        let album = env.new_string(track.map_or("", |t| t.album.as_str()))?;
        let art: JObject = match art {
            Some(a) => env.byte_array_from_slice(a)?.into(),
            None => JObject::null(),
        };
        let duration = if p.duration_secs > 0.0 { p.duration_secs } else { track.map_or(0.0, |t| t.duration_secs) };
        env.call_method(
            engine,
            "track",
            "(Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;D[B)V",
            &[(&title).into(), (&artist).into(), (&album).into(), JValue::Double(duration), (&art).into()],
        )?
        .v()
    })
}

// ------------------------------------------------------- called by Engine.kt

#[no_mangle]
extern "system" fn Java_com_ethereal_player_Engine_attach(mut env: JNIEnv, engine: JObject, cache: JString) {
    let made = (|| -> jni::errors::Result<Bridge> {
        let cache: String = env.get_string(&cache)?.into();
        Ok(Bridge { vm: env.get_java_vm()?, engine: env.new_global_ref(&engine)?, cache: cache.into() })
    })();
    match made {
        Ok(b) => drop(BRIDGE.set(b)),
        Err(e) => crate::log!("[android] attach failed: {e}"),
    }
}

#[no_mangle]
extern "system" fn Java_com_ethereal_player_Engine_accessResult(_env: JNIEnv, _engine: JObject, granted: jboolean) {
    if let Some(tx) = ASKING.lock().unwrap().take() {
        let _ = tx.send(granted != 0);
    }
}

/// Codes match `Engine.kt`'s.
#[no_mangle]
extern "system" fn Java_com_ethereal_player_Engine_command(_env: JNIEnv, _engine: JObject, code: jint, value: jdouble) {
    let command = match code {
        0 => AudioCommand::Play,
        1 => AudioCommand::Pause,
        2 => AudioCommand::Step(1),
        3 => AudioCommand::Step(-1),
        4 => AudioCommand::Seek(value),
        _ => return,
    };
    if let Some(state) = APP.get().and_then(|app| app.try_state::<AppState>()) {
        let _ = state.audio.send(command);
    }
}
