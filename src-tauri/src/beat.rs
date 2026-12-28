//! Analysis thread math: per-hop spectrum, stereo level metering, BS.1770
//! K-weighted energy, and the hand-off to the two stages that build on the
//! spectrum: `onset.rs` (what has just started) and `tempo.rs` (whether that
//! makes a beat).
//!
//! Fed chunk-by-chunk with the decoder's interleaved f32 output. Each hop
//! (HOP frames) produces one `HopFrame`, indexed by time so the control
//! thread can read the frame under the playhead, and one `HopBeat`, which
//! follows some seconds later because it takes that long to judge. Both are
//! about the hop whose number they carry, whenever they were worked out.
//! Nothing here touches the render callback.

use crate::onset::{Onset, Onsets};
use crate::tempo::{BeatTracker, HopBeat};
use rustfft::{num_complex::Complex, Fft, FftPlanner};
use std::collections::VecDeque;
use std::sync::Arc;

pub use crate::onset::ONSET_BANDS;

pub const WINDOW: usize = 2048;
pub const HOP: usize = 512;
pub const SPECTRUM_BANDS: usize = 64;
/// Points per channel kept of each hop's waveform, for the oscilloscope.
pub const WAVE_POINTS: usize = HOP / 2;

const SPECTRUM_MIN_HZ: f32 = 30.0;
const SPECTRUM_MAX_HZ: f32 = 16_000.0;
/// u8 spectrum encodes SPECTRUM_FLOOR_DB..0 dBFS linearly into 0..255.
pub const SPECTRUM_FLOOR_DB: f32 = -84.0;

const BASS_HZ: (f32, f32) = (20.0, 150.0);
const MID_HZ: (f32, f32) = (150.0, 2000.0);
const TREBLE_HZ: (f32, f32) = (2000.0, 8000.0);
const EPSILON: f32 = 1e-9;

/// Everything the visualizer and meters need for one hop of audio.
#[derive(Clone, Copy)]
pub struct HopFrame {
    /// Log-spaced magnitude spectrum, dBFS mapped to 0..255.
    pub spectrum: [u8; SPECTRUM_BANDS],
    /// Strength of an onset peaking in this hop, per band, 0..255.
    pub onsets: [u8; ONSET_BANDS],
    /// bass/mid/treble energy, each normalized against its own running peak.
    pub bands: [f32; 3],
    /// bass/mid/treble onset strength, 0..1.
    pub hits: [f32; 3],
    /// A blow that stands out of the music around it, 0..1.
    pub impact: f32,
    /// How much the spectrum is changing, onset or not, 0..1.
    pub change: f32,
    /// Sample peak per channel (L, R), linear.
    pub peak: [f32; 2],
    /// True peak per channel (L, R), linear: the 4x oversampled waveform
    /// between the samples, as BS.1770 Annex 2 measures it.
    pub true_peak: [f32; 2],
    /// RMS per channel (L, R), linear.
    pub rms: [f32; 2],
    /// K-weighted mean square, summed over channels (BS.1770 G=1 for L/R).
    pub kms: f32,
    /// Stereo correlation, -1..1 (1 for mono / silence).
    pub corr: f32,
    /// Samples at full scale in this hop. Integer PCM tops out one step
    /// short of 1.0 on the positive side, so the test allows for that.
    pub clips: u16,
}

/// One hop of the waveform (L, R), a byte a point, companded (see `compand`).
pub type HopWave = [[u8; WAVE_POINTS]; 2];

/// A sample as a byte around 128, on a square-root law: a trace drawn from a
/// quiet passage keeps far more steps than linear 8-bit would leave it.
fn compand(x: f32) -> u8 {
    let x = x.clamp(-1.0, 1.0);
    (128.0 + x.signum() * x.abs().sqrt() * 127.0).round() as u8
}

fn hann_window(len: usize) -> Vec<f32> {
    (0..len)
        .map(|i| 0.5 - 0.5 * (2.0 * std::f32::consts::PI * i as f32 / (len - 1) as f32).cos())
        .collect()
}

