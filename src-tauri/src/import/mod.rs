//! Discover → Import: brings the audio at a link the user already has into
//! the library, through yt-dlp and, where a format calls for it, FFmpeg.
//! Both are the user's own copies, run as separate programs (`../programs`).
//!
//! It doesn't look for music, and knows nothing of Search (`../search`).
//! Pasting or inspecting a link downloads nothing: that takes `add`.

pub mod commands;
pub mod finish;
pub mod ytdlp;

use crate::cache;
use crate::programs::{process, tools};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tools::Tools;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Target {
    /// The samples as the site has them, not encoded again.
    Original,
    Mp3,
    Flac,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Quality {
    /// LAME's best variable bitrate.
    #[default]
    Best,
    Kbps320,
    Kbps192,
}

/// Something that went wrong, for the screen.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Problem {
    pub message: String,
    /// What the program itself said.
    pub detail: Option<String>,
    /// Whether trying the same again could help.
    pub retry: bool,
    #[serde(skip)]
    pub cancelled: bool,
}
impl Problem {
    pub fn retry(message: &str) -> Self {
        Self { message: message.into(), detail: None, retry: true, cancelled: false }
    }
    pub fn fixed(message: &str) -> Self {
        Self { retry: false, ..Self::retry(message) }
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Names {
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub year: Option<String>,
}
impl Names {
    fn tidy(&mut self) {
        for f in [&mut self.title, &mut self.artist, &mut self.album, &mut self.year] {
            *f = f.take().map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
        }
    }
}

/// Everything the user settled on for one track.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Request {
    pub url: String,
    pub format_id: String,
    pub codec: Option<String>,
    pub target: Target,
    #[serde(default)]
    pub quality: Quality,
    /// What the page says, and what the user typed over it.
    pub page: Names,
    pub typed: Names,
    pub duration_secs: Option<f64>,
    /// The library folder.
    pub folder: PathBuf,
    /// Import it although the library seems to have it.
    #[serde(default)]
    pub anyway: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Stage {
    Waiting,
    Downloading,
    Converting,
    Adding,
    Done,
    /// The library has it already; nothing was added.
    Duplicate,
    Failed,
    Cancelled,
}
impl Stage {
    pub fn over(self) -> bool {
        matches!(self, Stage::Done | Stage::Duplicate | Stage::Failed | Stage::Cancelled)
    }
}

/// The finished file, as read from the file itself.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Made {
    pub path: String,
    pub container: String,
    pub codec: String,
    pub sample_rate: u32,
    pub channels: u16,
    pub bits_per_sample: Option<u32>,
    pub bitrate_kbps: f64,
    pub bitrate_estimated: bool,
    pub size: u64,
    pub lossless: bool,
    /// Encoded again on this device, rather than kept as it came.
    pub converted: bool,
}

#[derive(Clone, Debug, Serialize)]
pub struct Job {
    pub id: u64,
    pub title: String,
    pub artist: Option<String>,
    pub target: Target,
    pub stage: Stage,
    /// 0 to 1 within the stage; None while it can't be told.
    pub progress: Option<f64>,
    pub done_bytes: u64,
    pub total_bytes: Option<u64>,
    pub speed: Option<f64>,
    pub problem: Option<Problem>,
    /// The track it would repeat.
    pub twin: Option<String>,
    pub made: Option<Made>,
}

struct Entry {
    job: Job,
    request: Request,
    cancel: Arc<AtomicBool>,
}

type Notify = Arc<dyn Fn(&Job) + Send + Sync>;
type Find = Arc<dyn Fn() -> Tools + Send + Sync>;

#[derive(Default)]
struct Line {
    entries: Vec<Entry>,
    last_id: u64,
    working: bool,
}

/// The line of imports, done one at a time in order.
#[derive(Clone)]
pub struct Queue {
    line: Arc<Mutex<Line>>,
    notify: Notify,
    find: Find,
    staging: PathBuf,
}

impl Queue {
    pub fn new(staging: PathBuf, find: Find, notify: Notify) -> Self {
        // What a crash left behind; a day old, so not another window's work.
        for e in std::fs::read_dir(&staging).into_iter().flatten().flatten() {
            let old = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|a| a > Duration::from_secs(86_400));
            if old {
                let _ = std::fs::remove_dir_all(e.path());
            }
        }
        Self { line: Arc::default(), notify, find, staging }
    }

    /// The queue the app uses.
    pub fn standard(notify: Notify) -> Self {
        let staging = cache::dir("import").unwrap_or_else(|| std::env::temp_dir().join("ethereal-import"));
        Self::new(staging, Arc::new(tools::find), notify)
    }

