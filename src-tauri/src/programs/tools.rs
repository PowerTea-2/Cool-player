//! Finds yt-dlp and FFmpeg, each on its own. Neither comes with the player,
//! and the player neither downloads nor updates them.

use super::process;
use serde::Serialize;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

#[derive(Clone, Debug, Default, Serialize)]
pub struct Tools {
    /// False where programs like these can't be run at all (Android).
    pub supported: bool,
    pub ytdlp: Option<Ytdlp>,
    pub ffmpeg: Option<Ffmpeg>,
    /// What to do about the ones that are missing or old, for this system.
    pub install_ytdlp: String,
    pub install_ffmpeg: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct Ytdlp {
    pub path: PathBuf,
    pub version: String,
    pub age_days: Option<u64>,
    /// Sites change and old versions stop working; past two months it's
    /// worth saying so.
    pub old: bool,
    pub update: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct Ffmpeg {
    pub path: PathBuf,
    pub version: String,
    /// Built with LAME, which some builds leave out.
    pub mp3: bool,
}

const OLD_DAYS: u64 = 60;

/// Where yt-dlp is, without starting it.
pub fn ytdlp_path() -> Option<PathBuf> {
    look(&places(), "yt-dlp")
}

/// The commands that install yt-dlp and FFmpeg on this system.
pub fn install() -> (&'static str, &'static str) {
    if cfg!(windows) {
        ("winget install yt-dlp.yt-dlp", "winget install Gyan.FFmpeg")
    } else if cfg!(target_os = "macos") {
        ("brew install yt-dlp", "brew install ffmpeg")
    } else {
        // Distributions' own yt-dlp is often too old to work.
        ("pipx install \"yt-dlp[default]\"", "sudo apt install ffmpeg")
    }
}

pub fn find() -> Tools {
    let places = places();
    let (ytdlp, ffmpeg) = std::thread::scope(|s| {
        let y = s.spawn(|| look(&places, "yt-dlp").and_then(|p| ytdlp(&p)));
        let f = s.spawn(|| look(&places, "ffmpeg").and_then(|p| ffmpeg(&p)));
        (y.join().ok().flatten(), f.join().ok().flatten())
    });
    let (install_ytdlp, install_ffmpeg) = install();
    Tools { supported: true, ytdlp, ffmpeg, install_ytdlp: install_ytdlp.into(), install_ffmpeg: install_ffmpeg.into() }
}

/// PATH, and where these are usually put: an app started from a desktop menu
/// often gets a shorter PATH than a terminal does. Only absolute folders, so
/// nothing lying in the current one is ever run.
fn places() -> Vec<PathBuf> {
    let mut all: Vec<PathBuf> = std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect()).unwrap_or_default();
    if let Some(home) = dirs::home_dir() {
        all.extend([".local/bin", ".deno/bin", "bin", "scoop/shims"].map(|d| home.join(d)));
    }
    if let Some(local) = dirs::data_local_dir().filter(|_| cfg!(windows)) {
        all.push(local.join("Microsoft").join("WinGet").join("Links"));
    }
    if cfg!(unix) {
        all.extend(["/usr/local/bin", "/opt/homebrew/bin", "/usr/bin"].map(PathBuf::from));
    }
    all.retain(|p| p.is_absolute());
    all
}

fn look(places: &[PathBuf], name: &str) -> Option<PathBuf> {
    let file = format!("{name}{}", std::env::consts::EXE_SUFFIX);
    places.iter().map(|d| d.join(&file)).find(|p| runnable(p))
}

#[cfg(unix)]
fn runnable(p: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    p.metadata().is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
}
#[cfg(not(unix))]
fn runnable(p: &Path) -> bool {
    p.is_file()
}

fn ask(program: &Path, args: &[&str]) -> Option<Vec<String>> {
    let args: Vec<OsString> = args.iter().map(OsString::from).collect();
    let mut said = Vec::new();
    process::run(program, &args, &AtomicBool::new(false), Duration::from_secs(30), &mut |l| said.push(l.to_string())).ok()?;
    Some(said)
}

fn ytdlp(path: &Path) -> Option<Ytdlp> {
    let said = ask(path, &["--ignore-config", "--version"])?;
    let version = said.first()?.trim().to_string();
    let today = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs() / 86_400);
    let age_days = released(&version).map(|day| today.saturating_sub(day));
    Some(Ytdlp { update: update(path), old: age_days.is_some_and(|d| d > OLD_DAYS), age_days, version, path: path.into() })
}

/// The day (since 1970) in a version such as "2026.12.12".
pub(crate) fn released(version: &str) -> Option<u64> {
    let mut parts = version.split('.').map(|p| p.parse::<i64>().ok());
    let (y, m, d) = (parts.next()??, parts.next()??, parts.next()??);
    if !(2020..2200).contains(&y) || !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    // Days from the civil calendar, counting years from March.
    let y = if m <= 2 { y - 1 } else { y };
    let day = (153 * ((m + 9) % 12) + 2) / 5 + d - 1;
    let of_era = (y % 400) * 365 + (y % 400) / 4 - (y % 400) / 100 + day;
    u64::try_from(y / 400 * 146_097 + of_era - 719_468).ok()
}

/// How this copy is brought up to date, which depends on what put it there.
fn update(path: &Path) -> String {
    let real = path.canonicalize().unwrap_or_else(|_| path.into());
    let real = real.to_string_lossy().replace('\\', "/").to_lowercase();
    if real.contains("/pipx/") {
        "pipx upgrade yt-dlp"
    } else if real.contains("winget") {
        "winget upgrade yt-dlp.yt-dlp"
    } else if real.contains("/scoop/") {
        "scoop update yt-dlp"
    } else if real.contains("/cellar/") || real.contains("homebrew") {
        "brew upgrade yt-dlp"
    } else if real.starts_with("/usr/bin/") {
        // The distribution's copy moves only as fast as the distribution.
        "pipx install \"yt-dlp[default]\""
    } else {
        "yt-dlp -U"
    }
    .into()
}

fn ffmpeg(path: &Path) -> Option<Ffmpeg> {
    let version = ask(path, &["-hide_banner", "-version"])?.first()?.strip_prefix("ffmpeg version ")?.split(' ').next()?.to_string();
    let encoders = ask(path, &["-hide_banner", "-encoders"]).unwrap_or_default();
    Some(Ffmpeg { path: path.into(), version, mp3: encoders.iter().any(|l| l.contains("libmp3lame")) })
}
