use crate::beat::{
    BandAnalyzer, HopFrame, HopWave, HOP, ONSET_BANDS, SPECTRUM_BANDS, SPECTRUM_FLOOR_DB, WAVE_POINTS, WINDOW,
};
use crate::decode::{SourceFormat, TrackDecoder};
use crate::fidelity::{
    exclusive_supported, exclusive_target, host_name, open_exclusive, open_shared, shared_reason, FallbackReason,
    FidelityTier, NegotiatedOutput,
};
use crate::output::{self, Stream};
use crate::resample::Resampler;
use crate::tape::{Piece, Tape, MAX_PIECES};
use crate::tempo::HopBeat;
use anyhow::{anyhow, Result};
use rtrb::{Consumer, Producer, RingBuffer};
use serde::Serialize;
use std::collections::{HashMap, VecDeque};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender, SyncSender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

/// Control-thread tick. Each tick publishes one `FrameSnapshot` for the
/// frontend; 10ms keeps it ahead of the UI's ~60Hz poll.
const TICK_MS: u64 = 10;
/// Ticks while nobody is watching: often enough to follow the music, and
/// rarer still when there is none. Commands are answered at once either way.
const UNWATCHED_TICK_MS: u64 = 200;
const RESTING_TICK_MS: u64 = 1000;
/// How long after the last snapshot was read the frontend counts as gone.
const WATCHED_FOR: Duration = Duration::from_millis(1000);
/// Decoded before a track or a jump starts to sound. A deep output buffer
/// (Android's) fills in one gulp, faster than the decoder gets going, and
/// would otherwise start with scraps of music between silences. It takes the
/// decoder a few milliseconds.
const PRIME_SECS: f64 = 0.2;

/// A paused stream is stopped once its fade has had time to be heard.
const SUSPEND_AFTER: Duration = Duration::from_millis(600);
const RING_SECONDS: f64 = 5.0; // decode-ahead watermark — bounded memory regardless of track length
/// Onsets, impacts and beats last a single hop, shorter than the frontend's
/// frames. They are published fading out over this long, so none is missed.
const EVENT_HOLD_SECS: f64 = 0.07;
/// Points per channel of the waveform a snapshot carries, and the time they
/// span: one cycle of a 43 Hz bass note.
const WAVE_SAMPLES: usize = 512;
const WAVE_SECS: f64 = 1024.0 / 44_100.0;
/// Unplayable tracks in a row that are passed over before giving up.
const MAX_SKIPS: usize = 25;
/// How long a decode thread rests when its ring is full. A phone's decodes
/// in longer bursts, so its processor sleeps between them.
const RING_FULL_WAIT: Duration = Duration::from_millis(if cfg!(target_os = "android") { 500 } else { 50 });
const FADE_MS: f32 = 8.0; // click/pop suppression at start/stop/pause — never mid-track
/// Heard sound kept for turning back through (tape.rs), and the most samples
/// that may take. Phones have no ring to turn.
const TAPE_SECS: f64 = if cfg!(target_os = "android") { 0.05 } else { 30.0 };
const TAPE_SAMPLES: usize = 6_000_000;
/// Earlier sound is fetched this much at a time, once less than so much is left.
const PIECE_SECS: f64 = 20.0;
const PIECE_AHEAD_SECS: f64 = 10.0;
/// Fastest the ring turns the track, in times its own speed.
const MAX_JOG: f32 = 12.0;
/// A hand that says nothing for this long has let go.
const JOG_TIMEOUT: Duration = Duration::from_millis(700);
/// Seconds the speed takes to follow the hand, and to settle once it lets go.
const JOG_FOLLOW: f64 = 0.012;
const JOG_SETTLE: f64 = 0.16;

pub enum AudioCommand {
    Load(String),
    QueueNext(String),
    /// The play order. After each track the engine carries on with the one
    /// after it here, without asking the frontend, which may be asleep.
    SetQueue(Vec<String>),
    /// Moves through the queue. Backward from more than a few seconds in
    /// starts the track again instead.
    Step(i32),
    TogglePause,
    /// Explicit forms of the toggle, for media keys and the system.
    Play,
    Pause,
    /// Nothing; ends the control thread's wait early.
    Wake,
    Seek(f64),
    /// The track is being turned by hand, at this many times its own speed;
    /// negative is backward. None lets go. Repeat it while held.
    Jog(Option<f32>),
    SetVolume(f32),
    /// A device name from `fidelity::list_output_devices`, or None for
    /// automatic. Reopens the current track there at the same position.
    SetOutputDevice(Option<String>),
    /// Take the sound card for this app alone (Linux), or hand it back.
    SetExclusive(bool),
}

#[derive(Clone, Debug)]
pub enum TrackError {
    DecodeError(String),
    DeviceDisconnected,
}

#[derive(Clone, Debug)]
pub enum TrackState {
    Loading,
    Playing,
    Draining,
    Error(TrackError),
    Idle,
}

// ---------------------------------------------------------------------------
// Data published to the frontend
// ---------------------------------------------------------------------------

/// What a system media control shows. Published when it changes, not on
/// every tick: the position runs on its own from here while playing.
#[derive(Clone, Debug, PartialEq)]
pub struct Playback {
    pub path: String,
    pub playing: bool,
    pub position_secs: f64,
    pub duration_secs: f64,
}

/// Everything the visualizer and live meters need, published every tick.
/// Fetched by the frontend in a single IPC call per animation frame.
#[derive(Clone, Serialize)]
pub struct FrameSnapshot {
    pub playing: bool,
    pub position_secs: f32,
    pub duration_secs: f32,
    /// bass/mid/treble energy, each normalized against its own running peak
    /// (0..1). Continuous: strokes are in `hits`.
    pub bands: [f32; 3],
    /// bass/mid/treble onset strength (0..1), 0 between onsets. This and the
    /// other events fade out strictly, so a rise is always a new one.
    pub hits: [f32; 3],
    /// A blow that stands out of the music around it (0..1), 0 otherwise.
    pub impact: f32,
    /// How much the spectrum is changing, onsets or not (0..1).
    pub change: f32,
    /// Tempo of the beat being followed; 0 while there is none.
    pub tempo_bpm: f32,
    /// How sure it is that there is a beat and that this is it (0..1).
    pub beat_confidence: f32,
    /// Position within the beat (0..1). Runs only while locked.
    pub beat_phase: f32,
    /// A beat is being followed. Nothing may move in time to one otherwise.
    pub beat_locked: bool,
    /// Strength of the beat that has just fallen (0..1), 0 otherwise.
    pub beat: f32,
    /// SPECTRUM_BANDS log-spaced bands, 0..255 = SPECTRUM_FLOOR_DB..0 dBFS.
    pub spectrum: Vec<u8>,
    /// ONSET_BANDS log-spaced onset strengths, 0..255.
    pub onsets: Vec<u8>,
    /// Sample peak and RMS for L/R, linear.
    pub peak: [f32; 2],
    pub rms: [f32; 2],
    pub correlation: f32,
    pub momentary_lufs: f32,
    pub short_term_lufs: f32,
    /// The waveform under the playhead, only while a reader asks for it:
    /// base64 of WAVE_SAMPLES bytes of L, then as many of R, each a
    /// square-root-companded sample around 128. Empty otherwise.
    pub wave: String,
    /// How much time those samples span.
    pub wave_secs: f32,
}

impl FrameSnapshot {
    fn silent(playing: bool, position_secs: f32, duration_secs: f32) -> Self {
        Self {
            playing,
            position_secs,
            duration_secs,
            bands: [0.0; 3],
            hits: [0.0; 3],
            impact: 0.0,
            change: 0.0,
            tempo_bpm: 0.0,
            beat_confidence: 0.0,
            beat_phase: 0.0,
            beat_locked: false,
            beat: 0.0,
            spectrum: vec![0; SPECTRUM_BANDS],
            onsets: vec![0; ONSET_BANDS],
            peak: [0.0; 2],
            rms: [0.0; 2],
            correlation: 1.0,
            momentary_lufs: f32::NEG_INFINITY,
            short_term_lufs: f32::NEG_INFINITY,
            wave: String::new(),
            wave_secs: 0.0,
        }
    }
}

#[derive(Clone, Serialize)]
pub struct SourceInfo {
    pub path: String,
    pub file_name: String,
    pub container: String,
    pub codec: String,
    pub codec_long: String,
    pub sample_rate: u32,
    pub channels: u16,
    pub bits_per_sample: Option<u32>,
    pub total_frames: u64,
    pub duration_secs: f64,
    pub file_size: u64,
    /// Audio stream bitrate, without tags and embedded artwork when the
    /// container lets them be told apart.
    pub bitrate_kbps: f64,
    /// The bitrate is file size over duration, so tags and artwork count
    /// toward it: the container's own figure wasn't available.
    pub bitrate_estimated: bool,
    /// The rate the container declares, when it isn't the rate that comes
    /// out of the decoder. HE-AAC does this: its upper band is coded as
    /// SBR, which this decoder leaves out.
    pub declared_sample_rate: Option<u32>,
    /// Samples are stored as floating point.
    pub float: bool,
    /// Lossless codec: decoding reproduces the encoded samples exactly.
    pub lossless: bool,
}

/// Codecs whose decoded output is exactly what was encoded. A-law and
/// mu-law travel as "PCM" but compand 14-bit audio into 8 bits.
fn is_lossless_codec(short: &str) -> bool {
    (short.starts_with("pcm") && !short.ends_with("law")) || matches!(short, "flac" | "alac" | "wavpack" | "ape" | "tta" | "mlp" | "truehd")
}

impl SourceInfo {
    pub(crate) fn from_decoder(path: &str, d: &TrackDecoder) -> Self {
        // lofty reads the stream's own length and bitrate, skipping tags and
        // cover art; the file-size estimate overstates it by the artwork.
        let props = lofty::probe::Probe::open(path)
            .and_then(|p| p.options(lofty::config::ParseOptions::new().read_tags(false).read_cover_art(false)).read())
            .ok()
            .map(|f| {
                use lofty::file::AudioFile;
                let p = f.properties();
                (p.duration().as_secs_f64(), p.audio_bitrate(), p.sample_rate())
            });
        let duration_secs = match d.declared_secs {
            Some(s) if s > 0.0 => s,
            _ if d.total_frames > 0 => d.total_frames as f64 / d.sample_rate.max(1) as f64,
            _ => props.map(|p| p.0).unwrap_or(0.0),
        };
        let (bitrate_kbps, bitrate_estimated) = match props.and_then(|p| p.1) {
            Some(kbps) if kbps > 0 => (kbps as f64, false),
            _ if duration_secs > 0.0 => (d.file_size as f64 * 8.0 / duration_secs / 1000.0, true),
            _ => (0.0, true),
        };
        let lossless = is_lossless_codec(&d.codec_short);
        let p = Path::new(path);
        Self {
            path: path.to_string(),
            file_name: p
                .file_name()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_default(),
            container: p
                .extension()
                .map(|s| s.to_string_lossy().to_uppercase())
                .unwrap_or_default(),
            codec: d.codec_short.clone(),
            codec_long: d.codec_long.clone(),
            sample_rate: d.sample_rate,
            channels: d.channels,
            // A lossy codec has no word length; ignore one if it's declared.
            bits_per_sample: d.bits_per_sample.filter(|_| lossless),
            total_frames: d.total_frames,
            duration_secs,
            file_size: d.file_size,
            bitrate_kbps,
            bitrate_estimated,
            declared_sample_rate: props.and_then(|p| p.2).filter(|&r| r > 0 && r != d.sample_rate),
            float: d.codec_short.starts_with("pcm_f"),
            lossless,
        }
    }
}

#[derive(Clone, Serialize)]
pub struct OutputInfo {
    pub host: String,
    pub device: String,
    pub sample_rate: u32,
    pub channels: u16,
    pub sample_format: String,
    /// Integer bits the output path carries exactly: 24 for 32-bit float
    /// (its mantissa), 32 or 16 for integer formats.
    pub bits: u32,
    /// The device takes integers, so anything past full scale clips.
    pub integer: bool,
    /// "exclusive" | "shared"
    pub tier: String,
    pub tier_detail: String,
    /// Source rate when the engine converts to the device rate, else None.
    pub resampled_from: Option<u32>,
}

/// What the output format does to the samples beyond carrying them, in one
/// sentence; None when every sample value survives. Nothing here dithers:
/// a sample that doesn't fit is cut short.
fn word_length_loss(source: &SourceInfo, output_bits: u32) -> Option<String> {
    if output_bits < 24 && (!source.lossless || source.float) {
        return Some(format!(
            "Word length: decoding gives floating-point samples, and the device takes {output_bits} bits, so they are truncated without dither."
        ));
    }
    // 32-bit float fits the engine's samples; 64-bit doesn't.
    let limit = if source.float { 32 } else { output_bits };
    let bits = source.bits_per_sample.filter(|&b| b > limit)?;
    Some(format!(
        "Word length: the file carries {bits}-bit samples but the output path holds {output_bits} bits, so the lowest bits are truncated without dither."
    ))
}