    fn line(&self) -> std::sync::MutexGuard<'_, Line> {
        self.line.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn jobs(&self) -> Vec<Job> {
        self.line().entries.iter().map(|e| e.job.clone()).collect()
    }

    /// Puts an import in line. This is the only way one begins.
    pub fn add(&self, mut request: Request) -> Result<Job, Problem> {
        request.url = ytdlp::web_address(&request.url)?;
        request.page.tidy();
        request.typed.tidy();
        if !request.folder.is_absolute() || !request.folder.is_dir() {
            return Err(Problem::fixed("Choose a library folder first: imports are saved there."));
        }
        let mut line = self.line();
        let going = |e: &Entry| !e.job.stage.over() && e.request.url == request.url && e.request.format_id == request.format_id && e.request.target == request.target;
        if line.entries.iter().any(going) {
            return Err(Problem::fixed("This is already being imported."));
        }
        line.last_id += 1;
        let job = Job {
            id: line.last_id,
            title: request.typed.title.clone().or(request.page.title.clone()).unwrap_or_else(|| "Untitled".into()),
            artist: request.typed.artist.clone().or(request.page.artist.clone()),
            target: request.target,
            stage: Stage::Waiting,
            progress: None,
            done_bytes: 0,
            total_bytes: None,
            speed: None,
            problem: None,
            twin: None,
            made: None,
        };
        line.entries.push(Entry { job: job.clone(), request, cancel: Arc::default() });
        self.start(&mut line);
        Ok(job)
    }

    pub fn cancel(&self, id: u64) {
        let mut line = self.line();
        let Some(e) = line.entries.iter_mut().find(|e| e.job.id == id && !e.job.stage.over()) else { return };
        e.cancel.store(true, Ordering::Relaxed);
        if e.job.stage == Stage::Waiting {
            e.job.stage = Stage::Cancelled;
            let job = e.job.clone();
            drop(line);
            (self.notify)(&job);
        }
    }

    /// Puts one that ended without a file back in line.
    pub fn retry(&self, id: u64, anyway: bool) {
        let mut line = self.line();
        let Some(i) = line.entries.iter().position(|e| e.job.id == id && matches!(e.job.stage, Stage::Failed | Stage::Cancelled | Stage::Duplicate)) else { return };
        let mut e = line.entries.remove(i);
        e.request.anyway |= anyway;
        e.cancel = Arc::default();
        e.job = Job { stage: Stage::Waiting, progress: None, done_bytes: 0, total_bytes: None, speed: None, problem: None, twin: None, ..e.job };
        let job = e.job.clone();
        line.entries.push(e);
        self.start(&mut line);
        drop(line);
        (self.notify)(&job);
    }

    /// Takes one that has ended off the list. The file, if any, stays.
    pub fn forget(&self, id: u64) {
        self.line().entries.retain(|e| e.job.id != id || !e.job.stage.over());
    }

