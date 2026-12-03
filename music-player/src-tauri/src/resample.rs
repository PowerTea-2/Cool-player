//! Sample-rate conversion for when the output device can't run at the
//! file's native rate (shared-mode WASAPI only offers the mixer's rate;
//! some ALSA devices are fixed-rate). Runs on the decode thread, before
//! samples enter the ring buffer — never in the render callback.
//!
//! Without this, a 44.1 kHz file on a 48 kHz device plays ~9% fast and
//! sharp. Any path that uses it is, by definition, not bit-perfect, and
//! the diagnostics say so.

use anyhow::{anyhow, Result};
use rubato::{FftFixedInOut, Resampler as _};

pub struct Resampler {
    inner: FftFixedInOut<f32>,
    channels: usize,
    /// Planar input waiting for a full chunk.
    pending: Vec<Vec<f32>>,
    /// Output frames still to drop to cancel the filter's delay.
    skip: usize,
    ratio: f64,
    in_frames: u64,
    out_frames: u64,
}

impl Resampler {
    pub fn new(in_rate: u32, out_rate: u32, channels: u16) -> Result<Self> {
        let channels = channels.max(1) as usize;
        let inner = FftFixedInOut::<f32>::new(in_rate as usize, out_rate as usize, 1024, channels)
            .map_err(|e| anyhow!("resampler: {e}"))?;
        let skip = inner.output_delay();
        Ok(Self {
            inner,
            channels,
            pending: vec![Vec::new(); channels],
            skip,
            ratio: out_rate as f64 / in_rate as f64,
            in_frames: 0,
            out_frames: 0,
        })
    }

    /// Feeds interleaved input; returns whatever interleaved output is ready.
    pub fn process(&mut self, interleaved: &[f32]) -> Vec<f32> {
        for frame in interleaved.chunks_exact(self.channels) {
            for (ch, &s) in frame.iter().enumerate() {
                self.pending[ch].push(s);
            }
        }
        self.in_frames += (interleaved.len() / self.channels) as u64;
        let mut out = Vec::new();
        loop {
            let need = self.inner.input_frames_next();
            if self.pending[0].len() < need {
                break;
            }
            let chunk: Vec<Vec<f32>> = self.pending.iter_mut().map(|p| p.drain(..need).collect()).collect();
            if let Ok(res) = self.inner.process(&chunk, None) {
                self.interleave_into(&res, &mut out);
            }
        }
        out
    }

    /// Pushes out the remaining input plus the filter tail at end of stream,
    /// so the output is exactly as long as the input (in time).
    pub fn flush(&mut self) -> Vec<f32> {
        let expected = (self.in_frames as f64 * self.ratio).round() as u64;
        let mut out = Vec::new();
        let mut first = true;
        // Zero-padded chunks until the delayed tail has come out.
        while self.out_frames < expected {
            let rest: Vec<Vec<f32>> = self.pending.iter_mut().map(std::mem::take).collect();
            let res = if first {
                self.inner.process_partial(Some(&rest), None)
            } else {
                self.inner.process_partial::<Vec<f32>>(None, None)
            };
            first = false;
            match res {
                Ok(res) => self.interleave_into(&res, &mut out),
                Err(_) => break,
            }
        }
        let surplus = self.out_frames.saturating_sub(expected) as usize;
        out.truncate(out.len() - surplus.min(out.len() / self.channels) * self.channels);
        self.out_frames = expected;
        out
    }

    fn interleave_into(&mut self, planar: &[Vec<f32>], out: &mut Vec<f32>) {
        let frames = planar.first().map(|c| c.len()).unwrap_or(0);
        let start = self.skip.min(frames);
        self.skip -= start;
        self.out_frames += (frames - start) as u64;
        out.reserve((frames - start) * self.channels);
        for i in start..frames {
            for ch in planar {
                out.push(ch[i]);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 1 kHz at 44.1 kHz -> 48 kHz must stay 1 kHz, keep its level, and
    /// keep the stream length in proportion.
    #[test]
    fn converts_rate_without_changing_pitch_or_level() {
        let (fin, fout) = (44_100u32, 48_000u32);
        let secs = 2.0;
        let n = (fin as f64 * secs) as usize;
        let input: Vec<f32> = (0..n)
            .flat_map(|i| {
                let s = 0.5 * (2.0 * std::f32::consts::PI * 1000.0 * i as f32 / fin as f32).sin();
                [s, s]
            })
            .collect();
        let mut r = Resampler::new(fin, fout, 2).unwrap();
        let mut out = Vec::new();
        for chunk in input.chunks(4096 * 2) {
            out.extend(r.process(chunk));
        }
        out.extend(r.flush());
        let frames = out.len() / 2;
        let expected = (fout as f64 * secs) as usize;
        assert!((frames as i64 - expected as i64).abs() < 64, "{frames} vs {expected}");

        // Pitch: count rising zero crossings over the steady middle second.
        let left: Vec<f32> = out.chunks_exact(2).map(|f| f[0]).collect();
        let mid = &left[fout as usize / 2..fout as usize * 3 / 2];
        let crossings = mid.windows(2).filter(|w| w[0] < 0.0 && w[1] >= 0.0).count();
        assert!((crossings as i64 - 1000).abs() <= 2, "{crossings} Hz");
        let peak = mid.iter().fold(0.0f32, |a, &b| a.max(b.abs()));
        assert!((peak - 0.5).abs() < 0.01, "peak {peak}");
    }
}
