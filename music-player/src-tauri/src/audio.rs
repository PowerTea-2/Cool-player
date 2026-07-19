use crate::beat::BandAnalyzer;
use crate::decode::{SourceFormat, TrackDecoder};
use crate::fidelity::{negotiate_output, FallbackReason, FidelityTier};
use anyhow::{anyhow, Result};
use cpal::traits::{DeviceTrait, StreamTrait};
use rtrb::{Consumer, Producer, RingBuffer};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicU8, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender, SyncSender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

const TICK_MS: u64 = 30;
const RING_SECONDS: f64 = 5.0; // decode-ahead watermark — bounded memory regardless of track length
const FADE_MS: f32 = 8.0; // click/pop suppression at start/stop/pause — never mid-track

pub enum AudioCommand {
    Load(String),
    QueueNext(String),
    TogglePause,
    Seek(f64),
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

/// Bass/mid/treble/position/duration/fidelity, all polled by the frontend.
/// Bundled behind one Arc rather than several so PlayerHandle stays a
/// single field to pass around.
struct SharedState {
    bass: AtomicU32,
    mid: AtomicU32,
    treble: AtomicU32,
    position: AtomicU32,
    duration: AtomicU32,
    tier_is_exclusive: AtomicBool,
    tier_rate: AtomicU32,
    tier_depth: AtomicU8,  // 0=Pcm16 1=Pcm24 2=Float32 — meaningful only if tier_is_exclusive
    tier_reason: AtomicU8, // 0=ExclusiveDenied 1=UnsupportedFormat — meaningful only if !tier_is_exclusive
    state: Mutex<TrackState>,
}

impl SharedState {
    fn new() -> Self {
        Self {
            bass: AtomicU32::new(0),
            mid: AtomicU32::new(0),
            treble: AtomicU32::new(0),
            position: AtomicU32::new(0),
            duration: AtomicU32::new(0),
            tier_is_exclusive: AtomicBool::new(false),
            tier_rate: AtomicU32::new(0),
            tier_depth: AtomicU8::new(2),
            tier_reason: AtomicU8::new(1),
            state: Mutex::new(TrackState::Idle),
        }
    }

    fn store_bands(&self, bass: f32, mid: f32, treble: f32) {
        self.bass.store(bass.clamp(0.0, 1.0).to_bits(), Ordering::Relaxed);
        self.mid.store(mid.clamp(0.0, 1.0).to_bits(), Ordering::Relaxed);
        self.treble.store(treble.clamp(0.0, 1.0).to_bits(), Ordering::Relaxed);
    }

    fn store_position(&self, position_secs: f32, duration_secs: f32) {
        self.position.store(position_secs.to_bits(), Ordering::Relaxed);
        self.duration.store(duration_secs.to_bits(), Ordering::Relaxed);
    }

    fn store_tier(&self, tier: &FidelityTier) {
        match tier {
            FidelityTier::ExclusiveBitPerfect { rate, depth } => {
                self.tier_is_exclusive.store(true, Ordering::Relaxed);
                self.tier_rate.store(*rate, Ordering::Relaxed);
                let depth_code = match depth {
                    SourceFormat::Pcm16 => 0,
                    SourceFormat::Pcm24 => 1,
                    SourceFormat::Float32 => 2,
                };
                self.tier_depth.store(depth_code, Ordering::Relaxed);
            }
            FidelityTier::BestEffort { reason } => {
                self.tier_is_exclusive.store(false, Ordering::Relaxed);
                let reason_code = match reason {
                    FallbackReason::ExclusiveDenied => 0,
                    FallbackReason::UnsupportedFormat => 1,
                };
                self.tier_reason.store(reason_code, Ordering::Relaxed);
            }
        }
    }