#[derive(Serialize)]
pub struct EngineInfo {
    pub ring_capacity_frames: u32,
    pub ring_fill_frames: u32,
    pub ring_seconds: f64,
    pub callback_frames: u32,
    pub callback_ms: f64,
    pub callbacks: u64,
    pub underruns: u64,
    pub frames_rendered: u64,
    pub decoded_frames: u64,
    pub decode_realtime_factor: f64,
    pub decode_finished: bool,
    pub decode_errors: u32,
    /// "gapless" | "reopen" | "none"
    pub next_mode: String,
    pub next_path: Option<String>,
    pub gapless_handoffs: u64,
    pub tick_ms: u64,
}

#[derive(Serialize)]
pub struct LoudnessInfo {
    pub momentary_lufs: f32,
    pub short_term_lufs: f32,
    pub integrated_lufs: f32,
    pub loudness_range_lu: f32,
    pub max_momentary_lufs: f32,
    pub max_short_term_lufs: f32,
    pub sample_peak_dbfs: [f32; 2],
    /// BS.1770 Annex 2, 4x oversampled.
    pub true_peak_dbtp: [f32; 2],
    /// Peak to loudness ratio: true peak less integrated loudness.
    pub plr_db: f32,
    /// Samples at full scale. A run of them usually means clipping.
    pub clipped_samples: u64,
    pub measured_secs: f64,
}

#[derive(Serialize)]
pub struct AnalysisInfo {
    pub fft_size: usize,
    pub hop_size: usize,
    pub hop_ms: f64,
    pub window: String,
    pub spectrum_bands: usize,
    pub onset_bands: usize,
    pub spectrum_floor_db: f32,
    pub analyzed_secs: f64,
    pub analysis_lead_secs: f64,
    /// How far past the playhead the beat has been judged. Less than the
    /// rest, because that takes hearing what follows.
    pub beat_lead_secs: f64,
}

#[derive(Serialize)]
pub struct Diagnostics {
    pub state: String,
    pub error: Option<String>,
    pub volume: f32,
    pub source: Option<SourceInfo>,
    pub output: Option<OutputInfo>,
    pub engine: EngineInfo,
    pub loudness: LoudnessInfo,
    pub analysis: AnalysisInfo,
    /// How the rate is converted, when it is.
    pub resampler: Option<String>,
    /// Bits are dropped on the way out, and nothing dithers them.
    pub truncated: bool,
    /// Sound cards playing right now and the format each runs at, as the
    /// kernel reports it (Linux). Any app may own them, not only this one.
    pub hardware: Vec<crate::hwparams::HwStream>,
    pub bit_perfect: bool,
    /// "bit_perfect": exclusive and untouched by the engine.
    /// "unverified": the engine changes nothing and no mixer is in the way,
    /// but ALSA's plug layer sits before the card and may convert.
    /// "shared": untouched by the engine, handed to the system mixer.
    /// "altered": the engine resampled, remapped or scaled the samples.
    /// "none": nothing playing.
    pub verdict: String,
    /// The output the user picked, or None for automatic.
    pub output_choice: Option<String>,
    /// Whether the exclusive switch is on, and whether this build has an
    /// exclusive path at all.
    pub exclusive_requested: bool,
    pub exclusive_supported: bool,
    /// Why exclusive mode was asked for but isn't in effect.
    pub exclusive_problem: Option<String>,
    /// Why the path is (or isn't) bit-perfect, one short sentence each.
    pub path_notes: Vec<String>,
}

// ---------------------------------------------------------------------------
// Shared between threads
// ---------------------------------------------------------------------------

struct SharedState {
    frame: Mutex<FrameSnapshot>,
    tier: Mutex<Option<FidelityTier>>,
    state: Mutex<TrackState>,
    diagnostics_request: Mutex<Option<SyncSender<Diagnostics>>>,
    /// The track in the engine, for a frontend that slept through a change.
    now_playing: Mutex<Option<String>>,
    /// When the frontend last read a snapshot.
    watched_at: Mutex<Option<Instant>>,
    /// Whether that reader draws the waveform.
    wave_wanted: AtomicBool,
}

impl SharedState {
    fn watched(&self) -> bool {
        self.watched_at.lock().unwrap().is_some_and(|t| t.elapsed() < WATCHED_FOR)
    }
}

/// What the analysis made of one decode stream, filled by its decode thread
/// and read by the control thread at the playhead. Everything is stored by the
/// hop it is about, so the decoder can run ahead and only what is being heard
/// is ever shown. `start_secs` is the source time of hop 0 — non-zero after a
/// seek, so lookups stay aligned.
struct SharedAnalyzerOutput {
    frames: Mutex<Vec<HopFrame>>,
    waves: Mutex<HopRing<HopWave>>,
    beats: Mutex<HopRing<HopBeat>>,
    hop_secs: f64,
    start_secs: f64,
}

/// Something per hop, from a little behind the playhead to as far as is
/// known. Hops already heard are dropped, so a long track costs no more than
/// a short one.
struct HopRing<T> {
    /// Index, in the stream, of the oldest hop kept.
    first: usize,
    hops: VecDeque<T>,
}

impl<T> Default for HopRing<T> {
    fn default() -> Self {
        Self { first: 0, hops: VecDeque::new() }
    }
}

impl<T> HopRing<T> {
    fn drop_before(&mut self, idx: usize) {
        while self.first < idx && self.hops.pop_front().is_some() {
            self.first += 1;
        }
    }

    fn get(&self, idx: usize) -> Option<&T> {
        self.hops.get(idx.checked_sub(self.first)?)
    }

    /// One past the last hop known.
    fn end(&self) -> usize {
        self.first + self.hops.len()
    }
}

impl HopRing<HopWave> {
    /// Hops a snapshot spans: WAVE_SECS of sound, whatever the sample rate.
    fn span(hop_secs: f64) -> usize {
        ((WAVE_SECS / hop_secs).round() as usize).clamp(2, 12)
    }

    /// WAVE_SAMPLES bytes of each channel, ending with hop `idx`. Hops that
    /// aren't there (the start of a stream) are silence.
    fn ending_at(&self, idx: usize, span: usize) -> Vec<u8> {
        let points = span * WAVE_POINTS;
        let mut out = Vec::with_capacity(WAVE_SAMPLES * 2);
        for ch in 0..2 {
            for i in 0..WAVE_SAMPLES {
                let p = i * points / WAVE_SAMPLES;
                let sample = (idx + 1 + p / WAVE_POINTS)
                    .checked_sub(span)
                    .and_then(|hop| self.get(hop))
                    .map_or(128, |hop| hop[ch][p % WAVE_POINTS]);
                out.push(sample);
            }
        }
        out
    }
}

/// The short-lived things around hop `idx`: each fades out over `hold` hops,
/// the newest or strongest showing.
#[derive(Default)]
struct Events {
    hits: [f32; 3],
    onsets: [u8; ONSET_BANDS],
    impact: f32,
    beat: f32,
}

impl Events {
    fn at(frames: &[HopFrame], beats: &HopRing<HopBeat>, idx: usize, hold: usize) -> Self {
        let mut out = Self::default();
        for age in 0..hold.min(idx + 1) {
            let h = &frames[idx - age];
            let w = 1.0 - age as f32 / hold as f32;
            for b in 0..3 {
                out.hits[b] = out.hits[b].max(h.hits[b] * w);
            }
            for b in 0..ONSET_BANDS {
                out.onsets[b] = out.onsets[b].max((h.onsets[b] as f32 * w) as u8);
            }
            out.impact = out.impact.max(h.impact * w);
            out.beat = out.beat.max(beats.get(idx - age).map_or(0.0, |b| b.beat * w));
        }
        out
    }
}

impl SharedAnalyzerOutput {
    fn new(hop_secs: f64, start_secs: f64) -> Self {
        Self {
            frames: Mutex::new(Vec::new()),
            waves: Mutex::default(),
            beats: Mutex::default(),
            hop_secs,
            start_secs,
        }
    }

    /// Moves what the analyzer has worked out so far here.
    fn take(&self, analyzer: &mut BandAnalyzer) {
        // Waveforms first, so a hop that can be looked up has its own.
        if !analyzer.frames.is_empty() {
            self.waves.lock().unwrap().hops.extend(analyzer.waves.drain(..));
            self.frames.lock().unwrap().append(&mut analyzer.frames);
        }
        if !analyzer.beats.is_empty() {
            self.beats.lock().unwrap().hops.extend(analyzer.beats.drain(..));
        }
    }

    fn index_at(&self, position_secs: f64) -> Option<usize> {
        if self.hop_secs <= 0.0 || position_secs < self.start_secs {
            return None;
        }
        Some(((position_secs - self.start_secs) / self.hop_secs) as usize)
    }

    fn analyzed_secs(&self) -> f64 {
        self.frames.lock().unwrap().len() as f64 * self.hop_secs
    }

    fn beats_secs(&self) -> f64 {
        self.beats.lock().unwrap().end() as f64 * self.hop_secs
    }
}

/// Written by a decode thread, read for diagnostics.
struct DecodeStats {
    decoded_frames: AtomicU64,
    decode_nanos: AtomicU64,
    finished: AtomicBool,
    errors: AtomicU32,
}

impl DecodeStats {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            decoded_frames: AtomicU64::new(0),
            decode_nanos: AtomicU64::new(0),
            finished: AtomicBool::new(false),
            errors: AtomicU32::new(0),
        })
    }
}

/// Written by the render callback (plain atomic stores only).
struct RenderStats {
    callbacks: AtomicU64,
    underruns: AtomicU64,
    callback_frames: AtomicU32,
    ring_fill_samples: AtomicU32,
    ring_capacity_samples: AtomicU32,
    handoffs: AtomicU64,
}

impl RenderStats {
    fn new(capacity: usize) -> Arc<Self> {
        Arc::new(Self {
            callbacks: AtomicU64::new(0),
            underruns: AtomicU64::new(0),
            callback_frames: AtomicU32::new(0),
            ring_fill_samples: AtomicU32::new(0),
            ring_capacity_samples: AtomicU32::new(capacity as u32),
            handoffs: AtomicU64::new(0),
        })
    }
}

/// Handle held by Tauri State. Only a channel sender and shared state —
/// trivially Send + Sync. Everything else lives on the control thread.
pub struct PlayerHandle {
    tx: Mutex<Sender<AudioCommand>>,
    shared: Arc<SharedState>,
}

impl PlayerHandle {
    /// `on_track_changed` fires when the engine auto-advances on its own
    /// (gapless handoff or format-change reopen) or is told to step.
    /// `on_error` fires on session-level failures, `on_playback` when a
    /// track starts, pauses, resumes, jumps or ends.
    pub fn spawn(
        on_track_changed: impl Fn(String) + Send + 'static,
        on_error: impl Fn(String) + Send + 'static,
        on_playback: impl Fn(Playback) + Send + 'static,
    ) -> Self {
        let (tx, rx) = mpsc::channel::<AudioCommand>();
        let shared = Arc::new(SharedState {
            frame: Mutex::new(FrameSnapshot::silent(false, 0.0, 0.0)),
            tier: Mutex::new(None),
            state: Mutex::new(TrackState::Idle),
            diagnostics_request: Mutex::new(None),
            now_playing: Mutex::new(None),
            watched_at: Mutex::new(None),
            wave_wanted: AtomicBool::new(false),
        });
        let shared_writer = shared.clone();

        thread::spawn(move || {
            let mut control = Control::new(on_track_changed, on_error, on_playback, shared_writer);
            loop {
                match rx.recv_timeout(control.wait()) {
                    Ok(cmd) => control.handle(cmd),
                    Err(RecvTimeoutError::Timeout) => {}
                    Err(RecvTimeoutError::Disconnected) => break,
                }
                control.tick_if_due();
            }
        });

        Self {
            tx: Mutex::new(tx),
            shared,
        }
    }

    pub fn send(&self, cmd: AudioCommand) -> Result<()> {
        let tx = self.tx.lock().map_err(|e| anyhow!(e.to_string()))?;
        tx.send(cmd).map_err(|e| anyhow!(e.to_string()))
    }

    pub fn frame(&self, wave: bool) -> FrameSnapshot {
        self.shared.wave_wanted.store(wave, Ordering::Relaxed);
        // The first read after a rest ends the control thread's long wait.
        if !self.shared.watched() {
            let _ = self.send(AudioCommand::Wake);
        }
        *self.shared.watched_at.lock().unwrap() = Some(Instant::now());
        self.shared.frame.lock().unwrap().clone()
    }

    /// `None` until a track has been loaded at least once.
    pub fn now_playing(&self) -> Option<String> {
        self.shared.now_playing.lock().unwrap().clone()
    }

    pub fn current_fidelity(&self) -> Option<FidelityTier> {
        *self.shared.tier.lock().unwrap()
    }

