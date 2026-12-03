use crate::decode::SourceFormat;
use anyhow::Result;
use cpal::traits::{DeviceTrait, HostTrait};
use std::time::Duration;

/// Resolved once per output session, stored alongside whatever track(s)
/// play through that session. `depth` reflects the *track's* source bit
/// depth for UI/informational purposes — internally we always negotiate
/// f32 with the OS (our decode pipeline is entirely f32 by the time it
/// reaches here), which still satisfies the substantive bit-perfect
/// guarantee — native sample rate, no OS resampling or mixing — even
/// though the wire format isn't literally the source's original integer
/// representation. What actually defines the tier is whether the OS
/// granted exclusive/native-rate access, not the in-memory sample type.
#[derive(Clone, Copy, Debug)]
pub enum FidelityTier {
    ExclusiveBitPerfect { rate: u32, depth: SourceFormat },
    BestEffort { reason: FallbackReason },
}

#[derive(Clone, Copy, Debug)]
pub enum FallbackReason {
    /// Attempted exclusive access (including the retry) and the OS/hardware
    /// refused it — most commonly because PipeWire/PulseAudio/WASAPI's own
    /// shared-mode client already holds the device.
    ExclusiveDenied,
    /// No exclusive-mode attempt reached a working render path for this
    /// platform. Currently: macOS (no CoreAudio-exclusive code exists here
    /// at all) and Windows (negotiation is drafted in `windows_exclusive`,
    /// but there's no working WASAPI-exclusive render loop wired up yet —
    /// see that module's doc comment).
    UnsupportedFormat,
}

/// What `negotiate_output` hands back: the tier (for the UI badge and for
/// choosing which volume path applies — see main.rs) plus the concrete
/// cpal device/config the engine should actually open a stream on.
pub struct NegotiatedOutput {
    pub tier: FidelityTier,
    pub device: cpal::Device,
    pub config: cpal::StreamConfig,
    pub device_name: String,
}

/// Name of the audio host API cpal is using (ALSA, WASAPI, CoreAudio...).
pub fn host_name() -> String {
    cpal::default_host().id().name().to_string()
}

pub fn negotiate_output(native_rate: u32, native_channels: u16, depth: SourceFormat) -> Result<NegotiatedOutput> {
    #[cfg(target_os = "windows")]
    {
        // See the windows_exclusive module doc comment: negotiation is
        // drafted but there's no working exclusive render path yet, so
        // this never actually returns Some. No retry here since that
        // would just re-run the same not-yet-functional check twice.
        let _ = windows_exclusive::try_exclusive(native_rate, native_channels, depth);
        return best_effort_fallback(native_rate, native_channels, FallbackReason::UnsupportedFormat);
    }

    #[cfg(target_os = "linux")]
    {
        if let Some(out) = linux_exclusive::try_exclusive(native_rate, native_channels, depth) {
            return Ok(out);
        }
        std::thread::sleep(Duration::from_millis(150));
        if let Some(out) = linux_exclusive::try_exclusive(native_rate, native_channels, depth) {
            return Ok(out);
        }
        return best_effort_fallback(native_rate, native_channels, FallbackReason::ExclusiveDenied);
    }

    // macOS (or anything else): no exclusive-mode attempt implemented.
    #[allow(unreachable_code)]
    best_effort_fallback(native_rate, native_channels, FallbackReason::UnsupportedFormat)
}

/// Lists every output device cpal can see, for diagnosing "no audio but
/// other apps work fine" — compare against the "[audio] output: ..." line
/// logged to the terminal when a track loads, to see if the wrong device
/// got picked.
pub fn list_output_devices() -> Vec<String> {
    let host = cpal::default_host();
    match host.output_devices() {
        Ok(devices) => devices.filter_map(|d| d.name().ok()).collect(),
        Err(_) => Vec::new(),
    }
}

fn best_effort_fallback(
    native_rate: u32,
    native_channels: u16,
    reason: FallbackReason,
) -> Result<NegotiatedOutput> {
    let host = cpal::default_host();
    let device = host
        .default_output_device()
        .ok_or_else(|| anyhow::anyhow!("no audio output device found on this host"))?;

    // Let the OS pick/convert rate and format here — that's the whole
    // point of BestEffort. We still prefer requesting the native rate if
    // the shared-mode default happens to support it directly (no harm in
    // asking), but fall back to the device's own default config otherwise.
    let config = match device
        .supported_output_configs()?
        .find(|c| {
            c.channels() == native_channels
                && native_rate >= c.min_sample_rate().0
                && native_rate <= c.max_sample_rate().0
        })
        .map(|range| range.with_sample_rate(cpal::SampleRate(native_rate)).config())
    {
        Some(config) => config,
        None => device.default_output_config()?.config(),
    };

    let device_name = device.name().unwrap_or_else(|_| "<unknown>".to_string());
    eprintln!("[audio] output: {device_name} (BestEffort: {reason:?})");
    Ok(NegotiatedOutput {
        tier: FidelityTier::BestEffort { reason },
        device,
        config,
        device_name,
    })
}