    /// Ends everything, for when the player closes.
    pub fn stop(&self) {
        let mut line = self.line();
        for e in &mut line.entries {
            e.cancel.store(true, Ordering::Relaxed);
            if e.job.stage == Stage::Waiting {
                e.job.stage = Stage::Cancelled;
            }
        }
        let busy = line.working;
        drop(line);
        // Its programs are ended by the thread that runs them; a moment.
        let until = Instant::now() + Duration::from_secs(2);
        while busy && self.line().working && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    fn start(&self, line: &mut Line) {
        if !std::mem::replace(&mut line.working, true) {
            let queue = self.clone();
            std::thread::spawn(move || queue.work());
        }
    }

    fn work(&self) {
        loop {
            let (id, request, cancel) = {
                let mut line = self.line();
                let Some(e) = line.entries.iter_mut().find(|e| e.job.stage == Stage::Waiting) else {
                    line.working = false;
                    return;
                };
                e.job.stage = Stage::Downloading;
                (e.job.id, e.request.clone(), e.cancel.clone())
            };
            self.change(id, |_| {});
            let folder = self.staging.join(format!("{}-{id}", std::process::id()));
            // A panic in here must not stop the line for good.
            let end = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| self.import(id, &request, &folder, &cancel)))
                .unwrap_or_else(|_| Err(Problem::retry("Something went wrong in the player.")));
            let _ = std::fs::remove_dir_all(&folder);
            self.change(id, |j| {
                j.progress = None;
                j.speed = None;
                match end {
                    Ok(End::Made(made, names)) => {
                        j.stage = Stage::Done;
                        j.title = names.0;
                        j.artist = Some(names.1).filter(|a| !a.is_empty());
                        j.made = Some(made);
                    }
                    Ok(End::Twin(path)) => {
                        j.stage = Stage::Duplicate;
                        j.twin = Some(path);
                    }
                    Err(p) if p.cancelled => j.stage = Stage::Cancelled,
                    Err(p) => {
                        crate::log!("[import] {}{}", p.message, p.detail.as_ref().map(|d| format!(" ({d})")).unwrap_or_default());
                        j.stage = Stage::Failed;
                        j.problem = Some(p);
                    }
                }
            });
        }
    }

    fn change(&self, id: u64, f: impl FnOnce(&mut Job)) {
        let job = {
            let mut line = self.line();
            let Some(e) = line.entries.iter_mut().find(|e| e.job.id == id) else { return };
            f(&mut e.job);
            e.job.clone()
        };
        (self.notify)(&job);
    }

    fn import(&self, id: u64, r: &Request, folder: &Path, cancel: &AtomicBool) -> Result<End, Problem> {
        let names = |t: &Option<String>, p: &Option<String>| t.clone().or(p.clone()).unwrap_or_default();
        let (title, artist) = (names(&r.typed.title, &r.page.title), names(&r.typed.artist, &r.page.artist));
        // Asked before the download, to spare it, and again once the file
        // has told its real names.
        let twin = |title: &str, artist: &str, secs: Option<f64>| if r.anyway { None } else { finish::twin(&r.folder, title, artist, secs) };
        if let Some(t) = twin(&title, &artist, r.duration_secs) {
            return Ok(End::Twin(t.path));
        }
        let tools = (self.find)();
        let ffmpeg = tools.ffmpeg.as_ref().map(|f| f.path.as_path());
        let ytdlp = tools.ytdlp.as_ref().ok_or_else(|| Problem::retry("yt-dlp isn't installed."))?;
        if r.target == Target::Mp3 && tools.ffmpeg.as_ref().is_some_and(|f| !f.mp3) {
            return Err(Problem::fixed("This copy of FFmpeg can't make MP3 files. Choose another format, or install a full build."));
        }
        if r.target != Target::Original && ffmpeg.is_none() {
            return Err(Problem::retry("This needs FFmpeg, which isn't installed."));
        }

        std::fs::create_dir_all(folder).map_err(finish::disk)?;
        ytdlp::download(&ytdlp.path, ffmpeg, &r.url, &r.format_id, folder, cancel, &mut |p| {
            self.change(id, |j| {
                j.done_bytes = p.done;
                j.total_bytes = p.total;
                j.speed = p.speed;
                j.progress = p.total.map(|t| (p.done as f64 / t as f64).clamp(0.0, 1.0));
            })
        })?;
        let (source, cover) = finish::downloaded(folder)?;

        self.change(id, |j| {
            j.stage = Stage::Converting;
            j.progress = None;
            j.speed = None;
        });
        let mut told = Instant::now();
        let file = finish::convert(ffmpeg, &source, r.codec.as_deref(), r.target, r.quality, r.duration_secs, cancel, &mut |p| {
            if told.elapsed() > Duration::from_millis(150) {
                told = Instant::now();
                self.change(id, |j| j.progress = Some(p));
            }
        })?;

        self.change(id, |j| {
            j.stage = Stage::Adding;
            j.progress = None;
        });
        finish::measure(&file, r.duration_secs)?;
        finish::tag(&file, &source, &r.page, &r.typed, cover.as_deref())?;
        // Read again with its tags in: this is the file that goes in.
        let info = finish::measure(&file, r.duration_secs)?;
        let track = crate::scan::read_track(&file).map_err(|e| Problem { detail: Some(e.to_string()), ..Problem::retry("The finished file couldn't be read back.") })?;
        let artist = if track.artist == "Unknown Artist" { String::new() } else { track.artist };
        if let Some(t) = twin(&track.title, &artist, Some(info.duration_secs)) {
            return Ok(End::Twin(t.path));
        }
        if cancel.load(Ordering::Relaxed) {
            return Err(ytdlp::explain(process::Trouble::Cancelled));
        }
        let path = finish::place(&file, &r.folder, &artist, &track.title)?;
        crate::log!("[import] added {}", path.display());
        let made = Made {
            path: path.to_string_lossy().into_owned(),
            container: info.container,
            codec: info.codec,
            sample_rate: info.declared_sample_rate.unwrap_or(info.sample_rate),
            channels: info.channels,
            bits_per_sample: info.bits_per_sample,
            bitrate_kbps: info.bitrate_kbps,
            bitrate_estimated: info.bitrate_estimated,
            size: info.file_size,
            lossless: info.lossless,
            converted: r.target != Target::Original,
        };
        Ok(End::Made(made, (track.title, artist)))
    }
}

enum End {
    Made(Made, (String, String)),
    Twin(String),
}

#[cfg(test)]
mod tests;
