use rustfft::{num_complex::Complex, Fft, FftPlanner};
use std::sync::Arc;

const WINDOW: usize = 1024;
const HOP: usize = 512;

const BASS_HZ: (f32, f32) = (20.0, 150.0);
const MID_HZ: (f32, f32) = (150.0, 2000.0);
const TREBLE_HZ: (f32, f32) = (2000.0, 8000.0);

fn bin_range(sample_rate: u32, lo_hz: f32, hi_hz: f32, fft_len: usize) -> (usize, usize) {
    let bin_hz = sample_rate as f32 / fft_len as f32;
    let lo = (lo_hz / bin_hz).max(1.0) as usize;
    let hi = ((hi_hz / bin_hz) as usize).max(lo + 1);
    (lo, hi)
}

/// Precomputed once per analyzer (not per window) — a fresh Hann window
/// tapers each block's edges to zero before the FFT, per doc §32. Without
/// this, an implicit rectangular window causes spectral leakage (energy
/// bleeding across frequency bins), making the bass/mid/treble readings
/// noisier than they need to be — same FFT size and hop, meaningfully
/// better readings.
fn hann_window(len: usize) -> Vec<f32> {
    (0..len)
        .map(|i| 0.5 - 0.5 * (2.0 * std::f32::consts::PI * i as f32 / (len - 1) as f32).cos())
        .collect()
}

/// Incremental bass/mid/treble energy analysis, fed chunk-by-chunk as the
/// streaming decoder produces samples. Replaces the old whole-file-upfront
/// FFT pass — that doesn't fit a bounded-memory decode-ahead design, since
/// it needed every sample in the track in memory at once before playback
/// could start.
///
/// Each band is normalized against its *own* independent running peak
/// (slowly decaying, so one early loud passage doesn't permanently
/// suppress normalization for the rest of the track) rather than the
/// track's true peak — which, streaming, isn't known until the whole
/// track has been seen. This is a heuristic of our own; nothing in the
/// source material specified the streaming case.
pub struct BandAnalyzer {
    channels: u16,
    fft: Arc<dyn Fft<f32>>,
    window: Vec<f32>,
    bass_range: (usize, usize),
    mid_range: (usize, usize),
    treble_range: (usize, usize),
    hop_secs: f64,
    carry: Vec<f32>, // leftover mono samples (< WINDOW) held between push() calls
    // Three independent peaks — NOT one shared peak. A single shared peak
    // (the original version of this) meant a loud moment in any one band
    // would inflate the divisor used to normalize *all three*, silently
    // suppressing the other two bands' readings for a while afterward
    // (slow decay) regardless of what those bands were actually doing —
    // symptoms: erratic/"twitchy" band values, and genuine hits sometimes
    // failing to cross a fixed threshold. Independent peaks fix both.
    bass_peak: f32,
    mid_peak: f32,
    treble_peak: f32,
    pub bass: Vec<f32>,
    pub mid: Vec<f32>,
    pub treble: Vec<f32>,
}

impl BandAnalyzer {
    pub fn new(sample_rate: u32, channels: u16) -> Self {
        let mut planner = FftPlanner::<f32>::new();
        Self {
            channels,
            fft: planner.plan_fft_forward(WINDOW),
            window: hann_window(WINDOW),
            bass_range: bin_range(sample_rate, BASS_HZ.0, BASS_HZ.1, WINDOW),
            mid_range: bin_range(sample_rate, MID_HZ.0, MID_HZ.1, WINDOW),
            treble_range: bin_range(sample_rate, TREBLE_HZ.0, TREBLE_HZ.1, WINDOW),
            hop_secs: HOP as f64 / sample_rate as f64,
            carry: Vec::new(),
            bass_peak: 1e-6,
            mid_peak: 1e-6,
            treble_peak: 1e-6,
            bass: Vec::new(),
            mid: Vec::new(),
            treble: Vec::new(),
        }
    }

    pub fn hop_secs(&self) -> f64 {
        self.hop_secs
    }

    /// Feed a newly-decoded chunk of interleaved samples. Appends bass/mid/
    /// treble energy for any complete hop-windows now available; leftover
    /// samples short of a full window are held in `carry` for next time.
    pub fn push(&mut self, interleaved: &[f32]) {
        let channels = self.channels.max(1) as usize;
        self.carry.extend(
            interleaved
                .chunks(channels)
                .map(|frame| frame.iter().sum::<f32>() / channels as f32),
        );

        let mut pos = 0;
        while pos + WINDOW <= self.carry.len() {
            let mut buf: Vec<Complex<f32>> = self.carry[pos..pos + WINDOW]
                .iter()
                .zip(&self.window)
                .map(|(s, w)| Complex::new(*s * *w, 0.0))
                .collect();
            self.fft.process(&mut buf);

            let energy = |range: (usize, usize)| -> f32 {
                let hi = range.1.min(buf.len());
                let lo = range.0.min(hi);
                buf[lo..hi].iter().map(|c| c.norm_sqr()).sum::<f32>().sqrt()
            };

            let bass_e = energy(self.bass_range);
            let mid_e = energy(self.mid_range);
            let treble_e = energy(self.treble_range);

            self.bass_peak = (self.bass_peak * 0.999).max(bass_e);
            self.mid_peak = (self.mid_peak * 0.999).max(mid_e);
            self.treble_peak = (self.treble_peak * 0.999).max(treble_e);

            self.bass.push((bass_e / self.bass_peak).clamp(0.0, 1.0));
            self.mid.push((mid_e / self.mid_peak).clamp(0.0, 1.0));
            self.treble.push((treble_e / self.treble_peak).clamp(0.0, 1.0));

            pos += HOP;
        }

        if pos > 0 {
            self.carry.drain(0..pos);
        }
    }
}
