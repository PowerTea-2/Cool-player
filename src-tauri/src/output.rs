//! The open audio stream: cpal on desktops, AAudio on Android. The engine
//! renders 32-bit float either way and never sees which one it is.

use crate::fidelity::NegotiatedOutput;
use anyhow::Result;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

/// Sample formats the render callback can write, best first. Float passes
/// the engine's samples through untouched; the integer formats are what raw
/// hardware usually takes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Format {
    F32,
    I32,
    I16,
    U16,
}

impl Format {
    /// Integer bits the format carries. The engine's samples are f32
    /// throughout, so 24 is the ceiling on every path; a 32-bit integer
    /// device doesn't raise it.
    pub fn bits(self) -> u32 {
        match self {
            Format::F32 | Format::I32 => 24,
            Format::I16 | Format::U16 => 16,
        }
    }

    pub fn is_integer(self) -> bool {
        self != Format::F32
    }

    pub fn name(self) -> &'static str {
        match self {
            Format::F32 => "32-bit float",
            Format::I32 => "32-bit integer",
            Format::I16 => "16-bit integer",
            Format::U16 => "16-bit unsigned",
        }
    }
}

/// Opens and starts the stream. `render` fills interleaved frames from the
/// audio thread: it must not block. `lost` is set when the stream has
/// stopped for good and has to be opened again.
pub fn open(out: &NegotiatedOutput, render: impl FnMut(&mut [f32]) + Send + 'static, lost: Arc<AtomicBool>) -> Result<Stream> {
    platform::open(out, render, lost)
}

pub use platform::Stream;

#[cfg(not(target_os = "android"))]
mod platform {
    use super::*;
    use cpal::traits::{DeviceTrait, StreamTrait};

    pub struct Stream {
        _stream: cpal::Stream,
    }

    impl Stream {
        /// Whether a paused stream should be stopped to save power. Desktop
        /// streams stay open, so resuming is immediate and an exclusive card
        /// stays held.
        pub const SUSPENDS: bool = false;
        pub fn suspend(&self) {}
        pub fn resume(&self) {}
        /// Frames written but not heard yet, where the system tells.
        pub fn latency_frames(&self) -> Option<f64> {
            None
        }
    }

    pub fn open(out: &NegotiatedOutput, mut render: impl FnMut(&mut [f32]) + Send + 'static, _lost: Arc<AtomicBool>) -> Result<Stream> {
        let config = cpal::StreamConfig {
            channels: out.channels,
            sample_rate: cpal::SampleRate(out.sample_rate),
            buffer_size: cpal::BufferSize::Default,
        };
        let stream = match out.format {
            Format::F32 => out.device.build_output_stream(&config, move |data: &mut [f32], _| render(data), log_error, None)?,
            Format::I32 => converting::<i32>(&out.device, &config, render)?,
            Format::I16 => converting::<i16>(&out.device, &config, render)?,
            Format::U16 => converting::<u16>(&out.device, &config, render)?,
        };
        stream.play()?;
        Ok(Stream { _stream: stream })
    }

    fn log_error(err: cpal::StreamError) {
        crate::log!("[audio] stream error: {err}");
    }

    /// Integer devices get the engine's floats converted on the way out,
    /// which is exact for integer sources at unity gain.
    fn converting<T>(device: &cpal::Device, config: &cpal::StreamConfig, mut render: impl FnMut(&mut [f32]) + Send + 'static) -> Result<cpal::Stream>
    where
        T: cpal::SizedSample + cpal::FromSample<f32>,
    {
        // Sized for any sane device buffer; grows once if a driver asks for more.
        let mut scratch = vec![0.0f32; 1 << 15];
        Ok(device.build_output_stream(
            config,
            move |data: &mut [T], _| {
                if scratch.len() < data.len() {
                    scratch.resize(data.len(), 0.0);
                }
                let buf = &mut scratch[..data.len()];
                render(buf);
                for (out, &s) in data.iter_mut().zip(buf.iter()) {
                    *out = T::from_sample(s.clamp(-1.0, 1.0));
                }
            },
            log_error,
            None,
        )?)
    }
}

/// AAudio, in its power-saving mode: the system gives the stream its deepest
/// buffer and wakes the app rarely, which is what makes hours of playback
/// with the screen off cheap. The latency that costs is measured and taken
/// off the playhead, so the visuals and lyrics stay with the sound.
#[cfg(target_os = "android")]
mod platform {
    use super::*;
    use ndk::audio::{AudioCallbackResult, AudioFormat, AudioPerformanceMode, AudioStream, AudioStreamBuilder, Clockid};
    use std::sync::atomic::Ordering;

    pub struct Stream {
        stream: AudioStream,
        rate: f64,
    }

    impl Stream {
        pub const SUSPENDS: bool = true;

        pub fn suspend(&self) {
            if let Err(e) = self.stream.request_pause() {
                crate::log!("[audio] pause failed: {e}");
            }
        }

        pub fn resume(&self) {
            if let Err(e) = self.stream.request_start() {
                crate::log!("[audio] start failed: {e}");
            }
        }

        pub fn latency_frames(&self) -> Option<f64> {
            // Fails for the first moments after a start; the caller keeps
            // the last figure.
            let heard = self.stream.timestamp(Clockid::Monotonic).ok()?;
            let mut now = libc::timespec { tv_sec: 0, tv_nsec: 0 };
            // SAFETY: a plain out-parameter.
            unsafe { libc::clock_gettime(libc::CLOCK_MONOTONIC, &mut now) };
            let now = now.tv_sec as i64 * 1_000_000_000 + now.tv_nsec as i64;
            let since = (now - heard.time_nanoseconds) as f64 / 1e9 * self.rate;
            let behind = self.stream.frames_written() as f64 - (heard.frame_position as f64 + since);
            // Anything outside this is a clock still settling.
            (0.0..self.rate * 2.0).contains(&behind).then_some(behind)
        }
    }

    pub fn open(out: &NegotiatedOutput, mut render: impl FnMut(&mut [f32]) + Send + 'static, lost: Arc<AtomicBool>) -> Result<Stream> {
        let channels = out.channels as usize;
        let stream = AudioStreamBuilder::new()?
            .sample_rate(out.sample_rate as i32)
            .channel_count(out.channels as i32)
            .format(AudioFormat::PCM_Float)
            .performance_mode(AudioPerformanceMode::PowerSaving)
            .data_callback(Box::new(move |_, data, frames| {
                // SAFETY: AAudio hands over `frames` interleaved float frames.
                let buf = unsafe { std::slice::from_raw_parts_mut(data.cast::<f32>(), frames as usize * channels) };
                render(buf);
                AudioCallbackResult::Continue
            }))
            .error_callback(Box::new(move |_, e| {
                // Usually the route went away: headphones out, Bluetooth off.
                crate::log!("[audio] stream lost: {e}");
                lost.store(true, Ordering::Release);
            }))
            .open_stream()?;
        stream.request_start()?;
        Ok(Stream { stream, rate: out.sample_rate as f64 })
    }
}