    pub fn current_state(&self) -> TrackState {
        self.shared.state.lock().unwrap().clone()
    }

    /// Asks the control thread for a full diagnostics report. Blocks up to
    /// 250ms (the control thread answers on its next loop, ≤ TICK_MS).
    pub fn diagnostics(&self) -> Result<Diagnostics> {
        let (tx, rx) = mpsc::sync_channel(1);
        *self.shared.diagnostics_request.lock().unwrap() = Some(tx);
        let _ = self.send(AudioCommand::Wake);
        rx.recv_timeout(Duration::from_millis(250))
            .map_err(|_| anyhow!("audio engine did not answer"))
    }
}

// ---------------------------------------------------------------------------
// Render thread
// ---------------------------------------------------------------------------

/// A bundle handed from a decode thread to the render callback. `immediate`
/// distinguishes a seek swap (apply now) from a gapless auto-advance (apply
/// once the current buffer naturally empties).
struct PendingNext {
    consumer: Consumer<f32>,
    finished: Arc<AtomicBool>,
    path: String,
    immediate: bool,
    initial_frame_index: u64,
    emit_track_changed: bool,
}

enum RenderEvent {
    AdvancedTo(String),
    Ended,
    /// Memory the callback is done with, sent off to be freed elsewhere.
    Spent(#[allow(dead_code)] Vec<f32>),
}

/// What the control thread and the render callback tell each other about the
/// track being turned by hand.
struct JogState {
    /// The hand's speed as f32 bits; NaN when nobody holds the track.
    rate: AtomicU32,
    /// The callback is still turning it, or letting it settle.
    moving: AtomicBool,
    /// The oldest frame that can be sounded.
    oldest: AtomicU64,
    /// Turned back past it: the playhead has moved on without sound.
    past: AtomicBool,
    /// Earlier sound is on its way.
    fetching: AtomicBool,
}

impl JogState {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            rate: AtomicU32::new(f32::NAN.to_bits()),
            moving: AtomicBool::new(false),
            oldest: AtomicU64::new(0),
            past: AtomicBool::new(false),
            fetching: AtomicBool::new(false),
        })
    }
}

/// Owns the per-sample-frame loop on cpal's audio callback thread. No
/// allocation, no locks, no blocking calls. The two mpsc touches
/// (try_recv/try_send) are rare (per track transition) and non-blocking.
/// Stats are plain relaxed atomic stores.
struct RenderCtx {
    current_consumer: Consumer<f32>,
    current_finished: Arc<AtomicBool>,
    next_rx: Receiver<PendingNext>,
    pending: Option<PendingNext>,
    channels: usize,
    out_channels: usize,
    sample_rate: u32,
    is_playing: Arc<AtomicBool>,
    volume_gain: Arc<AtomicU32>,
    frame_index: Arc<AtomicU64>,
    events_tx: SyncSender<RenderEvent>,
    stats: Arc<RenderStats>,
    was_playing: bool,
    fade_gain: f32,
    fade_step: f32,
    ended_notified: bool,
    /// Enough is decoded to play without running dry straight away.
    primed: bool,
    tape: Tape,
    pieces_rx: Receiver<Piece>,
    jog: Arc<JogState>,
    turning: bool,
    /// The playhead in frames; between two of them only while turning.
    head: f64,
    speed: f64,
    level: f32,
    /// Frames turned back past the oldest one there is.
    beyond: f64,
    /// Frames spent there since the hand let go.
    stuck: u32,
}

impl RenderCtx {
    fn render(&mut self, out: &mut [f32]) {
        if let Ok(p) = self.next_rx.try_recv() {
            if p.immediate {
                self.current_consumer = p.consumer;
                self.current_finished = p.finished;
                self.start_at(p.initial_frame_index);
                self.pending = None;
                self.ended_notified = false;
                self.primed = false;
                if p.emit_track_changed {
                    let _ = self.events_tx.try_send(RenderEvent::AdvancedTo(p.path));
                }
            } else {
                self.pending = Some(p);
            }
        }
        while let Ok(piece) = self.pieces_rx.try_recv() {
            if let Err(p) = self.tape.join(piece) {
                let _ = self.events_tx.try_send(RenderEvent::Spent(p.samples));
            }
            self.jog.oldest.store(self.tape.oldest(), Ordering::Release);
            self.jog.fetching.store(false, Ordering::Release);
        }

        let out_ch = self.out_channels.max(1);
        let turned = self.turn(out);
        let requested = out.len() / out_ch;
        let underrun = turned < requested && self.play(&mut out[turned * out_ch..]);

        self.frame_index.store((self.head - self.beyond).max(0.0) as u64, Ordering::Release);
        self.jog.oldest.store(self.tape.oldest(), Ordering::Release);
        self.stats.callbacks.fetch_add(1, Ordering::Relaxed);
        self.stats.callback_frames.store(requested as u32, Ordering::Relaxed);
        self.stats
            .ring_fill_samples
            .store(self.current_consumer.slots() as u32, Ordering::Relaxed);
        if underrun {
            self.stats.underruns.fetch_add(1, Ordering::Relaxed);
        }
    }

    /// Everything from here on is a new stretch of sound, starting at `frame`.
    fn start_at(&mut self, frame: u64) {
        let events = &self.events_tx;
        self.tape.reset(frame, |v| {
            let _ = events.try_send(RenderEvent::Spent(v));
        });
        self.head = frame as f64;
        self.beyond = 0.0;
        self.stuck = 0;
        self.frame_index.store(frame, Ordering::Release);
    }

    /// Takes the next decoded frame onto the tape. False when there is none.
    fn wind(&mut self) -> bool {
        if self.current_consumer.slots() < self.channels {
            return false;
        }
        let mut frame = [0.0f32; 32];
        for slot in frame.iter_mut().take(self.channels) {
            *slot = self.current_consumer.pop().unwrap_or(0.0);
        }
        let events = &self.events_tx;
        self.tape.push(&frame, |v| {
            let _ = events.try_send(RenderEvent::Spent(v));
        });
        true
    }

    /// The track under a hand. Returns the frames written: all of them, or
    /// fewer once it has been let go and runs at its own speed again.
    fn turn(&mut self, out: &mut [f32]) -> usize {
        let hand = f32::from_bits(self.jog.rate.load(Ordering::Acquire));
        let hand = (!hand.is_nan()).then_some(hand as f64);
        let playing = self.is_playing.load(Ordering::Acquire);
        if !self.turning {
            if hand.is_none() {
                return 0;
            }
            self.turning = true;
            self.jog.moving.store(true, Ordering::Release);
            self.speed = if playing && self.primed { 1.0 } else { 0.0 };
            self.level = self.speed as f32;
            self.stuck = 0;
        }
        let out_ch = self.out_channels.max(1);
        let gain = f32::from_bits(self.volume_gain.load(Ordering::Relaxed));
        let own = if playing { 1.0 } else { 0.0 };
        let aim = hand.unwrap_or(own);
        let rate = self.sample_rate.max(1) as f64;
        let follow = 1.0 - (-1.0 / (rate * if hand.is_some() { JOG_FOLLOW } else { JOG_SETTLE })).exp();
        let smooth = 1.0 - (-1.0 / (rate as f32 * 0.003)).exp();
        self.ended_notified = false;

        for (n, slot) in out.chunks_exact_mut(out_ch).enumerate() {
            self.speed += (aim - self.speed) * follow;
            if hand.is_none() {
                // Past what can be sounded, the control thread starts over from
                // there; if it can't, carry on from the oldest frame.
                if self.beyond > 0.0 {
                    self.stuck += 1;
                    if self.stuck as f64 > rate {
                        self.beyond = 0.0;
                    }
                } else if (self.speed - own).abs() < 0.004 {
                    self.head = self.head.round().min(self.tape.end() as f64);
                    self.fade_gain = own as f32;
                    self.was_playing = playing;
                    self.primed = true;
                    self.turning = false;
                    self.jog.moving.store(false, Ordering::Release);
                    self.jog.past.store(false, Ordering::Release);
                    return n;
                }
            }

            let oldest = self.tape.oldest() as f64;
            if self.beyond > 0.0 && oldest < self.head {
                // Earlier sound has come: pick it up where the hand is by now.
                let back = self.beyond.min(self.head - oldest);
                self.head -= back;
                self.beyond -= back;
            }
            let mut to = self.head + self.speed;
            if self.beyond > 0.0 {
                // Without sound, but the way back is as long as the way there.
                self.beyond = (self.beyond - self.speed).min(self.head);
                to = self.head - self.beyond.min(0.0);
                self.beyond = self.beyond.max(0.0);
            }
            if to < oldest {
                self.beyond = (self.beyond + oldest - to).min(oldest);
                to = oldest;
            }
            while (self.tape.end() as f64) < to + 3.0 && self.wind() {}
            self.head = to.min((self.tape.end() as f64 - 1.0).max(oldest));

            // Slower is quieter, as with a needle, down to silence at rest.
            let v = self.speed.abs() as f32;
            let heard = if self.beyond > 0.0 { 0.0 } else { (v * 4.0).min(1.0) / (1.0 + 0.12 * (v - 1.0).max(0.0)) };
            self.level += (heard - self.level) * smooth;

            let mut frame = [0.0f32; 32];
            // Run fast, a sample stands for all those passed over since the last.
            let taps = (v / 1.5).ceil().clamp(1.0, 6.0) as usize;
            let mut one = [0.0f32; 32];
            for k in 0..taps {
                let back = self.speed * k as f64 / taps as f64;
                self.tape.between((self.head - back).max(oldest), &mut one[..self.channels]);
                for ch in 0..self.channels {
                    frame[ch] += one[ch] / taps as f32;
                }
            }
            self.write(slot, &frame, gain * self.level);
        }
        self.jog.past.store(self.beyond > 0.0, Ordering::Release);
        out.len() / out_ch
    }

    /// Channel mapping: identical counts pass straight through; mono fans out
    /// to every output; otherwise copy what fits.
    fn write(&self, out: &mut [f32], frame: &[f32; 32], gain: f32) {
        for (ch, o) in out.iter_mut().enumerate() {
            let src = if self.channels == 1 {
                frame[0]
            } else if ch < self.channels {
                frame[ch]
            } else {
                0.0
            };
            *o = src * gain;
        }
    }

    /// Ordinary playback: every frame as it was decoded, once. True when it
    /// ran dry.
    fn play(&mut self, out: &mut [f32]) -> bool {
        let playing = self.is_playing.load(Ordering::Acquire);
        if playing != self.was_playing {
            let fade_frames = (self.sample_rate as f32 * FADE_MS / 1000.0).max(1.0);
            self.fade_step = 1.0 / fade_frames;
            self.was_playing = playing;
        }

        let channels = self.channels;
        let out_ch = self.out_channels.max(1);
        let frames_requested = out.len() / out_ch;
        let gain = f32::from_bits(self.volume_gain.load(Ordering::Relaxed));
        let mut produced = 0usize;
        let mut underrun = false;

        if !self.primed {
            let enough = (self.sample_rate as f64 * PRIME_SECS) as usize * channels;
            self.primed = self.current_consumer.slots() >= enough || self.current_finished.load(Ordering::Acquire);
        }

        while self.primed && produced < frames_requested {
            if !playing && self.fade_gain <= 0.0 {
                break;
            }

            // Behind the newest frame, after being turned back: play up to it.
            let at = self.head as u64;
            if at < self.tape.end() || self.wind() {
                let mut frame = [0.0f32; 32];
                frame[..channels].copy_from_slice(self.tape.frame(at));
                self.head = (at + 1) as f64;
                self.fade_gain = if playing {
                    (self.fade_gain + self.fade_step).min(1.0)
                } else {
                    (self.fade_gain - self.fade_step).max(0.0)
                };
                let g = gain * self.fade_gain;
                self.write(&mut out[produced * out_ch..(produced + 1) * out_ch], &frame, g);
                produced += 1;
                self.ended_notified = false;
                continue;
            }

            if self.current_finished.load(Ordering::Acquire) {
                if let Some(p) = self.pending.take() {
                    // True gapless handoff — sample-accurate, no fade.
                    self.current_consumer = p.consumer;
                    self.current_finished = p.finished;
                    self.start_at(p.initial_frame_index);
                    self.ended_notified = false;
                    self.stats.handoffs.fetch_add(1, Ordering::Relaxed);
                    if p.emit_track_changed {
                        let _ = self.events_tx.try_send(RenderEvent::AdvancedTo(p.path));
                    }
                    continue;
                }
                if !self.ended_notified {
                    let _ = self.events_tx.try_send(RenderEvent::Ended);
                    self.ended_notified = true;
                }
            } else if playing {
                underrun = true;
                self.primed = false;
            }
            break;
        }

        for i in produced * out_ch..out.len() {
            out[i] = 0.0;
        }
        underrun
    }
}