fn bin_range(sample_rate: u32, lo_hz: f32, hi_hz: f32) -> (usize, usize) {
    let bin_hz = sample_rate as f32 / WINDOW as f32;
    let nyquist_bin = WINDOW / 2;
    // A bin belongs to the band its centre frequency falls in; bands
    // narrower than one bin (low end) still get the nearest bin.
    let lo = ((lo_hz / bin_hz).round().max(1.0) as usize).min(nyquist_bin - 1);
    let hi = ((hi_hz / bin_hz).round() as usize).max(lo + 1).min(nyquist_bin);
    (lo, hi)
}

/// Log-spaced (lo_hz, hi_hz) edges.
fn log_edges(count: usize, min_hz: f32, max_hz: f32) -> Vec<(f32, f32)> {
    let (a, b) = (min_hz.ln(), max_hz.ln());
    (0..count)
        .map(|i| {
            let t0 = i as f32 / count as f32;
            let t1 = (i + 1) as f32 / count as f32;
            ((a + t0 * (b - a)).exp(), (a + t1 * (b - a)).exp())
        })
        .collect()
}

/// Direct-form-I biquad, f64 state for numerical stability at low cutoffs.
#[derive(Clone, Copy)]
struct Biquad {
    b: [f64; 3],
    a: [f64; 3],
    x1: f64,
    x2: f64,
    y1: f64,
    y2: f64,
}

impl Biquad {
    fn new(b: [f64; 3], a: [f64; 3]) -> Self {
        Self { b, a, x1: 0.0, x2: 0.0, y1: 0.0, y2: 0.0 }
    }

    #[inline]
    fn process(&mut self, x: f64) -> f64 {
        let y = self.b[0] * x + self.b[1] * self.x1 + self.b[2] * self.x2
            - self.a[1] * self.y1
            - self.a[2] * self.y2;
        self.x2 = self.x1;
        self.x1 = x;
        self.y2 = self.y1;
        self.y1 = y;
        y
    }
}

/// ITU-R BS.1770 K-weighting (pre-filter shelf + RLB high-pass), with
/// coefficients derived for any sample rate (same derivation as libebur128).
fn k_weighting(sample_rate: u32) -> (Biquad, Biquad) {
    let fs = sample_rate as f64;
    let pi = std::f64::consts::PI;

    let f0 = 1681.974450955533;
    let g = 3.999843853973347;
    let q = 0.7071752369554196;
    let k = (pi * f0 / fs).tan();
    let vh = 10f64.powf(g / 20.0);
    let vb = vh.powf(0.4996667741545416);
    let a0 = 1.0 + k / q + k * k;
    let shelf = Biquad::new(
        [
            (vh + vb * k / q + k * k) / a0,
            2.0 * (k * k - vh) / a0,
            (vh - vb * k / q + k * k) / a0,
        ],
        [1.0, 2.0 * (k * k - 1.0) / a0, (1.0 - k / q + k * k) / a0],
    );

    let f0 = 38.13547087602444;
    let q = 0.5003270373238773;
    let k = (pi * f0 / fs).tan();
    let d = 1.0 + k / q + k * k;
    let highpass = Biquad::new(
        [1.0, -2.0, 1.0],
        [1.0, 2.0 * (k * k - 1.0) / d, (1.0 - k / q + k * k) / d],
    );
    (shelf, highpass)
}

/// The largest positive 16-bit sample is 32767/32768; anything from there
/// up counts as full scale.
const FULL_SCALE: f32 = 32_766.5 / 32_768.0;

/// BS.1770-4 Annex 2 interpolation filter, 4 phases of 12 taps. Phases 2
/// and 3 are phases 1 and 0 reversed.
const TP_TAPS: usize = 12;
const TP_PHASES: [[f32; TP_TAPS]; 2] = [
    [
        0.001708984375, 0.010986328125, -0.0196533203125, 0.033203125, -0.0594482421875, 0.1373291015625,
        0.97216796875, -0.102294921875, 0.047607421875, -0.026611328125, 0.014892578125, -0.00830078125,
    ],
    [
        -0.0291748046875, 0.029296875, -0.0517578125, 0.089111328125, -0.16650390625, 0.465087890625,
        0.77978515625, -0.2003173828125, 0.1015625, -0.0582275390625, 0.0330810546875, -0.0189208984375,
    ],
];