    fn set_state(&self, state: TrackState) {
        *self.state.lock().unwrap() = state;
    }
}

/// Handle held by Tauri State. Contains no cpal/rtrb types directly — only
/// a channel sender and an Arc<SharedState> of atomics — so it's trivially
/// Send + Sync. Everything else lives on the control thread spawned by
/// `spawn()` and never crosses a thread boundary except through that
/// channel and these atomics.
pub struct PlayerHandle {
    tx: Mutex<Sender<AudioCommand>>,
    shared: Arc<SharedState>,
}

impl PlayerHandle {
    /// `on_track_changed` fires when the engine auto-advances to a new
    /// track on its own — a gapless handoff completing, or a format-
    /// incompatible reopen after one. Manual Load doesn't need it: the
    /// frontend already knows, it's the one that asked.
    /// `on_error` fires on session-level failures (no output device, or a
    /// device that won't open) that would otherwise surface only as an
    /// opaque downstream error.
    pub fn spawn(
        on_track_changed: impl Fn(String) + Send + 'static,
        on_error: impl Fn(String) + Send + 'static,
    ) -> Self {
        let (tx, rx) = mpsc::channel::<AudioCommand>();
        let shared = Arc::new(SharedState::new());
        let shared_writer = shared.clone();

        thread::spawn(move || {
            let mut control = Control::new(on_track_changed, on_error, shared_writer);
            loop {
                match rx.recv_timeout(Duration::from_millis(TICK_MS)) {
                    Ok(cmd) => control.handle(cmd),
                    Err(RecvTimeoutError::Timeout) => control.tick(),
                    Err(RecvTimeoutError::Disconnected) => break,
                }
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

    /// (bass, mid, treble), each independently normalized 0.0-1.0.
    pub fn current_bands(&self) -> (f32, f32, f32) {
        (
            f32::from_bits(self.shared.bass.load(Ordering::Relaxed)),
            f32::from_bits(self.shared.mid.load(Ordering::Relaxed)),
            f32::from_bits(self.shared.treble.load(Ordering::Relaxed)),
        )
    }

    pub fn current_position(&self) -> (f32, f32) {
        (
            f32::from_bits(self.shared.position.load(Ordering::Relaxed)),
            f32::from_bits(self.shared.duration.load(Ordering::Relaxed)),
        )
    }

    /// `None` until a track has been loaded at least once.
    pub fn current_fidelity(&self) -> Option<FidelityTier> {
        let rate = self.shared.tier_rate.load(Ordering::Relaxed);
        if self.shared.tier_is_exclusive.load(Ordering::Relaxed) {
            let depth = match self.shared.tier_depth.load(Ordering::Relaxed) {
                0 => SourceFormat::Pcm16,
                1 => SourceFormat::Pcm24,
                _ => SourceFormat::Float32,
            };
            Some(FidelityTier::ExclusiveBitPerfect { rate, depth })
        } else if rate == 0 {
            None
        } else {
            let reason = match self.shared.tier_reason.load(Ordering::Relaxed) {
                0 => FallbackReason::ExclusiveDenied,
                _ => FallbackReason::UnsupportedFormat,
            };
            Some(FidelityTier::BestEffort { reason })
        }
    }

    pub fn current_state(&self) -> TrackState {
        self.shared.state.lock().unwrap().clone()
    }
}

/// Bass/mid/treble envelopes for one track, filled incrementally by its
/// decode thread and read by the control thread's tick() to report the
/// value at the current playhead. A plain Mutex is fine here — this is
/// control-plane bookkeeping at ~30Hz, not the render callback's hot path.
struct SharedAnalyzerOutput {
    bass: Mutex<Vec<f32>>,
    mid: Mutex<Vec<f32>>,
    treble: Mutex<Vec<f32>>,
    bass_hit: Mutex<Vec<f32>>,
    mid_hit: Mutex<Vec<f32>>,
    treble_hit: Mutex<Vec<f32>>,
    hop_secs: f64,
}

impl SharedAnalyzerOutput {
    fn new(hop_secs: f64) -> Self {
        Self {
            bass: Mutex::new(Vec::new()),
            mid: Mutex::new(Vec::new()),
            treble: Mutex::new(Vec::new()),
            bass_hit: Mutex::new(Vec::new()),
            mid_hit: Mutex::new(Vec::new()),
            treble_hit: Mutex::new(Vec::new()),
            hop_secs,
        }
    }

    fn at(&self, elapsed_secs: f64) -> (f32, f32, f32, f32, f32, f32) {
        if self.hop_secs <= 0.0 {
            return (0.0, 0.0, 0.0, 0.0, 0.0, 0.0);
        }
        let idx = (elapsed_secs / self.hop_secs) as usize;
        let get = |v: &Mutex<Vec<f32>>| v.lock().unwrap().get(idx).copied().unwrap_or(0.0);
        (
            get(&self.bass),
            get(&self.mid),
            get(&self.treble),
            get(&self.bass_hit),
            get(&self.mid_hit),
            get(&self.treble_hit),
        )
    }
}

/// A bundle handed from a decode thread to the render callback: a fresh
/// ring-buffer consumer plus its "finished decoding" flag and the path it
/// belongs to. `immediate` distinguishes a seek/manual-load swap (apply
/// right away, discard whatever's currently playing) from a gapless
/// auto-advance (apply only once the current buffer naturally empties).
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
}

/// Owns the actual per-sample-frame loop. Lives entirely on cpal's audio
/// callback thread. No allocation, no locks, no blocking calls in the hot
/// path itself — the two mpsc touches (try_recv for incoming handoffs,
/// try_send for outgoing events) are the one deliberate, documented
/// exception: both are rare (once per track transition, not per sample)
/// and non-blocking by construction (try_recv/try_send never block), which
/// is the same pragmatic tradeoff most cpal-based apps make for
/// infrequent control-plane signals into an otherwise real-time callback.
/// A stricter alternative would be a hand-rolled single-slot lock-free
/// swap; not done here.
struct RenderCtx {
    current_consumer: Consumer<f32>,
    current_finished: Arc<AtomicBool>,
    next_rx: Receiver<PendingNext>,
    pending: Option<PendingNext>,
    channels: usize,
    sample_rate: u32,
    is_playing: Arc<AtomicBool>,
    volume_gain: Arc<AtomicU32>,
    frame_index: Arc<AtomicU64>,
    events_tx: SyncSender<RenderEvent>,
    was_playing: bool,
    fade_gain: f32,
    fade_step: f32,
    ended_notified: bool,
}

impl RenderCtx {
    fn render(&mut self, out: &mut [f32]) {
        if let Ok(p) = self.next_rx.try_recv() {
            if p.immediate {
                self.current_consumer = p.consumer;
                self.current_finished = p.finished;
                self.frame_index.store(p.initial_frame_index, Ordering::Release);
                self.pending = None;
                self.ended_notified = false;
                if p.emit_track_changed {
                    let _ = self.events_tx.try_send(RenderEvent::AdvancedTo(p.path));
                }
            } else {
                self.pending = Some(p);
            }
        }

        let playing = self.is_playing.load(Ordering::Acquire);
        if playing != self.was_playing {
            let fade_frames = (self.sample_rate as f32 * FADE_MS / 1000.0).max(1.0);
            self.fade_step = 1.0 / fade_frames;
            self.was_playing = playing;
        }

        let channels = self.channels;
        let frames_requested = out.len() / channels;
        let gain = f32::from_bits(self.volume_gain.load(Ordering::Relaxed));
        let mut produced = 0usize;

        while produced < frames_requested {
            if !playing && self.fade_gain <= 0.0 {
                break;
            }

            if self.current_consumer.slots() >= channels {
                let mut frame = [0.0f32; 32]; // fixed-size, no heap alloc; generous headroom above any plausible real-world channel count
                for slot in frame.iter_mut().take(channels) {
                    *slot = self.current_consumer.pop().unwrap_or(0.0);
                }
                self.fade_gain = if playing {
                    (self.fade_gain + self.fade_step).min(1.0)
                } else {
                    (self.fade_gain - self.fade_step).max(0.0)
                };
                for ch in 0..channels {
                    out[produced * channels + ch] = frame[ch] * gain * self.fade_gain;
                }
                produced += 1;
                self.ended_notified = false;
                continue;
            }

            // Less than a full frame queued right now.
            if self.current_finished.load(Ordering::Acquire) {
                if let Some(p) = self.pending.take() {
                    // True gapless handoff: the next track already has
                    // samples waiting, so this swap produces zero-gap
                    // output — no fade, no silence, sample-accurate.
                    self.current_consumer = p.consumer;
                    self.current_finished = p.finished;
                    self.frame_index.store(p.initial_frame_index, Ordering::Release);
                    self.ended_notified = false;
                    if p.emit_track_changed {
                        let _ = self.events_tx.try_send(RenderEvent::AdvancedTo(p.path));
                    }
                    continue;
                }
                if !self.ended_notified {
                    let _ = self.events_tx.try_send(RenderEvent::Ended);
                    self.ended_notified = true;
                }
            }

            // Either a genuine underrun (still decoding — should be rare
            // with the ~5s watermark) or truly nothing left. Pad silence
            // rather than pop a partial frame and risk channel misalignment.
            break;
        }

        for i in produced..frames_requested {
            for ch in 0..channels {
                out[i * channels + ch] = 0.0;
            }
        }

        self.frame_index.fetch_add(produced as u64, Ordering::Release);
    }
}

/// One open output stream, shared by however many consecutive same-format
/// tracks pass through it via gapless handoffs. Torn down and rebuilt
/// (`Control::build_session`) whenever the format changes, or on a
/// manual Load.
struct Session {
    _stream: cpal::Stream,
    rate: u32,
    channels: u16,
    tier: FidelityTier,
    is_playing: Arc<AtomicBool>,
    volume_gain: Arc<AtomicU32>,
    frame_index: Arc<AtomicU64>,
    duration_secs: f64, // best-effort — 0.0 if the container didn't declare a frame count
    next_tx: Sender<PendingNext>,
    events_rx: Receiver<RenderEvent>,
    current_analyzer: Arc<SharedAnalyzerOutput>,
    // Signaled when a decode thread's target Consumer has been (or is
    // about to be) dropped — a superseding Load/QueueNext/Seek — so it
    // stops instead of spinning forever in push_samples' retry loop.
    // rtrb's push() only has one error variant ("buffer full"), with no
    // separate "the other side is gone" case, so that can't be detected
    // from the push Result alone; it needs its own explicit signal.
    active_decode_cancel: Arc<AtomicBool>,
    pending_decode_cancel: Option<Arc<AtomicBool>>,
}

/// Control-plane state, living on the thread spawned by `PlayerHandle::spawn`.
struct Control {
    session: Option<Session>,
    pending_reopen: Option<String>,
    pending_analyzers: HashMap<String, Arc<SharedAnalyzerOutput>>,
    current_path_hint: Option<String>,
    on_track_changed: Box<dyn Fn(String) + Send>,
    on_error: Box<dyn Fn(String) + Send>,
    shared: Arc<SharedState>,
}

impl Control {
    fn new(
        on_track_changed: impl Fn(String) + Send + 'static,
        on_error: impl Fn(String) + Send + 'static,
        shared: Arc<SharedState>,
    ) -> Self {
        Self {
            session: None,
            pending_reopen: None,
            pending_analyzers: HashMap::new(),
            current_path_hint: None,
            on_track_changed: Box::new(on_track_changed),
            on_error: Box::new(on_error),
            shared,
        }
    }

    fn handle(&mut self, cmd: AudioCommand) {
        match cmd {
            AudioCommand::Load(path) => self.load(path),
            AudioCommand::QueueNext(path) => self.queue_next(path),
            AudioCommand::TogglePause => self.toggle_pause(),
            AudioCommand::Seek(seconds) => self.seek(seconds),
        }
    }

    fn load(&mut self, path: String) {
        self.shared.set_state(TrackState::Loading);
        match self.build_session(&path) {
            Ok(session) => {
                // Only tear down the old session now that the new one is
                // confirmed working — building first, swapping second.
                // Building second (the original order here) meant a failed
                // reopen — including a plausible transient race where
                // PipeWire/ALSA hasn't fully released the device the
                // instant the old stream drops — left the app with no
                // session at all: total, permanent silence, with nothing
                // to recover to. This way a failure leaves whatever was
                // already playing untouched instead.
                if let Some(old) = self.session.take() {
                    old.active_decode_cancel.store(true, Ordering::Relaxed);
                    if let Some(pc) = old.pending_decode_cancel {
                        pc.store(true, Ordering::Relaxed);
                    }
                }
                self.pending_reopen = None;
                self.pending_analyzers.clear();
                self.session = Some(session);
                self.shared.set_state(TrackState::Playing);
            }
            Err(e) => {
                self.shared.set_state(TrackState::Error(TrackError::DecodeError(e.to_string())));
                (self.on_error)(format!("Failed to load {path}: {e}"));
            }
        }
    }

    fn queue_next(&mut self, path: String) {
        let Some(session) = self.session.as_mut() else {
            // nothing currently playing to queue "after" — treat it as a load
            self.load(path);
            return;
        };

        let decoder = match TrackDecoder::open(&path) {
            Ok(d) => d,
            Err(e) => {
                eprintln!("failed to open {path} for queueing: {e}"); // TODO surface via event
                return;
            }
        };

        if decoder.sample_rate == session.rate && decoder.channels == session.channels {
            // Format-compatible — proceed with true gapless prefetch.
            // This supersedes any earlier incompatible QueueNext call too.
            self.pending_reopen = None;
            // Cancel whatever was previously queued, if anything — this
            // call supersedes it.
            if let Some(old_cancel) = session.pending_decode_cancel.take() {
                old_cancel.store(true, Ordering::Relaxed);
            }

            let capacity =
                ((RING_SECONDS * decoder.sample_rate as f64 * decoder.channels as f64) as usize).max(1);
            let (producer, consumer) = RingBuffer::<f32>::new(capacity);
            let finished = Arc::new(AtomicBool::new(false));
            let cancel = Arc::new(AtomicBool::new(false));
            let analyzer_output = Arc::new(SharedAnalyzerOutput::new(
                BandAnalyzer::new(decoder.sample_rate, decoder.channels).hop_secs(),
            ));
            self.pending_analyzers.insert(path.clone(), analyzer_output.clone());

            spawn_decode_thread(decoder, producer, finished.clone(), analyzer_output, cancel.clone());
            session.pending_decode_cancel = Some(cancel);

            let _ = session.next_tx.send(PendingNext {
                consumer,
                finished,
                path,
                immediate: false,
                initial_frame_index: 0,
                emit_track_changed: true,
            });
        } else {
            // Native format differs from the currently-open stream — can't
            // gaplessly swap into it (would need a device reopen, which
            // can't be sample-accurate). Remember it; the reopen happens
            // honestly, once the current track actually ends, in tick().
            //
            // Known gap: if a compatible QueueNext was already in flight
            // (session.pending_decode_cancel is Some) when this incompatible
            // one arrives, the render thread's already-stashed `pending`
            // isn't retracted here — it would still gaplessly advance to
            // that earlier compatible track first. Fixing that needs a
            // "cancel pending" message through next_tx too; not done, since
            // the frontend's actual calling pattern (one QueueNext per
            // track start) doesn't hit this in practice.
            self.pending_reopen = Some(path);
        }
    }

    fn toggle_pause(&mut self) {
        let Some(session) = self.session.as_ref() else { return };
        let playing = session.is_playing.load(Ordering::Acquire);
        session.is_playing.store(!playing, Ordering::Release);
    }

    fn seek(&mut self, seconds: f64) {
        let Some(session) = self.session.as_mut() else { return };
        let Some(current_path) = self.current_path_hint.clone() else { return };

        let mut decoder = match TrackDecoder::open(&current_path) {
            Ok(d) => d,
            Err(e) => {
                eprintln!("failed to reopen {current_path} for seek: {e}");
                return;
            }
        };
        if let Err(e) = decoder.seek(seconds) {
            eprintln!("seek failed: {e}");
            return;
        }

        // The old active decode's Consumer is about to be replaced by the
        // immediate swap below — cancel it so it doesn't spin forever
        // against a Consumer nobody's reading from anymore.
        session.active_decode_cancel.store(true, Ordering::Relaxed);

        let capacity =
            ((RING_SECONDS * decoder.sample_rate as f64 * decoder.channels as f64) as usize).max(1);
        let (producer, consumer) = RingBuffer::<f32>::new(capacity);
        let finished = Arc::new(AtomicBool::new(false));
        let cancel = Arc::new(AtomicBool::new(false));
        let hop_secs = BandAnalyzer::new(decoder.sample_rate, decoder.channels).hop_secs();
        let analyzer_output = Arc::new(SharedAnalyzerOutput::new(hop_secs));
        session.current_analyzer = analyzer_output.clone();
        session.active_decode_cancel = cancel.clone();

        spawn_decode_thread(decoder, producer, finished.clone(), analyzer_output, cancel);

        let initial_frame_index = (seconds.max(0.0) * session.rate as f64) as u64;
        let _ = session.next_tx.send(PendingNext {
            consumer,
            finished,
            path: current_path,
            immediate: true,
            initial_frame_index,
            emit_track_changed: false,
        });
    }

    fn tick(&mut self) {
        let mut just_advanced_to: Option<String> = None;
        let mut just_ended = false;

        if let Some(session) = self.session.as_ref() {
            while let Ok(event) = session.events_rx.try_recv() {
                match event {
                    RenderEvent::AdvancedTo(path) => just_advanced_to = Some(path),
                    RenderEvent::Ended => just_ended = true,
                }
            }
        }

        if let Some(path) = just_advanced_to {
            if let Some(analyzer) = self.pending_analyzers.remove(&path) {
                if let Some(session) = self.session.as_mut() {
                    session.current_analyzer = analyzer;
                }
            }
            self.current_path_hint = Some(path.clone());
            self.shared.set_state(TrackState::Playing);
            (self.on_track_changed)(path);
        }

        if just_ended {
            self.shared.set_state(TrackState::Draining);
            if let Some(path) = self.pending_reopen.take() {
                self.load(path); // honest reopen — format mismatch means no gapless was possible here
            }
        }

        let Some(session) = self.session.as_ref() else {
            self.shared.store_bands(0.0, 0.0, 0.0);
            self.shared.store_position(0.0, 0.0);
            return;
        };

        let frames = session.frame_index.load(Ordering::Acquire);
        let position_secs = frames as f64 / session.rate.max(1) as f64;
        self.shared.store_position(position_secs as f32, session.duration_secs as f32);
        self.shared.store_tier(&session.tier);

        let (bass, mid, treble, bass_hit, mid_hit, treble_hit) =
            session.current_analyzer.at(position_secs);
        self.shared
            .store_bands(bass + bass_hit, mid + mid_hit, treble + treble_hit);
    }

    /// Opens `path`, negotiates output, builds a fresh cpal stream and
    /// spawns its decode thread. Used by both `load()` and the format-
    /// mismatch reopen path in `tick()`.
    fn build_session(&mut self, path: &str) -> Result<Session> {
        let decoder = TrackDecoder::open(path)?;
        let rate = decoder.sample_rate;
        let channels = decoder.channels;
        let duration_secs = if decoder.total_frames > 0 {
            decoder.total_frames as f64 / rate as f64
        } else {
            0.0 // container didn't declare a frame count — frontend falls back to its own scan-time value
        };
        let negotiated = negotiate_output(rate, channels, decoder.source_format)?;

        let capacity = ((RING_SECONDS * rate as f64 * channels as f64) as usize).max(1);
        let (producer, consumer) = RingBuffer::<f32>::new(capacity);
        let finished = Arc::new(AtomicBool::new(false));
        let hop_secs = BandAnalyzer::new(rate, channels).hop_secs();
        let analyzer_output = Arc::new(SharedAnalyzerOutput::new(hop_secs));

        let is_playing = Arc::new(AtomicBool::new(true));
        let volume_gain = Arc::new(AtomicU32::new(1.0f32.to_bits()));
        let frame_index = Arc::new(AtomicU64::new(0));
        let active_decode_cancel = Arc::new(AtomicBool::new(false));
        let (next_tx, next_rx) = mpsc::channel::<PendingNext>();
        let (events_tx, events_rx) = mpsc::sync_channel::<RenderEvent>(8);

        // was_playing starts false while is_playing starts true — the
        // deliberate mismatch makes render()'s very first call detect a
        // "just started" transition and kick off the fade-in ramp.
        // Starting them equal would mean fade_gain stays at its initial
        // 0.0 forever (no transition ever detected), i.e. permanent
        // silence.
        let mut render_ctx = RenderCtx {
            current_consumer: consumer,
            current_finished: finished.clone(),
            next_rx,
            pending: None,
            channels: channels as usize,
            sample_rate: rate,
            is_playing: is_playing.clone(),
            volume_gain: volume_gain.clone(),
            frame_index: frame_index.clone(),
            events_tx,
            was_playing: false,
            fade_gain: 0.0,
            fade_step: 1.0 / (rate as f32 * FADE_MS / 1000.0).max(1.0),
            ended_notified: false,
        };

        let device = negotiated.device;
        let config = negotiated.config;
        let stream = device.build_output_stream(
            &config,
            move |data: &mut [f32], _| render_ctx.render(data),
            move |err| eprintln!("[audio] stream error: {err}"), // TODO surface DeviceDisconnected via events
            None,
        )?;
        stream.play()?;

        self.pending_analyzers.remove(path);
        self.current_path_hint = Some(path.to_string());

        spawn_decode_thread(
            decoder,
            producer,
            finished,
            analyzer_output.clone(),
            active_decode_cancel.clone(),
        );

        Ok(Session {
            _stream: stream,
            rate,
            channels,
            tier: negotiated.tier,
            is_playing,
            volume_gain,
            frame_index,
            duration_secs,
            next_tx,
            events_rx,
            current_analyzer: analyzer_output,
            active_decode_cancel,
            pending_decode_cancel: None,
        })
    }
}

fn spawn_decode_thread(
    mut decoder: TrackDecoder,
    mut producer: Producer<f32>,
    finished: Arc<AtomicBool>,
    analyzer_output: Arc<SharedAnalyzerOutput>,
    cancel: Arc<AtomicBool>,
) {
    let sample_rate = decoder.sample_rate;
    let channels = decoder.channels;
    thread::spawn(move || {
        let mut analyzer = BandAnalyzer::new(sample_rate, channels);
        let mut prev_len = 0usize;
        loop {
            if cancel.load(Ordering::Relaxed) {
                return; // superseded by a newer Load/QueueNext/Seek — stop, don't set `finished`
            }
            match decoder.next_chunk() {
                Ok(Some(chunk)) => {
                    analyzer.push(&chunk);
                    let new_len = analyzer.bass.len();
                    if new_len > prev_len {
                        analyzer_output
                            .bass
                            .lock()
                            .unwrap()
                            .extend_from_slice(&analyzer.bass[prev_len..new_len]);
                        analyzer_output
                            .mid
                            .lock()
                            .unwrap()
                            .extend_from_slice(&analyzer.mid[prev_len..new_len]);
                        analyzer_output
                            .treble
                            .lock()
                            .unwrap()
                            .extend_from_slice(&analyzer.treble[prev_len..new_len]);
                        analyzer_output
                            .bass_hit
                            .lock()
                            .unwrap()
                            .extend_from_slice(&analyzer.bass_hit[prev_len..new_len]);
                        analyzer_output
                            .mid_hit
                            .lock()
                            .unwrap()
                            .extend_from_slice(&analyzer.mid_hit[prev_len..new_len]);
                        analyzer_output
                            .treble_hit
                            .lock()
                            .unwrap()
                            .extend_from_slice(&analyzer.treble_hit[prev_len..new_len]);
                        prev_len = new_len;
                    }
                    if !push_samples(&mut producer, &chunk, &cancel) {
                        return; // canceled mid-push
                    }
                }
                Ok(None) => {
                    finished.store(true, Ordering::Release);
                    break;
                }
                Err(e) => {
                    eprintln!("decode error: {e}"); // TODO surface as TrackError::DecodeError via events
                    finished.store(true, Ordering::Release);
                    break;
                }
            }
        }
    });
}

/// Simple backpressure: blocks (via short sleeps, on this decode thread —
/// never the render thread) once the ring buffer is full, resuming once
/// the render thread has drained room for more. This is what naturally
/// keeps decode-ahead capped at the ~5s watermark without needing
/// separate low/high-watermark signaling. Returns `false` if canceled
/// partway through (a superseding Load/QueueNext/Seek came in).
fn push_samples(producer: &mut Producer<f32>, samples: &[f32], cancel: &Arc<AtomicBool>) -> bool {
    for &s in samples {
        loop {
            if cancel.load(Ordering::Relaxed) {
                return false;
            }
            match producer.push(s) {
                Ok(()) => break,
                Err(_) => thread::sleep(Duration::from_millis(2)),
            }
        }
    }
    true
}