// ---------------------------------------------------------------------------
// Control thread
// ---------------------------------------------------------------------------

/// One open output stream, shared by however many consecutive same-format
/// tracks pass through it via gapless handoffs.
struct Session {
    stream: Stream,
    /// Set by the stream when it has stopped for good.
    stream_lost: Arc<AtomicBool>,
    /// The stream is stopped while paused (see `Stream::SUSPENDS`).
    suspended: bool,
    /// Frames between the render callback and the ear, eased.
    latency: f64,
    /// Source (file) rate — what gapless compatibility is judged on.
    rate: u32,
    /// Device rate — what the playhead counts in.
    out_rate: u32,
    channels: u16,
    tier: FidelityTier,
    output: OutputInfo,
    source: SourceInfo,
    is_playing: Arc<AtomicBool>,
    volume_gain: Arc<AtomicU32>,
    frame_index: Arc<AtomicU64>,
    render_stats: Arc<RenderStats>,
    next_tx: Sender<PendingNext>,
    jog: Arc<JogState>,
    pieces_tx: Sender<Piece>,
    /// The analysis of pieces fetched while turning back.
    earlier: Vec<Arc<SharedAnalyzerOutput>>,
    events_rx: Receiver<RenderEvent>,
    current_analyzer: Arc<SharedAnalyzerOutput>,
    current_decode: Arc<DecodeStats>,
    /// Signaled when a decode thread's Consumer has been superseded, so it
    /// stops instead of spinning in push_samples' retry loop.
    active_decode_cancel: Arc<AtomicBool>,
    pending_decode_cancel: Option<Arc<AtomicBool>>,
}

struct PendingTrack {
    analyzer: Arc<SharedAnalyzerOutput>,
    decode: Arc<DecodeStats>,
    source: SourceInfo,
}

/// BS.1770 / EBU R128 bookkeeping over what has actually been played.
struct LoudnessTracker {
    /// Mean K-weighted square of the 400ms block ending at each hop.
    blocks: Vec<f32>,
    /// Same, 3s windows.
    short_terms: Vec<f32>,
    last_idx: Option<usize>,
    /// Hops played, whether or not they completed a block.
    hops: u64,
    max_peak: [f32; 2],
    max_true_peak: [f32; 2],
    clips: u64,
    momentary: f32,
    short_term: f32,
}

fn lufs(mean_square: f32) -> f32 {
    if mean_square <= 0.0 {
        f32::NEG_INFINITY
    } else {
        -0.691 + 10.0 * mean_square.log10()
    }
}

fn db(linear: f32) -> f32 {
    if linear <= 0.0 {
        f32::NEG_INFINITY
    } else {
        20.0 * linear.log10()
    }
}

impl LoudnessTracker {
    fn new() -> Self {
        Self {
            blocks: Vec::new(),
            short_terms: Vec::new(),
            last_idx: None,
            hops: 0,
            max_peak: [0.0; 2],
            max_true_peak: [0.0; 2],
            clips: 0,
            momentary: 0.0,
            short_term: 0.0,
        }
    }

    /// Advances to hop `idx`, consuming every hop since the last call.
    fn advance(&mut self, frames: &[HopFrame], idx: usize, hop_secs: f64) {
        let m_len = ((0.4 / hop_secs).round() as usize).max(1);
        let s_len = ((3.0 / hop_secs).round() as usize).max(1);
        let start = match self.last_idx {
            Some(last) if idx > last && idx - last < 400 => last + 1,
            Some(last) if idx == last => return,
            _ => idx, // first call, backwards seek or big jump: don't fill the gap
        };
        let mean = |end: usize, len: usize| -> f32 {
            let lo = (end + 1).saturating_sub(len);
            let hi = (end + 1).min(frames.len());
            if hi <= lo {
                return 0.0;
            }
            frames[lo..hi].iter().map(|f| f.kms).sum::<f32>() / (hi - lo) as f32
        };
        for k in start..=idx.min(frames.len().saturating_sub(1)) {
            let f = &frames[k];
            self.max_peak[0] = self.max_peak[0].max(f.peak[0]);
            self.max_peak[1] = self.max_peak[1].max(f.peak[1]);
            self.max_true_peak[0] = self.max_true_peak[0].max(f.true_peak[0]);
            self.max_true_peak[1] = self.max_true_peak[1].max(f.true_peak[1]);
            self.hops += 1;
            self.clips += f.clips as u64;
            self.momentary = mean(k, m_len);
            self.short_term = mean(k, s_len);
            // Only whole windows count toward the integrated figures, the
            // range and the maxima; the live readings may use what there is.
            if k + 1 >= m_len {
                self.blocks.push(self.momentary);
            }
            if k + 1 >= s_len {
                self.short_terms.push(self.short_term);
            }
        }
        self.last_idx = Some(idx);
    }

    /// Two-stage gated integrated loudness (abs -70 LUFS, rel -10 LU).
    fn integrated(&self) -> f32 {
        gated_mean_lufs(&self.blocks, -10.0)
    }

    /// EBU Tech 3342 loudness range from the short-term series.
    fn range(&self) -> f32 {
        let abs: Vec<f32> = self
            .short_terms
            .iter()
            .copied()
            .filter(|&e| lufs(e) > -70.0)
            .collect();
        if abs.len() < 2 {
            return 0.0;
        }
        let rel_gate = lufs(abs.iter().sum::<f32>() / abs.len() as f32) - 20.0;
        let mut vals: Vec<f32> = abs.iter().map(|&e| lufs(e)).filter(|&l| l > rel_gate).collect();
        if vals.len() < 2 {
            return 0.0;
        }
        vals.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        let pick = |p: f32| vals[((vals.len() - 1) as f32 * p).round() as usize];
        pick(0.95) - pick(0.10)
    }
}

fn gated_mean_lufs(blocks: &[f32], rel_lu: f32) -> f32 {
    let abs: Vec<f32> = blocks.iter().copied().filter(|&e| lufs(e) > -70.0).collect();
    if abs.is_empty() {
        return f32::NEG_INFINITY;
    }
    let rel_gate = lufs(abs.iter().sum::<f32>() / abs.len() as f32) + rel_lu;
    let gated: Vec<f32> = abs.into_iter().filter(|&e| lufs(e) > rel_gate).collect();
    if gated.is_empty() {
        return f32::NEG_INFINITY;
    }
    lufs(gated.iter().sum::<f32>() / gated.len() as f32)
}

struct Control {
    session: Option<Session>,
    pending_reopen: Option<String>,
    pending_tracks: HashMap<String, PendingTrack>,
    queued_gapless: Option<String>,
    current_path_hint: Option<String>,
    on_track_changed: Box<dyn Fn(String) + Send>,
    on_error: Box<dyn Fn(String) + Send>,
    on_playback: Box<dyn Fn(Playback) + Send>,
    /// Path and playing as last reported to `on_playback`.
    reported: Option<(String, bool)>,
    /// Report again although neither changed: the position jumped.
    jumped: bool,
    paused_at: Option<Instant>,
    /// When the hand on the track last said so; None when there is none.
    jogged_at: Option<Instant>,
    /// Play order, set by the frontend.
    queue: Vec<String>,
    shared: Arc<SharedState>,
    volume: f32,
    loudness: LoudnessTracker,
    last_error: Option<String>,
    last_tick: Instant,
    /// Playback ran out with nothing queued after it.
    ended: bool,
    output_device: Option<String>,
    /// The exclusive switch: take the card the desktop plays through.
    exclusive: bool,
    /// Why the last open didn't end up exclusive although it was asked to.
    exclusive_problem: Option<String>,
    /// The card held away from the sound server while exclusive. Kept
    /// across tracks so the server doesn't grab it back between them.
    #[cfg(target_os = "linux")]
    reservation: Option<crate::reserve::Reservation>,
}

impl Control {
    fn new(
        on_track_changed: impl Fn(String) + Send + 'static,
        on_error: impl Fn(String) + Send + 'static,
        on_playback: impl Fn(Playback) + Send + 'static,
        shared: Arc<SharedState>,
    ) -> Self {
        Self {
            session: None,
            pending_reopen: None,
            pending_tracks: HashMap::new(),
            queued_gapless: None,
            current_path_hint: None,
            on_track_changed: Box::new(on_track_changed),
            on_error: Box::new(on_error),
            on_playback: Box::new(on_playback),
            reported: None,
            jumped: false,
            paused_at: None,
            jogged_at: None,
            queue: Vec::new(),
            shared,
            volume: 1.0,
            loudness: LoudnessTracker::new(),
            last_error: None,
            last_tick: Instant::now(),
            ended: false,
            output_device: None,
            exclusive: false,
            exclusive_problem: None,
            #[cfg(target_os = "linux")]
            reservation: None,
        }
    }

    fn set_state(&self, state: TrackState) {
        *self.shared.state.lock().unwrap() = state;
    }

    fn handle(&mut self, cmd: AudioCommand) {
        match cmd {
            AudioCommand::Load(path) => {
                self.load(path);
                self.queue_following();
            }
            AudioCommand::QueueNext(path) => {
                self.queue_next(path);
            }
            AudioCommand::SetQueue(paths) => {
                self.queue = paths;
                if self.queued_gapless.is_none() && self.pending_reopen.is_none() {
                    self.queue_following();
                }
            }
            AudioCommand::Step(by) => self.step(by),
            AudioCommand::TogglePause => {
                let playing = self.session.as_ref().is_some_and(|s| s.is_playing.load(Ordering::Acquire));
                self.set_playing(!playing);
            }
            AudioCommand::Play => {
                // Played out with nothing after it: start the track again.
                match self.current_path_hint.clone() {
                    Some(path) if self.ended => {
                        self.load(path);
                        self.queue_following();
                    }
                    _ => self.set_playing(true),
                }
            }
            AudioCommand::Pause => self.set_playing(false),
            AudioCommand::Wake => {}
            AudioCommand::Seek(seconds) => self.seek(seconds),
            AudioCommand::Jog(rate) => self.jog(rate),
            AudioCommand::SetVolume(v) => self.set_volume(v),
            AudioCommand::SetOutputDevice(name) => self.set_output_device(name),
            AudioCommand::SetExclusive(on) => self.set_exclusive(on),
        }
    }

    /// How long to wait for a command before the next tick.
    fn wait(&self) -> Duration {
        let settling = self.jogged_at.is_some() || self.paused_at.is_some_and(|t| t.elapsed() < SUSPEND_AFTER * 2);
        let playing = self.session.as_ref().is_some_and(|s| s.is_playing.load(Ordering::Relaxed)) && !self.ended;
        Duration::from_millis(if self.shared.watched() || settling {
            TICK_MS
        } else if playing {
            UNWATCHED_TICK_MS
        } else {
            RESTING_TICK_MS
        })
    }

    /// The tracks after (or, going backward, before) the current one in the
    /// queue, nearest first.
    fn neighbors(&self, forward: bool) -> Vec<String> {
        let at = self.current_path_hint.as_ref().and_then(|c| self.queue.iter().position(|p| p == c));
        match at {
            Some(i) if forward => self.queue[i + 1..].iter().take(MAX_SKIPS).cloned().collect(),
            Some(i) => self.queue[..i].iter().rev().take(MAX_SKIPS).cloned().collect(),
            None => Vec::new(),
        }
    }

    /// Readies the next track in the queue, passing over any that won't open.
    fn queue_following(&mut self) {
        // After the last track the render thread would take a queued one as
        // the next to play, at once.
        if self.session.is_none() || self.ended {
            return;
        }
        for path in self.neighbors(true) {
            if self.queue_next(path) {
                break;
            }
        }
    }

    fn step(&mut self, by: i32) {
        if by < 0 && self.heard_secs() > 3.0 {
            self.seek(0.0);
            return;
        }
        for path in self.neighbors(by > 0) {
            self.load(path.clone());
            if self.current_path_hint.as_deref() == Some(path.as_str()) {
                self.queue_following();
                (self.on_track_changed)(path);
                return;
            }
        }
        if by < 0 {
            self.seek(0.0);
        }
    }

    /// The playhead as it's heard: what has been rendered, less what is
    /// still on its way through the system's buffers.
    fn heard_secs(&self) -> f64 {
        self.session.as_ref().map_or(0.0, |s| {
            let frames = s.frame_index.load(Ordering::Acquire) as f64;
            let latency = if self.ended { 0.0 } else { s.latency };
            (frames - latency).max(0.0) / s.out_rate.max(1) as f64
        })
    }

    fn set_output_device(&mut self, name: Option<String>) {
        if self.output_device == name {
            return;
        }
        self.output_device = name;
        self.reopen_current();
    }

    fn set_exclusive(&mut self, on: bool) {
        if self.exclusive == on {
            return;
        }
        self.exclusive = on;
        self.exclusive_problem = None;
        if self.session.is_none() || self.ended {
            self.release_card();
        }
        self.reopen_current();
    }