#[cfg(target_os = "linux")]
mod linux_exclusive {
    use super::*;

    /// On Linux there's no separate "exclusive mode" API call the way
    /// WASAPI has one — cpal's ALSA backend, when given a *raw* hardware
    /// device (`hw:...`/`plughw:...`, as opposed to `default`, which is
    /// typically already routed through dmix/PipeWire/PulseAudio), gets
    /// exclusive access as a natural consequence of ALSA's own semantics:
    /// only one process can open a raw hw: device at a time. If PipeWire
    /// or PulseAudio currently holds the card, opening it directly here
    /// simply fails — which is exactly the signal this function is
    /// checking for.
    pub fn try_exclusive(
        native_rate: u32,
        native_channels: u16,
        depth: SourceFormat,
    ) -> Option<NegotiatedOutput> {
        let host = cpal::default_host();
        let devices = host.output_devices().ok()?;

        for device in devices {
            let Ok(name) = device.name() else { continue };
            if !(name.starts_with("hw:") || name.starts_with("plughw:")) {
                continue;
            }

            let Ok(configs) = device.supported_output_configs() else {
                continue;
            };
            let Some(range) = configs.into_iter().find(|c| {
                c.channels() == native_channels
                    && native_rate >= c.min_sample_rate().0
                    && native_rate <= c.max_sample_rate().0
            }) else {
                continue;
            };
            let config: cpal::StreamConfig =
                range.with_sample_rate(cpal::SampleRate(native_rate)).config();

            // The real test: can we actually open it? A busy raw hw: device
            // errors here rather than at some later, harder-to-recover point.
            // This is only a probe — the caller builds the real stream on
            // the returned device/config; there's a small window between
            // this probe closing and the real stream opening where another
            // process could in principle grab the device first, but that's
            // an acceptable, very unlikely race for this use case.
            let probe = device.build_output_stream(&config, |_: &mut [f32], _| {}, |_| {}, None);
            match probe {
                Ok(stream) => {
                    drop(stream);
                    eprintln!(
                        "[audio] output: {name} (ExclusiveBitPerfect, {native_rate}Hz)"
                    );
                    return Some(NegotiatedOutput {
                        tier: FidelityTier::ExclusiveBitPerfect {
                            rate: native_rate,
                            depth,
                        },
                        device,
                        config,
                        device_name: name,
                    });
                }
                Err(_) => continue,
            }
        }

        None
    }
}

// Windows exclusive-mode via the `wasapi` crate — cpal has never
// implemented WASAPI exclusive mode itself (open feature requests since
// 2016), so this would need to bypass cpal entirely for both negotiation
// and playback.
//
// Status: negotiation logic only, NOT wired to a working render path.
// WASAPI exclusive mode requires driving its own COM render loop
// (GetBuffer/ReleaseBuffer against the AudioClient, event- or poll-driven)
// completely separately from cpal's build_output_stream — cpal cannot
// drive a stream opened this way. Actually implementing that loop is
// substantial additional COM-interop code, and there is no Windows machine
// or toolchain available anywhere in this project's development to write
// and verify it against. Returning a device cpal *can* open while
// claiming ExclusiveBitPerfect would be worse than not attempting this at
// all — decode/UI would proceed normally while producing no audio, exactly
// the class of silent failure this project has already hit once with a
// real bug (see README). So: this negotiates and confirms the OS *would*
// grant exclusive access, then honestly returns `None`, letting the
// caller's normal retry/fallback land on BestEffort — a working shared-mode
// stream — rather than a broken claim of bit-perfect. Finishing this
// (the actual render loop) is flagged as follow-up work, not done here.
#[cfg(target_os = "windows")]
mod windows_exclusive {
    use super::*;
    use wasapi::{Direction, SampleType, ShareMode, WaveFormat};

    pub fn try_exclusive(
        native_rate: u32,
        native_channels: u16,
        _depth: SourceFormat,
    ) -> Option<NegotiatedOutput> {
        wasapi::initialize_mta().ok()?;
        let device = wasapi::get_default_device(&Direction::Render).ok()?;
        let mut audio_client = device.get_iaudioclient().ok()?;

        let wave_format = WaveFormat::new(
            32,
            32,
            &SampleType::Float,
            native_rate as usize,
            native_channels as usize,
            None,
        );

        // This confirms whether the OS would grant exclusive access at all
        // (a real, meaningful check) — but see the module comment above for
        // why a successful result here still doesn't return
        // ExclusiveBitPerfect: there's no render loop on the other end of
        // it yet.
        let _ = audio_client.initialize_client(
            &wave_format,
            0,
            &Direction::Render,
            &ShareMode::Exclusive,
            false,
        );

        None
    }
}