/// True-peak meter for one channel.
#[derive(Clone, Copy)]
struct TruePeak {
    history: [f32; TP_TAPS],
}

impl TruePeak {
    /// Largest magnitude of the four interpolated points at this sample,
    /// never less than the sample itself.
    #[inline]
    fn process(&mut self, x: f32) -> f32 {
        self.history.copy_within(0..TP_TAPS - 1, 1);
        self.history[0] = x;
        let mut max = x.abs();
        for phase in &TP_PHASES {
            let (mut forward, mut reversed) = (0.0f32, 0.0f32);
            for i in 0..TP_TAPS {
                forward += phase[i] * self.history[i];
                reversed += phase[TP_TAPS - 1 - i] * self.history[i];
            }
            max = max.max(forward.abs()).max(reversed.abs());
        }
        max
    }
}

pub struct BandAnalyzer {
    channels: usize,
    fft: Arc<dyn Fft<f32>>,
    window: Vec<f32>,
    window_gain: f32,
    band3_ranges: [(usize, usize); 3],
    spectrum_ranges: Vec<(usize, usize)>,
    hop_secs: f64,
    /// Mono downmix for the FFT.
    mono: Vec<f32>,
    /// (L, R) pairs for level metering, aligned with `mono`.
    stereo: Vec<[f32; 2]>,
    /// K-weighted squared (L, R), aligned with `mono`.
    kw_sq: Vec<[f32; 2]>,
    /// True peak at each sample (L, R), aligned with `mono`.
    true_peaks: Vec<[f32; 2]>,
    tp_meters: [TruePeak; 2],
    kfilters: [(Biquad, Biquad); 2],
    band_peaks: [f32; 3],
    onsets: Onsets,
    tracker: BeatTracker,
    /// Hops waiting for their onsets, oldest first.
    waiting: VecDeque<(HopFrame, HopWave)>,
    fft_buf: Vec<Complex<f32>>,
    /// Output, one entry per hop. Drained by the caller.
    pub frames: Vec<HopFrame>,
    /// The waveform of each hop in `frames`. Drained by the caller.
    pub waves: Vec<HopWave>,
    /// The beat at each hop, some seconds behind `frames`. Drained by the
    /// caller.
    pub beats: Vec<HopBeat>,
    /// Hops given out so far, in `frames` and in `beats`.
    given: usize,
    judged: usize,
}

impl BandAnalyzer {
    pub fn new(sample_rate: u32, channels: u16) -> Self {
        let mut planner = FftPlanner::<f32>::new();
        let window = hann_window(WINDOW);
        let window_gain = window.iter().sum::<f32>();
        let spectrum_ranges = log_edges(SPECTRUM_BANDS, SPECTRUM_MIN_HZ, SPECTRUM_MAX_HZ)
            .into_iter()
            .map(|(lo, hi)| bin_range(sample_rate, lo, hi))
            .collect();
        let onset_ranges: Vec<_> = log_edges(ONSET_BANDS, SPECTRUM_MIN_HZ, SPECTRUM_MAX_HZ)
            .into_iter()
            .map(|(lo, hi)| bin_range(sample_rate, lo, hi))
            .collect();
        let band3_ranges = [BASS_HZ, MID_HZ, TREBLE_HZ].map(|(lo, hi)| bin_range(sample_rate, lo, hi));
        let hop_secs = HOP as f64 / sample_rate.max(1) as f64;
        let kf = k_weighting(sample_rate);
        Self {
            channels: channels.max(1) as usize,
            fft: planner.plan_fft_forward(WINDOW),
            window,
            window_gain,
            band3_ranges,
            spectrum_ranges,
            hop_secs,
            mono: Vec::new(),
            stereo: Vec::new(),
            kw_sq: Vec::new(),
            true_peaks: Vec::new(),
            tp_meters: [TruePeak { history: [0.0; TP_TAPS] }; 2],
            kfilters: [kf, kf],
            band_peaks: [1e-6; 3],
            onsets: Onsets::new(hop_secs as f32, &onset_ranges, &band3_ranges),
            tracker: BeatTracker::new(hop_secs as f32),
            waiting: VecDeque::new(),
            fft_buf: vec![Complex::new(0.0, 0.0); WINDOW],
            frames: Vec::new(),
            waves: Vec::new(),
            beats: Vec::new(),
            given: 0,
            judged: 0,
        }
    }