    /// Reopens the current track with the current output settings, at the
    /// same position and play/pause state, keeping whatever was queued.
    fn reopen_current(&mut self) {
        let (Some(path), Some(s)) = (self.current_path_hint.clone(), self.session.as_ref()) else {
            return;
        };
        if self.ended {
            return;
        }
        let position = s.frame_index.load(Ordering::Acquire) as f64 / s.out_rate.max(1) as f64;
        let was_playing = s.is_playing.load(Ordering::Acquire);
        let next = self.queued_gapless.clone().or_else(|| self.pending_reopen.clone());

        self.load(path.clone());
        let Some(s) = self.session.as_ref() else { return };
        if self.current_path_hint.as_deref() != Some(path.as_str()) {
            return;
        }
        if !was_playing {
            s.is_playing.store(false, Ordering::Release);
            self.paused_at = Some(Instant::now());
        }
        if position > 0.25 {
            self.seek(position);
        }
        if let Some(next) = next {
            self.queue_next(next);
        }
    }

    fn set_volume(&mut self, v: f32) {
        self.volume = v.clamp(0.0, 1.0);
        if let Some(s) = self.session.as_ref() {
            s.volume_gain.store(self.volume.to_bits(), Ordering::Relaxed);
        }
    }

    fn load(&mut self, path: String) {
        self.set_state(TrackState::Loading);
        // A raw card can't be opened twice, so build-first-then-swap would
        // always fall back to shared when the new session wants the card.
        // That includes a shared route that bypasses the sound server (ALSA
        // dmix on the same card), which holds the card too. Close first.
        let holds_card = self.session.as_ref().is_some_and(|s| s.output.tier == "exclusive");
        let wants_card = self.exclusive && exclusive_supported();
        if holds_card || wants_card {
            if let Some(old) = self.session.take() {
                old.active_decode_cancel.store(true, Ordering::Relaxed);
                if let Some(pc) = &old.pending_decode_cancel {
                    pc.store(true, Ordering::Relaxed);
                }
            }
        }
        match self.build_session(&path) {
            Ok(session) => {
                // Build first, swap second: a failed reopen leaves whatever
                // was already playing untouched instead of going silent.
                if let Some(old) = self.session.take() {
                    old.active_decode_cancel.store(true, Ordering::Relaxed);
                    if let Some(pc) = old.pending_decode_cancel {
                        pc.store(true, Ordering::Relaxed);
                    }
                }
                self.pending_reopen = None;
                self.queued_gapless = None;
                self.pending_tracks.clear();
                *self.shared.tier.lock().unwrap() = Some(session.tier);
                self.session = Some(session);
                self.loudness = LoudnessTracker::new();
                self.last_error = None;
                self.ended = false;
                self.paused_at = None;
                self.jumped = true;
                self.set_state(TrackState::Playing);
            }
            Err(e) => {
                let msg = format!("Couldn't play {path}: {e}");
                self.last_error = Some(msg.clone());
                self.set_state(TrackState::Error(TrackError::DecodeError(e.to_string())));
                (self.on_error)(msg);
            }
        }
    }

    /// False when the file can't be opened.
    fn queue_next(&mut self, path: String) -> bool {
        let Some(session) = self.session.as_mut() else {
            self.load(path);
            return true;
        };

        let decoder = match TrackDecoder::open(&path) {
            Ok(d) => d,
            Err(e) => {
                crate::log!("failed to open {path} for queueing: {e}");
                return false;
            }
        };

        if decoder.sample_rate == session.rate && decoder.channels == session.channels {
            self.pending_reopen = None;
            if let Some(old_cancel) = session.pending_decode_cancel.take() {
                old_cancel.store(true, Ordering::Relaxed);
            }

            let source = SourceInfo::from_decoder(&path, &decoder);
            let capacity =
                ((RING_SECONDS * session.out_rate as f64 * decoder.channels as f64) as usize).max(1);
            let (producer, consumer) = RingBuffer::<f32>::new(capacity);
            let finished = Arc::new(AtomicBool::new(false));
            let cancel = Arc::new(AtomicBool::new(false));
            let analyzer = Arc::new(SharedAnalyzerOutput::new(
                HOP as f64 / decoder.sample_rate.max(1) as f64,
                0.0,
            ));
            let decode = DecodeStats::new();
            self.pending_tracks.insert(
                path.clone(),
                PendingTrack {
                    analyzer: analyzer.clone(),
                    decode: decode.clone(),
                    source,
                },
            );

            spawn_decode_thread(decoder, producer, finished.clone(), analyzer, decode, cancel.clone(), session.out_rate);
            session.pending_decode_cancel = Some(cancel);
            self.queued_gapless = Some(path.clone());

            let _ = session.next_tx.send(PendingNext {
                consumer,
                finished,
                path,
                immediate: false,
                initial_frame_index: 0,
                emit_track_changed: true,
            });
        } else {
            // Format differs — a sample-accurate swap would need a device
            // reopen. Remember it; tick() reopens once the current track
            // actually ends. (Known gap: an already-stashed compatible
            // pending track isn't retracted here.)
            self.pending_reopen = Some(path);
        }
        true
    }

    fn set_playing(&mut self, playing: bool) {
        let Some(session) = self.session.as_mut() else { return };
        if session.is_playing.swap(playing, Ordering::AcqRel) == playing {
            return;
        }
        self.paused_at = (!playing).then(Instant::now);
        if playing && session.suspended {
            session.suspended = false;
            session.stream.resume();
        }
    }

    /// Takes hold of the track, turns it, or lets it go.
    fn jog(&mut self, rate: Option<f32>) {
        let Some(rate) = rate.filter(|r| r.is_finite()) else {
            self.release_jog();
            return;
        };
        let Some(session) = self.session.as_mut() else { return };
        session.jog.rate.store(rate.clamp(-MAX_JOG, MAX_JOG).to_bits(), Ordering::Release);
        if session.suspended {
            session.suspended = false;
            session.stream.resume();
        }
        self.jogged_at = Some(Instant::now());
        if self.ended {
            // Turned back from the end: there's a track again.
            self.ended = false;
            self.set_state(TrackState::Playing);
            self.queue_following();
        }
    }

    fn release_jog(&mut self) {
        if self.jogged_at.take().is_none() {
            return;
        }
        let Some(session) = self.session.as_ref() else { return };
        session.jog.rate.store(f32::NAN.to_bits(), Ordering::Release);
        let playing = session.is_playing.load(Ordering::Acquire);
        self.paused_at = (!playing).then(Instant::now);
        self.jumped = true;
        if session.jog.past.load(Ordering::Acquire) {
            let at = session.frame_index.load(Ordering::Acquire) as f64 / session.out_rate.max(1) as f64;
            self.seek(at);
        }
    }

    /// While the track is turned back, decodes what came before the oldest
    /// sound at hand, so there is something to hear.
    fn tend_jog(&mut self) {
        let Some(at) = self.jogged_at else { return };
        if at.elapsed() > JOG_TIMEOUT {
            self.release_jog();
            return;
        }
        let Some(path) = self.current_path_hint.clone() else { return };
        let Some(s) = self.session.as_mut() else { return };
        let rate = s.out_rate.max(1) as f64;
        let oldest = s.jog.oldest.load(Ordering::Acquire);
        let head = s.frame_index.load(Ordering::Acquire);
        let near = (head as f64) < oldest as f64 + PIECE_AHEAD_SECS * rate;
        if oldest == 0 || !near || s.earlier.len() >= MAX_PIECES || s.jog.fetching.swap(true, Ordering::AcqRel) {
            return;
        }
        let from = oldest.saturating_sub((PIECE_SECS * rate) as u64);
        let analyzer = Arc::new(SharedAnalyzerOutput::new(s.current_analyzer.hop_secs, from as f64 / rate));
        s.earlier.push(analyzer.clone());
        let (tx, out_rate) = (s.pieces_tx.clone(), s.out_rate);
        // Should it fail, `fetching` stays set and it isn't tried again.
        thread::spawn(move || match decode_piece(&path, from, oldest, out_rate, &analyzer) {
            Ok(piece) => {
                let _ = tx.send(piece);
            }
            Err(e) => crate::log!("couldn't decode earlier sound of {path}: {e}"),
        });
    }

    fn seek(&mut self, seconds: f64) {
        let Some(session) = self.session.as_mut() else { return };
        let Some(current_path) = self.current_path_hint.clone() else { return };

        let mut decoder = match TrackDecoder::open(&current_path) {
            Ok(d) => d,
            Err(e) => {
                crate::log!("failed to reopen {current_path} for seek: {e}");
                return;
            }
        };
        if let Err(e) = decoder.seek(seconds) {
            crate::log!("seek failed: {e}");
            return;
        }

        session.active_decode_cancel.store(true, Ordering::Relaxed);
        self.ended = false;

        let capacity =
            ((RING_SECONDS * session.out_rate as f64 * decoder.channels as f64) as usize).max(1);
        let (producer, consumer) = RingBuffer::<f32>::new(capacity);
        let finished = Arc::new(AtomicBool::new(false));
        let cancel = Arc::new(AtomicBool::new(false));
        let hop_secs = HOP as f64 / decoder.sample_rate.max(1) as f64;
        // start_secs = seek target, so playhead lookups stay aligned after
        // the seek (frame 0 of this analyzer is the seek point, not 0:00).
        let analyzer = Arc::new(SharedAnalyzerOutput::new(hop_secs, seconds.max(0.0)));
        let decode = DecodeStats::new();
        session.current_analyzer = analyzer.clone();
        session.current_decode = decode.clone();
        session.active_decode_cancel = cancel.clone();
        session.earlier.clear();
        session.jog.fetching.store(false, Ordering::Release);

        spawn_decode_thread(decoder, producer, finished.clone(), analyzer, decode, cancel, session.out_rate);

        let initial_frame_index = (seconds.max(0.0) * session.out_rate as f64) as u64;
        // A stopped stream renders nothing, so the swap waits for it to
        // start; the playhead shouldn't. It's stopped while playing only
        // when the track had ended, and then the seek carries on from it.
        if session.suspended {
            session.frame_index.store(initial_frame_index, Ordering::Release);
            if session.is_playing.load(Ordering::Acquire) {
                session.suspended = false;
                session.stream.resume();
            }
        }
        self.jumped = true;
        let _ = session.next_tx.send(PendingNext {
            consumer,
            finished,
            path: current_path,
            immediate: true,
            initial_frame_index,
            emit_track_changed: false,
        });
    }

    fn tick_if_due(&mut self) {
        if let Some(reply) = self.shared.diagnostics_request.lock().unwrap().take() {
            let _ = reply.try_send(self.diagnostics());
        }
        if self.last_tick.elapsed() >= Duration::from_millis(TICK_MS) {
            self.last_tick = Instant::now();
            self.tick();
        }
    }

    /// Follows the stream itself: reopens one that was lost, stops one that
    /// has been paused, and keeps the latency figure current.
    fn tend_stream(&mut self) {
        let Some(s) = self.session.as_mut() else { return };
        if s.stream_lost.swap(false, Ordering::AcqRel) {
            if !self.ended {
                self.reopen_current();
            }
            return;
        }
        let playing = s.is_playing.load(Ordering::Acquire) && !self.ended;
        let drained = SUSPEND_AFTER + Duration::from_secs_f64(s.latency / s.out_rate.max(1) as f64);
        if Stream::SUSPENDS && !s.suspended && !playing && self.jogged_at.is_none() && !s.jog.moving.load(Ordering::Acquire) && self.paused_at.is_some_and(|t| t.elapsed() > drained) {
            s.suspended = true;
            s.stream.suspend();
        }
        if playing && !s.suspended {
            if let Some(l) = s.stream.latency_frames() {
                // A first reading is taken whole, later ones smooth its jitter.
                s.latency += (l - s.latency) * if s.latency == 0.0 { 1.0 } else { 0.05 };
            }
        }
    }

    fn report_playback(&mut self) {
        let Some(s) = self.session.as_ref() else { return };
        let playing = s.is_playing.load(Ordering::Acquire) && !self.ended;
        let now = (s.source.path.clone(), playing);
        if !self.jumped && self.reported.as_ref() == Some(&now) {
            return;
        }
        self.jumped = false;
        *self.shared.now_playing.lock().unwrap() = Some(now.0.clone());
        (self.on_playback)(Playback {
            path: now.0.clone(),
            playing,
            position_secs: self.heard_secs(),
            duration_secs: s.source.duration_secs,
        });
        self.reported = Some(now);
    }

    fn tick(&mut self) {
        self.tend_stream();
        self.tend_jog();
        self.advance();
        self.report_playback();
        self.publish();
    }

