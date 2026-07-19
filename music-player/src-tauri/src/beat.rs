use rustfft::{num_complex::Complex, Fft, FftPlanner};
use std::sync::Arc;

const WINDOW: usize = 1024;
const HOP: usize = 512;

const BASS_HZ: (f32, f32) = (20.0, 150.0);
const MID_HZ: (f32, f32) = (150.0, 2000.0);
const TREBLE_HZ: (f32, f32) = (2000.0, 8000.0);
const WHITENING_WINDOW_SECS: f32 = 2.0;
const HIT_THRESHOLD: f32 = 2.5;
const REFRACTORY_SECS: f32 = 0.08;
const EPSILON: f32 = 1e-6;

fn bin_range(sample_rate: u32, lo_hz: f32, hi_hz: f32, fft_len: usize) -> (usize, usize) {
    let bin_hz = sample_rate as f32 / fft_len as f32;
    let lo = (lo_hz / bin_hz).max(1.0) as usize;
    let hi = ((hi_hz / bin_hz) as usize).max(lo + 1);
    (lo, hi)
}

fn hann_window(len: usize) -> Vec<f32> {
    (0..len)
        .map(|i| 0.5 - 0.5 * (2.0 * std::f32::consts::PI * i as f32 / (len - 1) as f32).cos())
        .collect()
}

#[derive(Clone, Copy)]
struct BandDetector {
    energy_prev: f32,
    flux_avg: f32,
    last_hit_time: f32,
}

impl BandDetector {
    fn new() -> Self {
        Self {
            energy_prev: 0.0,
            flux_avg: EPSILON,
            last_hit_time: -REFRACTORY_SECS,
        }
    }

    fn update(&mut self, energy_now: f32, now: f32, dt: f32) -> f32 {
        let flux = (energy_now - self.energy_prev).max(0.0);
        self.energy_prev = energy_now;
        self.flux_avg += (flux - self.flux_avg) * (dt / WHITENING_WINDOW_SECS).min(1.0);
        let normalized = flux / (self.flux_avg + EPSILON);
        if normalized > HIT_THRESHOLD && now - self.last_hit_time > REFRACTORY_SECS {
            self.last_hit_time = now;
            normalized
        } else {
            0.0
        }
    }
}

/// Incremental bass/mid/treble energy plus per-band onset analysis, fed
/// chunk-by-chunk as the streaming decoder produces samples. Magnitude is
/// still exposed for continuous shapes; independently-whitened spectral
/// flux is exposed separately for hit flashes so treble percussion no
/// longer has to compete with bass loudness.
pub struct BandAnalyzer {
    channels: u16,
    fft: Arc<dyn Fft<f32>>,
    window: Vec<f32>,
    bass_range: (usize, usize),
    mid_range: (usize, usize),
    treble_range: (usize, usize),
    hop_secs: f64,
    carry: Vec<f32>,
    bass_peak: f32,
    mid_peak: f32,
    treble_peak: f32,
    detectors: [BandDetector; 3],
    elapsed_secs: f32,
    pub bass: Vec<f32>,
    pub mid: Vec<f32>,
    pub treble: Vec<f32>,
    pub bass_hit: Vec<f32>,
    pub mid_hit: Vec<f32>,
    pub treble_hit: Vec<f32>,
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
            detectors: [
                BandDetector::new(),
                BandDetector::new(),
                BandDetector::new(),
            ],
            elapsed_secs: 0.0,
            bass: Vec::new(),
            mid: Vec::new(),
            treble: Vec::new(),
            bass_hit: Vec::new(),
            mid_hit: Vec::new(),
            treble_hit: Vec::new(),
        }
    }

    pub fn hop_secs(&self) -> f64 {
        self.hop_secs
    }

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

            let raw = [
                energy(self.bass_range),
                energy(self.mid_range),
                energy(self.treble_range),
            ];
            let hits = [
                self.detectors[0].update(raw[0], self.elapsed_secs, self.hop_secs as f32),
                self.detectors[1].update(raw[1], self.elapsed_secs, self.hop_secs as f32),
                self.detectors[2].update(raw[2], self.elapsed_secs, self.hop_secs as f32),
            ];

            self.bass_peak = (self.bass_peak * 0.999).max(raw[0]);
            self.mid_peak = (self.mid_peak * 0.999).max(raw[1]);
            self.treble_peak = (self.treble_peak * 0.999).max(raw[2]);

            self.bass.push((raw[0] / self.bass_peak).clamp(0.0, 1.0));
            self.mid.push((raw[1] / self.mid_peak).clamp(0.0, 1.0));
            self.treble
                .push((raw[2] / self.treble_peak).clamp(0.0, 1.0));
            self.bass_hit.push((hits[0] / 8.0).clamp(0.0, 1.0));
            self.mid_hit.push((hits[1] / 8.0).clamp(0.0, 1.0));
            self.treble_hit.push((hits[2] / 8.0).clamp(0.0, 1.0));

            self.elapsed_secs += self.hop_secs as f32;
            pos += HOP;
        }

        if pos > 0 {
            self.carry.drain(0..pos);
        }
    }
}