    pub fn hop_secs(&self) -> f64 {
        self.hop_secs
    }

    pub fn push(&mut self, interleaved: &[f32]) {
        let ch = self.channels;
        for frame in interleaved.chunks_exact(ch) {
            let l = frame[0];
            let r = if ch > 1 { frame[1] } else { l };
            self.mono.push(frame.iter().sum::<f32>() / ch as f32);
            self.stereo.push([l, r]);
            let kl = self.kfilters[0].1.process(self.kfilters[0].0.process(l as f64));
            let kr = if ch > 1 {
                self.kfilters[1].1.process(self.kfilters[1].0.process(r as f64))
            } else {
                kl
            };
            let tl = self.tp_meters[0].process(l);
            let tr = if ch > 1 { self.tp_meters[1].process(r) } else { tl };
            self.true_peaks.push([tl, tr]);
            self.kw_sq.push([(kl * kl) as f32, (kr * kr) as f32]);
        }

        let mut pos = 0;
        while pos + WINDOW <= self.mono.len() {
            self.analyze_hop(pos);
            pos += HOP;
        }
        if pos > 0 {
            self.mono.drain(0..pos);
            self.stereo.drain(0..pos);
            self.kw_sq.drain(0..pos);
            self.true_peaks.drain(0..pos);
        }
    }