    /// Acts on what the render thread reported: a handoff, or the end.
    fn advance(&mut self) {
        let mut just_advanced_to: Option<String> = None;
        let mut just_ended = false;

        if let Some(session) = self.session.as_ref() {
            while let Ok(event) = session.events_rx.try_recv() {
                match event {
                    RenderEvent::AdvancedTo(path) => just_advanced_to = Some(path),
                    RenderEvent::Ended => just_ended = true,
                    RenderEvent::Spent(_) => {}
                }
            }
        }

        if let Some(path) = just_advanced_to {
            if let Some(next) = self.pending_tracks.remove(&path) {
                if let Some(session) = self.session.as_mut() {
                    session.current_analyzer = next.analyzer;
                    session.current_decode = next.decode;
                    session.source = next.source;
                    session.earlier.clear();
                    session.jog.fetching.store(false, Ordering::Release);
                    // The pending decode is now the active one.
                    if let Some(c) = session.pending_decode_cancel.take() {
                        session.active_decode_cancel = c;
                    }
                }
            }
            self.queued_gapless = None;
            self.loudness = LoudnessTracker::new();
            self.ended = false;
            self.current_path_hint = Some(path.clone());
            self.set_state(TrackState::Playing);
            self.queue_following();
            (self.on_track_changed)(path);
        }

        if just_ended {
            self.set_state(TrackState::Draining);
            self.ended = self.pending_reopen.is_none();
            if self.ended {
                self.paused_at = Some(Instant::now());
            }
            if let Some(path) = self.pending_reopen.take() {
                self.load(path.clone());
                if self.session.as_ref().map(|s| s.source.path == path).unwrap_or(false) {
                    self.queue_following();
                    (self.on_track_changed)(path);
                }
            }
        }
    }

    /// Publishes this tick's snapshot for the frontend.
    fn publish(&mut self) {
        let position_secs = self.heard_secs();

        let Some(session) = self.session.as_ref() else {
            *self.shared.frame.lock().unwrap() = FrameSnapshot::silent(false, 0.0, 0.0);
            return;
        };

        let playing = session.is_playing.load(Ordering::Acquire) && !self.ended;
        let duration = session.source.duration_secs as f32;

        // Turned by hand, a paused track sounds too.
        let turning = session.jog.moving.load(Ordering::Acquire);
        if !playing && !turning {
            *self.shared.frame.lock().unwrap() =
                FrameSnapshot::silent(false, position_secs as f32, duration);
            return;
        }

        let current = &session.current_analyzer;
        let holds = |a: &&Arc<SharedAnalyzerOutput>| a.index_at(position_secs).is_some_and(|i| i < a.frames.lock().unwrap().len());
        let analyzer = if position_secs >= current.start_secs { current } else { session.earlier.iter().find(holds).unwrap_or(current) };
        let hop_frames = analyzer.frames.lock().unwrap();
        let snapshot = match analyzer.index_at(position_secs) {
            Some(idx) if idx < hop_frames.len() => {
                // Only what plays by itself counts toward the track's loudness.
                if !turning {
                    self.loudness.advance(&hop_frames, idx, analyzer.hop_secs);
                }
                let f = &hop_frames[idx];
                let span = HopRing::span(analyzer.hop_secs);
                // As far back as the track can be turned.
                let kept = (TAPE_SECS / analyzer.hop_secs) as usize;
                let mut waves = analyzer.waves.lock().unwrap();
                waves.drop_before((idx + 1).saturating_sub(span + kept));
                let wave = if self.shared.wave_wanted.load(Ordering::Relaxed) {
                    crate::scan::base64_encode(&waves.ending_at(idx, span))
                } else {
                    String::new()
                };
                drop(waves);
                let hold = ((EVENT_HOLD_SECS / analyzer.hop_secs).round() as usize).max(2);
                let mut beats = analyzer.beats.lock().unwrap();
                beats.drop_before((idx + 1).saturating_sub(hold + kept));
                let events = Events::at(&hop_frames, &beats, idx, hold);
                // Not judged yet means no beat, never the last one known.
                let beat = beats.get(idx).copied().unwrap_or_default();
                drop(beats);
                FrameSnapshot {
                    playing,
                    position_secs: position_secs as f32,
                    duration_secs: duration,
                    bands: f.bands,
                    hits: events.hits,
                    impact: events.impact,
                    change: f.change,
                    tempo_bpm: beat.bpm,
                    beat_confidence: beat.confidence,
                    beat_phase: beat.phase,
                    beat_locked: beat.locked,
                    beat: events.beat,
                    spectrum: f.spectrum.to_vec(),
                    onsets: events.onsets.to_vec(),
                    peak: f.peak,
                    rms: f.rms,
                    correlation: f.corr,
                    momentary_lufs: lufs(self.loudness.momentary),
                    short_term_lufs: lufs(self.loudness.short_term),
                    wave,
                    wave_secs: (span as f64 * analyzer.hop_secs) as f32,
                }
            }
            _ => FrameSnapshot::silent(playing, position_secs as f32, duration),
        };
        drop(hop_frames);
        *self.shared.frame.lock().unwrap() = snapshot;
    }

    fn diagnostics(&self) -> Diagnostics {
        let state = match &*self.shared.state.lock().unwrap() {
            TrackState::Idle => "idle",
            TrackState::Loading => "loading",
            TrackState::Draining => "ended",
            TrackState::Error(_) => "error",
            TrackState::Playing => match self.session.as_ref() {
                Some(s) if !s.is_playing.load(Ordering::Relaxed) => "paused",
                _ => "playing",
            },
        }
        .to_string();

        let lt = &self.loudness;
        let integrated = lt.integrated();
        let peak_db = [db(lt.max_peak[0]), db(lt.max_peak[1])];
        let true_peak_db = [db(lt.max_true_peak[0]), db(lt.max_true_peak[1])];
        let loudness = LoudnessInfo {
            momentary_lufs: lufs(lt.momentary),
            short_term_lufs: lufs(lt.short_term),
            integrated_lufs: integrated,
            loudness_range_lu: lt.range(),
            max_momentary_lufs: lt.blocks.iter().copied().fold(f32::NEG_INFINITY, |a, e| a.max(lufs(e))),
            max_short_term_lufs: lt
                .short_terms
                .iter()
                .copied()
                .fold(f32::NEG_INFINITY, |a, e| a.max(lufs(e))),
            sample_peak_dbfs: peak_db,
            true_peak_dbtp: true_peak_db,
            plr_db: true_peak_db[0].max(true_peak_db[1]) - integrated,
            clipped_samples: lt.clips,
            measured_secs: self
                .session
                .as_ref()
                .map(|s| lt.hops as f64 * s.current_analyzer.hop_secs)
                .unwrap_or(0.0),
        };

        let (next_mode, next_path) = if let Some(p) = &self.queued_gapless {
            ("gapless", Some(p.clone()))
        } else if let Some(p) = &self.pending_reopen {
            ("reopen", Some(p.clone()))
        } else {
            ("none", None)
        };

        let Some(s) = self.session.as_ref() else {
            return Diagnostics {
                state,
                error: self.last_error.clone(),
                volume: self.volume,
            output_choice: self.output_device.clone(),
                source: None,
                output: None,
                engine: EngineInfo {
                    ring_capacity_frames: 0,
                    ring_fill_frames: 0,
                    ring_seconds: RING_SECONDS,
                    callback_frames: 0,
                    callback_ms: 0.0,
                    callbacks: 0,
                    underruns: 0,
                    frames_rendered: 0,
                    decoded_frames: 0,
                    decode_realtime_factor: 0.0,
                    decode_finished: false,
                    decode_errors: 0,
                    next_mode: next_mode.into(),
                    next_path,
                    gapless_handoffs: 0,
                    tick_ms: TICK_MS,
                },
                loudness,
                analysis: analysis_info(0.0, 0.0, 0.0, 0.0),
                resampler: None,
                truncated: false,
                hardware: Vec::new(),
                bit_perfect: false,
                verdict: "none".into(),
                exclusive_requested: self.exclusive,
                exclusive_supported: exclusive_supported(),
                exclusive_problem: self.exclusive_problem.clone(),
                path_notes: vec!["Nothing is playing yet.".into()],
            };
        };

        let rs = &s.render_stats;
        let ch = s.channels.max(1) as u32;
        let callback_frames = rs.callback_frames.load(Ordering::Relaxed);
        let decoded = s.current_decode.decoded_frames.load(Ordering::Relaxed);
        let nanos = s.current_decode.decode_nanos.load(Ordering::Relaxed);
        let decode_rtf = if nanos > 0 {
            (decoded as f64 / s.rate.max(1) as f64) / (nanos as f64 / 1e9)
        } else {
            0.0
        };
        let position = s.frame_index.load(Ordering::Relaxed) as f64 / s.out_rate.max(1) as f64;
        let analyzed = s.current_analyzer.start_secs + s.current_analyzer.analyzed_secs();
        let judged = s.current_analyzer.start_secs + s.current_analyzer.beats_secs();

        // Two separate questions: does the engine hand over the decoded
        // samples untouched, and does anything after it (the system mixer)
        // get a chance to change them?
        let mut notes = Vec::new();
        let mut untouched = true;
        if s.output.sample_rate != s.source.sample_rate {
            untouched = false;
            notes.push(format!(
                "Resampled: the file is {} Hz but the device runs at {} Hz, so the engine converts the rate before output.",
                s.source.sample_rate, s.output.sample_rate
            ));
        }
        if s.output.channels != s.source.channels {
            untouched = false;
            notes.push(format!(
                "Channel mapping: {} source channel(s) mapped onto {} output channel(s).",
                s.source.channels, s.output.channels
            ));
        }
        if (self.volume - 1.0).abs() > f32::EPSILON {
            untouched = false;
            notes.push(format!(
                "Software volume at {:.0}% scales every sample. Set it to 100% and use your amplifier or DAC for level.",
                self.volume * 100.0
            ));
        }
        // Whatever the engine computed (a new rate, a new level) has more
        // bits than a 16-bit device takes, however short the file's words.
        let mut truncated = false;
        if let Some(loss) = word_length_loss(&s.source, s.output.bits) {
            untouched = false;
            truncated = true;
            notes.push(loss);
        } else if !untouched && s.output.bits < 24 {
            truncated = true;
            notes.push(format!("The result is truncated to {} bits without dither.", s.output.bits));
        }
        let over = db(self.loudness.max_peak[0].max(self.loudness.max_peak[1]) * self.volume);
        if over > 0.0 {
            if s.output.integer {
                untouched = false;
            }
            notes.push(format!(
                "Overs: decoded peaks have reached +{over:.1} dBFS, and {}. Volume a little below 100% gives them room.",
                if s.output.integer { "an integer output clips them at 0" } else { "whatever takes the float samples next will clip or limit them" }
            ));
        }

        let exclusive = matches!(s.tier, FidelityTier::ExclusiveBitPerfect { .. });
        let plug = exclusive && s.output.device.starts_with("plughw:");
        if plug {
            notes.insert(
                0,
                format!(
                    "Exclusive, through ALSA's converter: {} belongs to this app alone, but plughw: devices accept any format and convert it when the card can't take it. Pick the matching hw: device to rule that out.",
                    s.output.device
                ),
            );
        } else if exclusive {
            notes.insert(0, format!("Exclusive: {} belongs to this app alone, no mixer in the path.", s.output.device));
        } else {
            let FidelityTier::BestEffort { reason } = s.tier else { unreachable!() };
            let handoff = if untouched {
                "The engine hands the samples over untouched. "
            } else {
                ""
            };
            notes.insert(
                0,
                match reason {
                    FallbackReason::ExclusiveDenied => format!(
                        "Shared output: exclusive mode couldn't take the card ({}). {handoff}The system mixer passes them through unchanged only when its rate matches the file's and its volume is at 100%.",
                        self.exclusive_problem.as_deref().unwrap_or("it was busy")
                    ),
                    FallbackReason::SharedChosen => format!(
                        "Shared output: {handoff}The system mixer passes them through unchanged only when its rate matches the file's and its volume is at 100%, and it may mix in other apps. Turn on Exclusive mode under Output to take the card directly."
                    ),
                    FallbackReason::UnsupportedFormat => format!(
                        "Shared output: {handoff}Exclusive mode isn't available on this platform yet, so the system mixer has the final say."
                    ),
                },
            );
        }
        let bit_perfect = exclusive && untouched && !plug;
        let verdict = match (exclusive, untouched) {
            (true, true) if plug => "unverified",
            (true, true) => "bit_perfect",
            (false, true) => "shared",
            _ => "altered",
        };
        if bit_perfect {
            notes.push("Every sample value reaches the device's driver unaltered, at the file's own rate. The one exception is an 8 ms fade when playback starts, pauses or resumes.".into());
        }

        Diagnostics {
            state,
            error: self.last_error.clone(),
            volume: self.volume,
            output_choice: self.output_device.clone(),
            source: Some(s.source.clone()),
            output: Some(s.output.clone()),
            engine: EngineInfo {
                ring_capacity_frames: rs.ring_capacity_samples.load(Ordering::Relaxed) / ch,
                ring_fill_frames: rs.ring_fill_samples.load(Ordering::Relaxed) / ch,
                ring_seconds: RING_SECONDS,
                callback_frames,
                callback_ms: callback_frames as f64 * 1000.0 / s.output.sample_rate.max(1) as f64,
                callbacks: rs.callbacks.load(Ordering::Relaxed),
                underruns: rs.underruns.load(Ordering::Relaxed),
                frames_rendered: s.frame_index.load(Ordering::Relaxed),
                decoded_frames: decoded,
                decode_realtime_factor: decode_rtf,
                decode_finished: s.current_decode.finished.load(Ordering::Relaxed),
                decode_errors: s.current_decode.errors.load(Ordering::Relaxed),
                next_mode: next_mode.into(),
                next_path,
                gapless_handoffs: rs.handoffs.load(Ordering::Relaxed),
                tick_ms: TICK_MS,
            },
            loudness,
            analysis: analysis_info(s.current_analyzer.hop_secs, analyzed, analyzed - position, judged - position),
            resampler: s.output.resampled_from.map(|_| "FFT, synchronous ratio (rubato), 32-bit float".to_string()),
            truncated,
            hardware: Vec::new(),
            bit_perfect,
            verdict: verdict.into(),
            exclusive_requested: self.exclusive,
            exclusive_supported: exclusive_supported(),
            exclusive_problem: self.exclusive_problem.clone(),
            path_notes: notes,
        }
    }

