//! Runs one external program: arguments as a list and never through a shell,
//! output read as it comes, and the whole family of processes ended when the
//! user cancels, when it falls silent, or when the player closes.

use std::ffi::OsString;
use std::io::{BufRead, BufReader, Read};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::{Duration, Instant};

#[derive(Debug, PartialEq)]
pub enum Trouble {
    Cancelled,
    /// Nothing was heard from it for the whole time allowed.
    Silent,
    /// It couldn't be started.
    NoStart(String),
    /// It ended badly; the text is the end of what it said about it.
    Failed(String),
}

/// The longest line accepted. The description of one page is one line of
/// JSON, normally well under a megabyte.
const LONGEST_LINE: u64 = 64 * 1024 * 1024;
const KEPT_ERRORS: usize = 32 * 1024;

/// Runs `program`, handing each line of its output to `line`.
pub fn run(program: &Path, args: &[OsString], cancel: &AtomicBool, silence: Duration, line: &mut dyn FnMut(&str)) -> Result<(), Trouble> {
    if cancel.load(Ordering::Relaxed) {
        return Err(Trouble::Cancelled);
    }
    let mut command = Command::new(program);
    command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        // Both speak the system's code page on Windows unless told otherwise.
        .env("PYTHONUTF8", "1")
        .env("PYTHONIOENCODING", "utf-8");
    apart(&mut command);
    let mut family = Family(command.spawn().map_err(|e| Trouble::NoStart(e.to_string()))?);

    enum Said {
        Line(String),
        Error(String),
    }
    let (tx, rx) = mpsc::channel();
    let out = family.0.stdout.take().expect("piped");
    let err = family.0.stderr.take().expect("piped");
    let errors = tx.clone();
    std::thread::spawn(move || lines(out, |l| tx.send(Said::Line(l)).is_ok()));
    std::thread::spawn(move || lines(err, |l| errors.send(Said::Error(l)).is_ok()));

    let mut heard = Instant::now();
    let mut said = String::new();
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err(Trouble::Cancelled); // dropping `family` ends it
        }
        match rx.recv_timeout(Duration::from_millis(80)) {
            Ok(Said::Line(l)) => {
                heard = Instant::now();
                line(&l);
            }
            Ok(Said::Error(l)) => {
                heard = Instant::now();
                said.push_str(&l);
                said.push('\n');
                if said.len() > KEPT_ERRORS {
                    let mut from = said.len() - KEPT_ERRORS / 2;
                    while !said.is_char_boundary(from) {
                        from += 1;
                    }
                    said.drain(..from);
                }
            }
            Err(RecvTimeoutError::Timeout) if heard.elapsed() > silence => return Err(Trouble::Silent),
            Err(RecvTimeoutError::Timeout) => {}
            // Both pipes are closed: it has ended, or is about to.
            Err(RecvTimeoutError::Disconnected) => break,
        }
    }
    loop {
        match family.0.try_wait() {
            Ok(Some(status)) if status.success() => return Ok(()),
            Ok(Some(_)) => return Err(Trouble::Failed(said)),
            Ok(None) if cancel.load(Ordering::Relaxed) => return Err(Trouble::Cancelled),
            Ok(None) if heard.elapsed() > silence => return Err(Trouble::Silent),
            Ok(None) => std::thread::sleep(Duration::from_millis(20)),
            Err(e) => return Err(Trouble::Failed(e.to_string())),
        }
    }
}

fn lines(from: impl Read, mut each: impl FnMut(String) -> bool) {
    let mut from = BufReader::new(from);
    loop {
        let mut bytes = Vec::new();
        match (&mut from).take(LONGEST_LINE).read_until(b'\n', &mut bytes) {
            Ok(0) | Err(_) => return,
            Ok(_) => {}
        }
        if !each(String::from_utf8_lossy(&bytes).trim_end_matches(['\r', '\n']).to_string()) {
            return;
        }
    }
}

/// A running program and whatever it started in turn: yt-dlp runs FFmpeg for
/// some sources, and its Windows build is itself a program that starts one.
struct Family(Child);

impl Drop for Family {
    fn drop(&mut self) {
        if matches!(self.0.try_wait(), Ok(Some(_))) {
            return;
        }
        end(&mut self.0);
        let _ = self.0.wait();
    }
}

#[cfg(unix)]
fn apart(command: &mut Command) {
    use std::os::unix::process::CommandExt;
    command.process_group(0);
}
#[cfg(unix)]
fn end(child: &mut Child) {
    // SAFETY: a plain system call. The id is the child's own group, which
    // can't have been reused: the child hasn't been waited for yet.
    unsafe { libc::kill(-(child.id() as i32), libc::SIGKILL) };
}

#[cfg(windows)]
fn apart(command: &mut Command) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    command.creation_flags(CREATE_NO_WINDOW);
}
#[cfg(windows)]
fn end(child: &mut Child) {
    let system = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
    let mut kill = Command::new(Path::new(&system).join("System32").join("taskkill.exe"));
    kill.args(["/T", "/F", "/PID", &child.id().to_string()]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    apart(&mut kill);
    let _ = kill.status();
    let _ = child.kill();
}