    fn analyze_hop(&mut self, pos: usize) {
        for (i, slot) in self.fft_buf.iter_mut().enumerate() {
            *slot = Complex::new(self.mono[pos + i] * self.window[i], 0.0);
        }
        self.fft.process(&mut self.fft_buf);
        let buf = &self.fft_buf;

        // Root-sum-square energy over a bin range (raw, for the band envelopes).
        let energy = |(lo, hi): (usize, usize)| -> f32 {
            buf[lo..hi].iter().map(|c| c.norm_sqr()).sum::<f32>().sqrt()
        };

        // Spectrum: peak bin magnitude per band, scaled so a full-scale
        // sine reads ~0 dBFS (amplitude = 2|X| / sum(window)).
        let mut spectrum = [0u8; SPECTRUM_BANDS];
        for (out, &(lo, hi)) in spectrum.iter_mut().zip(&self.spectrum_ranges) {
            let peak = buf[lo..hi].iter().map(|c| c.norm()).fold(0.0f32, f32::max);
            let amp = 2.0 * peak / self.window_gain;
            let db = 20.0 * (amp + EPSILON).log10();
            let t = ((db - SPECTRUM_FLOOR_DB) / -SPECTRUM_FLOOR_DB).clamp(0.0, 1.0);
            *out = (t * 255.0) as u8;
        }

        let mut bands = [0.0f32; 3];
        for i in 0..3 {
            let raw = energy(self.band3_ranges[i]);
            self.band_peaks[i] = (self.band_peaks[i] * 0.999).max(raw);
            bands[i] = (raw / self.band_peaks[i]).clamp(0.0, 1.0);
        }

        // Levels over the HOP frames this frame "owns" (the hop that starts at pos).
        let mut peak = [0.0f32; 2];
        let mut true_peak = [0.0f32; 2];
        let mut sq = [0.0f64; 2];
        let mut lr = 0.0f64;
        let mut kms = 0.0f64;
        let mut clips = 0u16;
        for i in pos..pos + HOP {
            let [l, r] = self.stereo[i];
            peak[0] = peak[0].max(l.abs());
            peak[1] = peak[1].max(r.abs());
            true_peak[0] = true_peak[0].max(self.true_peaks[i][0]);
            true_peak[1] = true_peak[1].max(self.true_peaks[i][1]);
            sq[0] += (l * l) as f64;
            sq[1] += (r * r) as f64;
            lr += (l * r) as f64;
            let [kl, kr] = self.kw_sq[i];
            kms += (kl + kr) as f64;
            if l.abs() >= FULL_SCALE {
                clips = clips.saturating_add(1);
            }
            if self.channels > 1 && r.abs() >= FULL_SCALE {
                clips = clips.saturating_add(1);
            }
        }
        let n = HOP as f64;
        let rms = [(sq[0] / n).sqrt() as f32, (sq[1] / n).sqrt() as f32];
        let denom = (sq[0] * sq[1]).sqrt();
        let corr = if denom > 1e-12 { (lr / denom) as f32 } else { 1.0 };
        // For mono sources the K-weighted pair is duplicated; BS.1770 sums
        // channels, so a mono file would read +3 LU hot. Halve it back.
        let kms = if self.channels > 1 { kms / n } else { kms / n / 2.0 };

        let mut wave: HopWave = [[128; WAVE_POINTS]; 2];
        for (i, pair) in self.stereo[pos..pos + HOP].chunks_exact(HOP / WAVE_POINTS).enumerate() {
            for (ch, out) in wave.iter_mut().enumerate() {
                out[i] = compand(pair.iter().map(|s| s[ch]).sum::<f32>() / pair.len() as f32);
            }
        }

        let scale = 2.0 / self.window_gain;
        let onset = self.onsets.push(|k| buf[k].norm_sqr().sqrt() * scale);
        let frame = HopFrame {
            spectrum,
            onsets: [0; ONSET_BANDS],
            bands,
            hits: [0.0; 3],
            impact: 0.0,
            change: 0.0,
            peak,
            true_peak,
            rms,
            kms: kms as f32,
            corr,
            clips,
        };
        self.waiting.push_back((frame, wave));
        if let Some(onset) = onset {
            self.complete(onset);
        }
    }

    /// Gives out the oldest waiting hop, now that its onsets are known.
    fn complete(&mut self, onset: Onset) {
        let Some((mut frame, wave)) = self.waiting.pop_front() else { return };
        frame.onsets = onset.bands.map(|s| (s * 255.0) as u8);
        frame.hits = onset.hits;
        frame.impact = onset.impact;
        frame.change = onset.change;
        self.frames.push(frame);
        self.waves.push(wave);
        self.given += 1;
        self.tracker.push(onset.novelty);
        self.judged += self.tracker.out.len();
        self.beats.append(&mut self.tracker.out);
    }