    /// Picks and opens the output for a track: the raw card when exclusive
    /// playback is wanted and possible, the system mixer otherwise.
    fn open_output(&mut self, rate: u32, channels: u16, depth: SourceFormat) -> Result<NegotiatedOutput> {
        self.exclusive_problem = None;
        if self.exclusive && !exclusive_supported() {
            self.exclusive_problem = Some("Exclusive mode isn't available on this platform yet.".into());
        }
        let target = match exclusive_target(self.output_device.as_deref(), self.exclusive) {
            Ok(t) => t,
            Err(problem) => {
                self.exclusive_problem = Some(problem);
                None
            }
        };
        if let Some(name) = target {
            let reserve_problem = self.reserve_card(&name);
            if let Some(out) = open_exclusive(&name, rate, channels, depth) {
                return Ok(out);
            }
            // Give the card back so shared output can reach the speakers.
            self.release_card();
            self.exclusive_problem = Some(reserve_problem.unwrap_or_else(|| format!("{name} is in use or rejected every format")));
            return open_shared(rate, channels, self.output_device.as_deref(), FallbackReason::ExclusiveDenied);
        }
        self.release_card();
        let reason = if self.exclusive_problem.is_some() {
            FallbackReason::ExclusiveDenied
        } else {
            shared_reason()
        };
        open_shared(rate, channels, self.output_device.as_deref(), reason)
    }

    /// Asks the sound server to hand over the card behind `device`. Returns
    /// why that failed; opening is still attempted, since nothing may hold
    /// the card at all.
    #[cfg(target_os = "linux")]
    fn reserve_card(&mut self, device: &str) -> Option<String> {
        let Some(card) = crate::reserve::card_index(device) else {
            self.reservation = None;
            return Some(format!("couldn't find the card behind {device}"));
        };
        if self.reservation.as_ref().is_some_and(|r| r.card == card) {
            return None;
        }
        self.reservation = None;
        match crate::reserve::Reservation::acquire(card) {
            Ok(r) => {
                self.reservation = Some(r);
                None
            }
            Err(e) => {
                crate::log!("[audio] {e}");
                Some(e.to_string())
            }
        }
    }

    #[cfg(not(target_os = "linux"))]
    fn reserve_card(&mut self, _device: &str) -> Option<String> {
        None
    }

    /// Hands a reserved card back to the sound server.
    fn release_card(&mut self) {
        #[cfg(target_os = "linux")]
        {
            self.reservation = None;
        }
    }

    fn build_session(&mut self, path: &str) -> Result<Session> {
        let decoder = TrackDecoder::open(path)?;
        let rate = decoder.sample_rate;
        let channels = decoder.channels;
        let source = SourceInfo::from_decoder(path, &decoder);
        let negotiated = self.open_output(rate, channels, decoder.source_format)?;

        let out_rate = negotiated.sample_rate;
        let capacity = ((RING_SECONDS * out_rate as f64 * channels as f64) as usize).max(1);
        let (producer, consumer) = RingBuffer::<f32>::new(capacity);
        let finished = Arc::new(AtomicBool::new(false));
        let analyzer = Arc::new(SharedAnalyzerOutput::new(HOP as f64 / rate.max(1) as f64, 0.0));
        let decode = DecodeStats::new();

        let is_playing = Arc::new(AtomicBool::new(true));
        let volume_gain = Arc::new(AtomicU32::new(self.volume.to_bits()));
        let frame_index = Arc::new(AtomicU64::new(0));
        let render_stats = RenderStats::new(capacity);
        let active_decode_cancel = Arc::new(AtomicBool::new(false));
        let (next_tx, next_rx) = mpsc::channel::<PendingNext>();
        let (pieces_tx, pieces_rx) = mpsc::channel::<Piece>();
        let jog = JogState::new();
        let kept = ((TAPE_SECS * out_rate as f64) as usize).min(TAPE_SAMPLES / channels.max(1) as usize);
        let (events_tx, events_rx) = mpsc::sync_channel::<RenderEvent>(8);

        let out_channels = negotiated.channels;
        let format = negotiated.format;

        // was_playing starts false while is_playing starts true — the
        // mismatch makes the first render() call start the fade-in ramp.
        let mut render_ctx = RenderCtx {
            current_consumer: consumer,
            current_finished: finished.clone(),
            next_rx,
            pending: None,
            channels: channels as usize,
            out_channels: out_channels as usize,
            sample_rate: out_rate,
            is_playing: is_playing.clone(),
            volume_gain: volume_gain.clone(),
            frame_index: frame_index.clone(),
            events_tx,
            stats: render_stats.clone(),
            was_playing: false,
            fade_gain: 0.0,
            fade_step: 1.0 / (out_rate as f32 * FADE_MS / 1000.0).max(1.0),
            ended_notified: false,
            primed: false,
            tape: Tape::new(kept, channels as usize),
            pieces_rx,
            jog: jog.clone(),
            turning: false,
            head: 0.0,
            speed: 0.0,
            level: 0.0,
            beyond: 0.0,
            stuck: 0,
        };

        let stream_lost = Arc::new(AtomicBool::new(false));
        let stream = output::open(&negotiated, move |data| render_ctx.render(data), stream_lost.clone())?;

        let (tier_name, tier_detail) = match negotiated.tier {
            FidelityTier::ExclusiveBitPerfect { .. } => ("exclusive", "Exclusive: the card is this app's alone".to_string()),
            FidelityTier::BestEffort { reason } => (
                "shared",
                match reason {
                    FallbackReason::ExclusiveDenied => "Shared: exclusive mode couldn't take the card".to_string(),
                    FallbackReason::SharedChosen => "Shared: through the system mixer".to_string(),
                    FallbackReason::UnsupportedFormat => "Shared: exclusive mode unavailable here".to_string(),
                },
            ),
        };
        let output = OutputInfo {
            host: host_name(),
            device: negotiated.device_name,
            sample_rate: out_rate,
            channels: out_channels,
            sample_format: format.name().into(),
            bits: format.bits(),
            integer: format.is_integer(),
            tier: tier_name.into(),
            tier_detail,
            resampled_from: (out_rate != rate).then_some(rate),
        };

        self.pending_tracks.remove(path);
        self.current_path_hint = Some(path.to_string());

        spawn_decode_thread(
            decoder,
            producer,
            finished,
            analyzer.clone(),
            decode.clone(),
            active_decode_cancel.clone(),
            out_rate,
        );

        Ok(Session {
            stream,
            stream_lost,
            suspended: false,
            latency: 0.0,
            rate,
            out_rate,
            channels,
            tier: negotiated.tier,
            output,
            source,
            is_playing,
            volume_gain,
            frame_index,
            render_stats,
            next_tx,
            jog,
            pieces_tx,
            earlier: Vec::new(),
            events_rx,
            current_analyzer: analyzer,
            current_decode: decode,
            active_decode_cancel,
            pending_decode_cancel: None,
        })
    }
}

fn analysis_info(hop_secs: f64, analyzed_secs: f64, lead_secs: f64, beat_lead_secs: f64) -> AnalysisInfo {
    AnalysisInfo {
        fft_size: WINDOW,
        hop_size: HOP,
        hop_ms: hop_secs * 1000.0,
        window: "Hann".into(),
        spectrum_bands: SPECTRUM_BANDS,
        onset_bands: ONSET_BANDS,
        spectrum_floor_db: SPECTRUM_FLOOR_DB,
        analyzed_secs,
        analysis_lead_secs: lead_secs.max(0.0),
        beat_lead_secs: beat_lead_secs.max(0.0),
    }
}

fn spawn_decode_thread(
    mut decoder: TrackDecoder,
    mut producer: Producer<f32>,
    finished: Arc<AtomicBool>,
    analyzer_output: Arc<SharedAnalyzerOutput>,
    stats: Arc<DecodeStats>,
    cancel: Arc<AtomicBool>,
    out_rate: u32,
) {
    let sample_rate = decoder.sample_rate;
    let channels = decoder.channels;
    thread::spawn(move || {
        let mut analyzer = BandAnalyzer::new(sample_rate, channels);
        // Analysis always sees the source rate; only playback is converted.
        let mut resampler = if out_rate != sample_rate {
            match Resampler::new(sample_rate, out_rate, channels) {
                Ok(r) => Some(r),
                Err(e) => {
                    crate::log!("[audio] {e}; playing unconverted");
                    None
                }
            }
        } else {
            None
        };
        let ch = channels.max(1) as u64;
        loop {
            if cancel.load(Ordering::Relaxed) {
                return; // superseded — stop, don't set `finished`
            }
            let t0 = Instant::now();
            match decoder.next_chunk() {
                Ok(Some(chunk)) => {
                    analyzer.push(&chunk);
                    analyzer_output.take(&mut analyzer);
                    stats.errors.store(decoder.bad_packets, Ordering::Relaxed);
                    stats
                        .decode_nanos
                        .fetch_add(t0.elapsed().as_nanos() as u64, Ordering::Relaxed);
                    stats
                        .decoded_frames
                        .fetch_add(chunk.len() as u64 / ch, Ordering::Relaxed);
                    let out = match resampler.as_mut() {
                        Some(r) => r.process(&chunk),
                        None => chunk,
                    };
                    if !push_samples(&mut producer, &out, &cancel) {
                        return;
                    }
                }
                Ok(None) => {
                    // The last seconds are still waiting for what follows.
                    analyzer.finish();
                    analyzer_output.take(&mut analyzer);
                    if let Some(r) = resampler.as_mut() {
                        if !push_samples(&mut producer, &r.flush(), &cancel) {
                            return;
                        }
                    }
                    finished.store(true, Ordering::Release);
                    stats.finished.store(true, Ordering::Relaxed);
                    break;
                }
                Err(e) => {
                    crate::log!("decode error: {e}");
                    analyzer.finish();
                    analyzer_output.take(&mut analyzer);
                    stats.errors.fetch_add(1, Ordering::Relaxed);
                    finished.store(true, Ordering::Release);
                    stats.finished.store(true, Ordering::Relaxed);
                    break;
                }
            }
        }
    });
}

/// Frames `from..to` of a track, counted at the output's rate, and their
/// analysis.
fn decode_piece(path: &str, from: u64, to: u64, out_rate: u32, analysis: &SharedAnalyzerOutput) -> Result<Piece> {
    let mut decoder = TrackDecoder::open(path)?;
    decoder.seek(from as f64 / out_rate.max(1) as f64)?;
    let channels = decoder.channels;
    let want = (to - from) as usize * channels.max(1) as usize;
    let mut analyzer = BandAnalyzer::new(decoder.sample_rate, channels);
    let mut resampler = match out_rate != decoder.sample_rate {
        true => Some(Resampler::new(decoder.sample_rate, out_rate, channels)?),
        false => None,
    };
    let mut samples = Vec::with_capacity(want);
    while samples.len() < want {
        let Some(chunk) = decoder.next_chunk()? else { break };
        analyzer.push(&chunk);
        match resampler.as_mut() {
            Some(r) => samples.extend(r.process(&chunk)),
            None => samples.extend(chunk),
        }
    }
    // It has to end exactly where the sound that is there begins.
    samples.resize(want, 0.0);
    analyzer.finish();
    analysis.take(&mut analyzer);
    Ok(Piece { from, samples })
}

/// Backpressure: sleeps on this decode thread (never the render thread)
/// while the ring is full. Returns `false` if canceled partway through.
fn push_samples(producer: &mut Producer<f32>, samples: &[f32], cancel: &Arc<AtomicBool>) -> bool {
    let mut rest = samples;
    while !rest.is_empty() {
        if cancel.load(Ordering::Relaxed) {
            return false;
        }
        let n = producer.slots().min(rest.len());
        if n == 0 {
            thread::sleep(RING_FULL_WAIT);
            continue;
        }
        if let Ok(chunk) = producer.write_chunk_uninit(n) {
            let written = chunk.fill_from_iter(rest[..n].iter().copied());
            rest = &rest[written..];
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A render callback over a finished mono track whose frame n has the
    /// value n / 2^20, which f32 holds exactly.
    fn renderer(frames: usize) -> (RenderCtx, Arc<AtomicBool>, Sender<PendingNext>, Sender<Piece>, Receiver<RenderEvent>) {
        let (mut tx, consumer) = RingBuffer::<f32>::new(frames);
        for i in 0..frames {
            tx.push(value(i as f64)).unwrap();
        }
        let (next_tx, next_rx) = mpsc::channel();
        let (pieces_tx, pieces_rx) = mpsc::channel();
        let (events_tx, events_rx) = mpsc::sync_channel(8);
        let playing = Arc::new(AtomicBool::new(true));
        let ctx = RenderCtx {
            current_consumer: consumer,
            current_finished: Arc::new(AtomicBool::new(true)),
            next_rx,
            pending: None,
            channels: 1,
            out_channels: 2,
            sample_rate: 48_000,
            is_playing: playing.clone(),
            volume_gain: Arc::new(AtomicU32::new(1.0f32.to_bits())),
            frame_index: Arc::new(AtomicU64::new(0)),
            events_tx,
            stats: RenderStats::new(frames),
            was_playing: false,
            fade_gain: 0.0,
            fade_step: 1.0,
            ended_notified: false,
            primed: false,
            tape: Tape::new(48_000 * 2, 1),
            pieces_rx,
            jog: JogState::new(),
            turning: false,
            head: 0.0,
            speed: 0.0,
            level: 0.0,
            beyond: 0.0,
            stuck: 0,
        };
        (ctx, playing, next_tx, pieces_tx, events_rx)
    }

    fn value(frame: f64) -> f32 {
        (frame / (1u32 << 20) as f64) as f32
    }

    fn run(r: &mut RenderCtx, secs: f64) -> Vec<f32> {
        let mut all = Vec::new();
        for _ in 0..(secs * 100.0).round() as usize {
            let mut out = [9.0f32; 480 * 2];
            r.render(&mut out);
            all.extend(out.chunks(2).map(|f| f[0]));
        }
        all
    }

    fn hold(r: &RenderCtx, rate: f32) {
        r.jog.rate.store(rate.to_bits(), Ordering::Release);
    }

    fn at(r: &RenderCtx) -> f64 {
        r.frame_index.load(Ordering::Acquire) as f64 / 48_000.0
    }

    #[test]
    fn plays_every_sample_as_decoded() {
        let (mut r, ..) = renderer(48_000 * 4);
        let out = run(&mut r, 3.0);
        // After the fade a start has.
        assert!(out.iter().enumerate().skip(480).all(|(i, &v)| v == value(i as f64)));
        assert_eq!(at(&r), 3.0);
    }

    #[test]
    fn turns_back_and_forward_and_carries_on_exactly() {
        let (mut r, ..) = renderer(48_000 * 20);
        run(&mut r, 1.5);
        hold(&r, -2.0);
        let out = run(&mut r, 0.5);
        assert!((at(&r) - 0.5).abs() < 0.05, "{}", at(&r));
        // Backward: what comes out falls, without a jump.
        let steady = &out[9_600..];
        assert!(steady.windows(2).all(|w| w[1] <= w[0] && w[0] - w[1] < value(4.0)));

        hold(&r, 6.0);
        run(&mut r, 1.0);
        assert!((at(&r) - 6.4).abs() < 0.25, "{}", at(&r));

        // Held still it's silent and stays put.
        hold(&r, 0.0);
        run(&mut r, 0.3);
        let was = at(&r);
        assert!(run(&mut r, 0.2).iter().all(|v| v.abs() < 1e-3));
        assert!((at(&r) - was).abs() < 1e-3);

        hold(&r, -1.0);
        run(&mut r, 0.4);
        hold(&r, f32::NAN);
        run(&mut r, 1.5);
        assert!(!r.turning);
        // From tape into fresh sound, sample by sample.
        let first = r.head;
        let out = run(&mut r, 2.0);
        assert!(out.iter().enumerate().all(|(i, &v)| v == value(first + i as f64)));
    }

    #[test]
    fn stays_paused_when_let_go() {
        let (mut r, playing, ..) = renderer(48_000 * 10);
        run(&mut r, 1.0);
        playing.store(false, Ordering::Release);
        run(&mut r, 0.2);
        hold(&r, 3.0);
        assert!(run(&mut r, 0.5).iter().any(|v| *v > 0.02));
        hold(&r, f32::NAN);
        run(&mut r, 1.5);
        assert!(!r.turning);
        let was = at(&r);
        assert!(run(&mut r, 0.5).iter().all(|&v| v == 0.0));
        assert_eq!(at(&r), was);
    }

    #[test]
    fn turned_past_the_tape_moves_on_and_finds_sound_again() {
        let (mut r, _playing, _next, pieces, _events) = renderer(48_000 * 4);
        r.start_at(48_000 * 10); // as after a jump to 0:10: nothing before it
        run(&mut r, 0.5);
        hold(&r, -4.0);
        run(&mut r, 0.5);
        assert!(r.jog.past.load(Ordering::Acquire));
        assert!((at(&r) - 8.6).abs() < 0.1, "{}", at(&r));
        let from = 48_000 * 4u64;
        pieces.send(Piece { from, samples: (from..480_000).map(|i| value(i as f64)).collect() }).unwrap();
        let out = run(&mut r, 0.1);
        assert!(!r.jog.past.load(Ordering::Acquire));
        assert!(out.last().unwrap().abs() > 0.1);
        assert!((at(&r) - 8.2).abs() < 0.1, "{}", at(&r));
        // To the very start and no further.
        pieces.send(Piece { from: 0, samples: vec![0.1; from as usize] }).unwrap();
        run(&mut r, 4.0);
        assert_eq!(at(&r), 0.0);
    }

    #[test]
    fn turned_past_the_end_waits_there() {
        let (mut r, ..) = renderer(48_000 * 3);
        run(&mut r, 1.0);
        hold(&r, 8.0);
        run(&mut r, 1.0);
        assert!((at(&r) - 3.0).abs() < 0.01);
        assert!(run(&mut r, 0.1).iter().all(|v| v.is_finite()));
    }

    fn source(codec: &str, bits: Option<u32>) -> SourceInfo {
        SourceInfo {
            path: String::new(),
            file_name: String::new(),
            container: String::new(),
            codec: codec.into(),
            codec_long: String::new(),
            sample_rate: 44_100,
            channels: 2,
            bits_per_sample: bits,
            total_frames: 0,
            duration_secs: 0.0,
            file_size: 0,
            bitrate_kbps: 0.0,
            bitrate_estimated: false,
            declared_sample_rate: None,
            float: codec.starts_with("pcm_f"),
            lossless: is_lossless_codec(codec),
        }
    }

    #[test]
    fn companded_pcm_is_not_lossless() {
        for codec in ["flac", "alac", "pcm_s16le", "pcm_f32le"] {
            assert!(is_lossless_codec(codec), "{codec}");
        }
        for codec in ["pcm_alaw", "pcm_mulaw", "mp3", "aac", "vorbis", "adpcm_ms"] {
            assert!(!is_lossless_codec(codec), "{codec}");
        }
    }

    #[test]
    fn says_when_the_output_cannot_hold_the_samples() {
        let loses = |codec, bits, out| word_length_loss(&source(codec, bits), out).is_some();
        assert!(!loses("flac", Some(16), 16));
        assert!(!loses("flac", Some(24), 24));
        assert!(loses("flac", Some(24), 16));
        assert!(loses("pcm_s32le", Some(32), 24));
        // The engine's own samples are 32-bit float.
        assert!(!loses("pcm_f32le", Some(32), 24));
        assert!(loses("pcm_f64le", Some(64), 24));
        assert!(loses("pcm_f32le", Some(32), 16));
        // Lossy codecs decode to float, whatever they were made from.
        assert!(!loses("mp3", None, 24));
        assert!(loses("mp3", None, 16));
    }

    fn hop(level: f32) -> HopFrame {
        HopFrame {
            spectrum: [0; SPECTRUM_BANDS],
            onsets: [0; ONSET_BANDS],
            bands: [0.0; 3],
            hits: [0.0; 3],
            impact: 0.0,
            change: 0.0,
            peak: [0.5; 2],
            true_peak: [0.6; 2],
            rms: [0.1; 2],
            kms: level,
            corr: 1.0,
            clips: 0,
        }
    }

    #[test]
    fn waveform_keeps_only_what_is_ahead() {
        let mut ring = HopRing::default();
        for v in 0..10u8 {
            ring.hops.push_back([[v; WAVE_POINTS], [100 + v; WAVE_POINTS]]);
        }
        ring.drop_before(6);
        assert_eq!((ring.first, ring.hops.len()), (6, 4));
        let out = ring.ending_at(8, 2);
        assert_eq!(out.len(), WAVE_SAMPLES * 2);
        assert_eq!((out[0], out[WAVE_SAMPLES - 1]), (7, 8));
        assert_eq!((out[WAVE_SAMPLES], out[WAVE_SAMPLES * 2 - 1]), (107, 108));
        // Before the stream began there is silence.
        let start = HopRing { first: 0, hops: VecDeque::from([[[9; WAVE_POINTS]; 2]]) };
        let out = start.ending_at(0, 2);
        assert_eq!((out[0], out[WAVE_SAMPLES - 1]), (128, 9));
        // 23 ms is two hops at 44.1 kHz and nine at 192 kHz.
        assert_eq!(HopRing::span(512.0 / 44_100.0), 2);
        assert_eq!(HopRing::span(512.0 / 192_000.0), 9);
    }

    /// An onset or a beat is one hop long. It has to be seen by whoever looks
    /// every 16 ms, once, and only when its time has come.
    #[test]
    fn events_fade_from_their_own_hop() {
        for rate in [44_100.0, 192_000.0] {
            let hop_secs = HOP as f64 / rate;
            let hold = ((EVENT_HOLD_SECS / hop_secs).round() as usize).max(2);
            let at = 40;
            let mut frames = vec![hop(0.0); 100];
            frames[at].hits[0] = 0.8;
            frames[at].impact = 0.6;
            frames[at].onsets[2] = 200;
            let mut beats = HopRing { first: 0, hops: VecDeque::from(vec![HopBeat::default(); 100]) };
            beats.hops[at].beat = 0.9;
            // Dropping what was heard long ago moves nothing.
            beats.drop_before(10);
            assert_eq!((beats.first, beats.end()), (10, 100));

            let e = |idx| Events::at(&frames, &beats, idx, hold);
            assert!(e(at - 1).beat == 0.0 && e(at - 1).hits == [0.0; 3] && e(at - 1).impact == 0.0);
            assert!((e(at).beat, e(at).hits[0], e(at).impact, e(at).onsets[2]) == (0.9, 0.8, 0.6, 200));
            for i in at + 1..at + hold {
                assert!(e(i).beat < e(i - 1).beat && e(i).hits[0] < e(i - 1).hits[0], "{rate}: only ever fades");
            }
            assert!(e(at + hold).beat == 0.0 && e(at + hold).hits[0] == 0.0);
            assert!(hold as f64 * hop_secs > 0.05, "{rate}: long enough for a slow display");
        }
    }

    /// What isn't judged yet is no beat, and nothing breaks at the edges.
    #[test]
    fn beats_beyond_what_is_judged_are_none() {
        let ring = HopRing { first: 5, hops: VecDeque::from(vec![HopBeat { bpm: 120.0, ..HopBeat::default() }; 3]) };
        assert!(ring.get(4).is_none() && ring.get(5).is_some() && ring.get(7).is_some() && ring.get(8).is_none());
        assert_eq!(Events::at(&[hop(0.0)], &ring, 0, 6).beat, 0.0);
    }

    /// The first 400 ms and 3 s hold no whole block, so a loud first hop
    /// must not set a maximum the standard wouldn't.
    #[test]
    fn loudness_counts_whole_windows_only() {
        let mut frames = vec![hop(0.001); 400];
        frames[0] = hop(1.0);
        let hop_secs = 0.01;
        let mut t = LoudnessTracker::new();
        t.advance(&frames, 0, hop_secs);
        assert!(t.blocks.is_empty() && t.short_terms.is_empty());
        for i in 1..400 {
            t.advance(&frames, i, hop_secs);
        }
        assert_eq!(t.blocks.len(), 400 - 39);
        assert_eq!(t.short_terms.len(), 400 - 299);
        assert_eq!(t.hops, 400);
        let max = t.blocks.iter().copied().fold(0.0, f32::max);
        assert!(max < 0.03, "{max}");
    }
}