    /// Nothing more is coming: answers for the hops still waiting, as if
    /// silence followed.
    pub fn finish(&mut self) {
        while !self.waiting.is_empty() {
            if let Some(onset) = self.onsets.push(|_| 0.0) {
                self.complete(onset);
            }
        }
        while self.judged < self.given {
            self.tracker.push(0.0);
            let mut out = std::mem::take(&mut self.tracker.out);
            out.truncate(self.given - self.judged);
            self.judged += out.len();
            self.beats.append(&mut out);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Each hop's waveform keeps its channels apart, and sits on 128 in silence.
    #[test]
    fn waveform_follows_each_channel() {
        let mut a = BandAnalyzer::new(44_100, 2);
        let samples: Vec<f32> = (0..WINDOW * 2)
            .flat_map(|i| [0.25 * (i as f32 * 0.05).sin(), 0.0])
            .collect();
        a.push(&samples);
        a.finish();
        assert_eq!(a.waves.len(), a.frames.len());
        let [l, r] = &a.waves[0];
        assert!(r.iter().all(|&v| v == 128));
        // Companded: a quarter of full scale is half the byte's reach.
        let top = *l.iter().max().unwrap() as i32;
        assert!((top - (128 + 63)).abs() <= 1, "{top}");
    }


    fn stereo_sine(rate: u32, hz: f32, dbfs: f32, secs: f32) -> Vec<f32> {
        let amp = 10f32.powf(dbfs / 20.0);
        let n = (rate as f32 * secs) as usize;
        (0..n)
            .flat_map(|i| {
                let s = amp * (2.0 * std::f32::consts::PI * hz * i as f32 / rate as f32).sin();
                [s, s]
            })
            .collect()
    }

    /// EBU Tech 3341: stereo 1 kHz sine at -23 dBFS reads -23 LUFS.
    #[test]
    fn k_weighted_loudness_matches_ebu_reference() {
        for rate in [44_100, 48_000, 96_000] {
            let mut a = BandAnalyzer::new(rate, 2);
            a.push(&stereo_sine(rate, 1000.0, -23.0, 3.0));
            let tail = &a.frames[a.frames.len() / 2..];
            let ms = tail.iter().map(|f| f.kms).sum::<f32>() / tail.len() as f32;
            let lufs = -0.691 + 10.0 * ms.log10();
            assert!((lufs + 23.0).abs() < 0.1, "{rate} Hz: {lufs} LUFS");
        }
    }

    /// A sine at a quarter of the sample rate, sampled 45 degrees off its
    /// crests: every sample reads 3 dB low, the waveform doesn't.
    #[test]
    fn true_peak_sees_between_the_samples() {
        let mut a = BandAnalyzer::new(48_000, 2);
        let x: Vec<f32> = (0..48_000)
            .flat_map(|i| {
                let s = 0.5 * (std::f32::consts::FRAC_PI_2 * i as f32 + std::f32::consts::FRAC_PI_4).sin();
                [s, s]
            })
            .collect();
        a.push(&x);
        let f = a.frames[a.frames.len() / 2];
        let db = |v: f32| 20.0 * v.log10();
        assert!((db(f.peak[0]) + 9.03).abs() < 0.05, "sample peak {}", db(f.peak[0]));
        // Annex 2 allows +0.2/-0.4 dB.
        assert!((db(f.true_peak[0]) + 6.02).abs() < 0.4, "true peak {}", db(f.true_peak[0]));
    }

    /// Integer full scale is 32767/32768 on the positive side.
    #[test]
    fn counts_full_scale_on_both_sides() {
        let mut a = BandAnalyzer::new(48_000, 1);
        let mut x = vec![0.0f32; WINDOW + HOP];
        x[10] = 32_767.0 / 32_768.0;
        x[11] = -1.0;
        x[12] = 32_766.0 / 32_768.0;
        a.push(&x);
        a.finish();
        assert_eq!(a.frames[0].clips, 2);
    }

    #[test]
    fn spectrum_peaks_in_the_right_band_at_the_right_level() {
        let rate = 48_000;
        let mut a = BandAnalyzer::new(rate, 2);
        a.push(&stereo_sine(rate, 1000.0, -12.0, 1.0));
        let f = a.frames[a.frames.len() / 2];
        let (band, &val) = f.spectrum.iter().enumerate().max_by_key(|(_, v)| **v).unwrap();
        let edges = log_edges(SPECTRUM_BANDS, SPECTRUM_MIN_HZ, SPECTRUM_MAX_HZ);
        assert!(edges[band].0 <= 1000.0 && edges[band].1 >= 1000.0, "band {band} {:?}", edges[band]);
        let db = SPECTRUM_FLOOR_DB * (1.0 - val as f32 / 255.0);
        assert!((db + 12.0).abs() < 1.5, "read {db} dBFS");
        assert!((f.peak[0] - 10f32.powf(-12.0 / 20.0)).abs() < 0.01);
        assert!((f.corr - 1.0).abs() < 1e-3);
    }
}
