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
    /// A shared output (sound server or ALSA plug device) was chosen, so
    /// exclusive access was never attempted.
    SharedChosen,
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
    pub sample_format: cpal::SampleFormat,
    pub device_name: String,
}

/// Formats the render callback can write, best first. Float passes the
/// engine's samples through untouched; the integer formats are what raw
/// hardware usually takes.
const FORMATS: [cpal::SampleFormat; 4] = [
    cpal::SampleFormat::F32,
    cpal::SampleFormat::I32,
    cpal::SampleFormat::I16,
    cpal::SampleFormat::U16,
];

/// The best config at exactly `rate` and `channels`, if the device has one.
fn native_config(device: &cpal::Device, rate: u32, channels: u16) -> Option<cpal::SupportedStreamConfig> {
    let ranges: Vec<_> = device.supported_output_configs().ok()?.collect();
    FORMATS.iter().find_map(|&fmt| {
        ranges
            .iter()
            .find(|c| {
                c.sample_format() == fmt
                    && c.channels() == channels
                    && rate >= c.min_sample_rate().0
                    && rate <= c.max_sample_rate().0
            })
            .map(|c| c.with_sample_rate(cpal::SampleRate(rate)))
    })
}

/// Name of the audio host API cpal is using (ALSA, WASAPI, CoreAudio...).
pub fn host_name() -> String {
    cpal::default_host().id().name().to_string()
}

/// Opens the output the user picked, or the best automatic choice.
///
/// `preferred` is a device name from `list_output_devices`, or None for
/// automatic. Exclusive access is only ever attempted on a device the
/// user picked by name: probing every raw card automatically can grab an
/// idle HDMI output and play perfectly into silence.
pub fn negotiate_output(
    native_rate: u32,
    native_channels: u16,
    depth: SourceFormat,
    preferred: Option<&str>,
) -> Result<NegotiatedOutput> {
    #[cfg(target_os = "windows")]
    {
        // See the windows_exclusive module doc comment: negotiation is
        // drafted but there's no working exclusive render path yet.
        let _ = windows_exclusive::try_exclusive(native_rate, native_channels, depth);
        return shared_output(native_rate, native_channels, preferred, FallbackReason::UnsupportedFormat);
    }

    #[cfg(target_os = "linux")]
    {
        if let Some(name) = preferred.filter(|n| is_raw_alsa(n)) {
            if let Some(out) = linux_exclusive::try_exclusive(name, native_rate, native_channels, depth) {
                return Ok(out);
            }
            // The card is busy or can't take this format: play through the
            // sound server rather than not at all.
            return shared_output(native_rate, native_channels, None, FallbackReason::ExclusiveDenied);
        }
        return shared_output(native_rate, native_channels, preferred, FallbackReason::SharedChosen);
    }

    // macOS (or anything else): no exclusive-mode attempt implemented.
    #[allow(unreachable_code)]
    shared_output(native_rate, native_channels, preferred, FallbackReason::UnsupportedFormat)
}

/// Raw ALSA hardware PCMs: opening one bypasses every mixer.
pub fn is_raw_alsa(name: &str) -> bool {
    name.starts_with("hw:") || name.starts_with("plughw:")
}

/// Lists every output device cpal can see, sound-server routes first.
pub fn list_output_devices() -> Vec<String> {
    let host = cpal::default_host();
    let mut names: Vec<String> = match host.output_devices() {
        Ok(devices) => devices.filter_map(|d| d.name().ok()).filter(|n| n != "null").collect(),
        Err(_) => Vec::new(),
    };
    names.sort_by_key(|n| route_rank(n));
    names.dedup();
    names
}

/// Sort key: sound servers, then the ALSA default, then everything else
/// in the host's own order.
fn route_rank(name: &str) -> u8 {
    match name {
        "pipewire" => 0,
        "pulse" => 1,
        "default" => 2,
        _ => 3,
    }
}

fn find_device(host: &cpal::Host, name: &str) -> Option<cpal::Device> {
    host.output_devices()
        .ok()?
        .find(|d| d.name().map(|n| n == name).unwrap_or(false))
}

/// The device used when nothing is picked. On Linux the ALSA `default`
/// PCM is not always the desktop's output: without the PipeWire/Pulse
/// ALSA plugin it is simply card 0, which is often HDMI. Prefer the sound
/// server's own PCM when it exists, so the app follows the system's
/// chosen output like every other desktop app.
fn automatic_device(host: &cpal::Host) -> Option<cpal::Device> {
    #[cfg(target_os = "linux")]
    {
        if let Ok(devices) = host.output_devices() {
            let mut best: Option<(u8, cpal::Device)> = None;
            for d in devices {
                let Ok(name) = d.name() else { continue };
                let rank = route_rank(&name);
                if rank < 2 && best.as_ref().map_or(true, |(r, _)| rank < *r) {
                    best = Some((rank, d));
                }
            }
            if let Some((_, d)) = best {
                return Some(d);
            }
        }
    }
    host.default_output_device()
}

fn shared_output(
    native_rate: u32,
    native_channels: u16,
    preferred: Option<&str>,
    reason: FallbackReason,
) -> Result<NegotiatedOutput> {
    let host = cpal::default_host();
    let picked = preferred.and_then(|name| {
        let d = find_device(&host, name);
        if d.is_none() {
            eprintln!("[audio] output {name:?} is gone; using the automatic choice");
        }
        d
    });
    let device = match picked {
        Some(d) => d,
        None => automatic_device(&host).ok_or_else(|| anyhow::anyhow!("no audio output device found on this host"))?,
    };

    // Ask for the native rate when the device takes it directly; otherwise
    // use the device's own default and let the engine resample.
    let fallback = device.default_output_config()?;
    let supported = native_config(&device, native_rate, native_channels)
        .or_else(|| native_config(&device, native_rate, fallback.channels()))
        .unwrap_or(fallback);
    if !FORMATS.contains(&supported.sample_format()) {
        anyhow::bail!("the output only takes {:?} samples", supported.sample_format());
    }
    let sample_format = supported.sample_format();
    let config = supported.config();

    let device_name = device.name().unwrap_or_else(|_| "<unknown>".to_string());
    eprintln!(
        "[audio] output: {device_name} (shared, {} Hz, {} ch, {sample_format:?}; {reason:?})",
        config.sample_rate.0, config.channels
    );
    Ok(NegotiatedOutput {
        tier: FidelityTier::BestEffort { reason },
        device,
        config,
        sample_format,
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
    /// Opens the named raw device at the file's native rate. Only one
    /// process can hold a raw hw: device, so a successful open is
    /// exclusive by construction; a sound server holding the card makes
    /// it fail, and the caller falls back to shared output.
    pub fn try_exclusive(
        name: &str,
        native_rate: u32,
        native_channels: u16,
        depth: SourceFormat,
    ) -> Option<NegotiatedOutput> {
        let host = cpal::default_host();
        let device = find_device(&host, name)?;
        let Some(supported) = native_config(&device, native_rate, native_channels) else {
            eprintln!("[audio] {name} can't run at {native_rate} Hz / {native_channels} ch; using shared output");
            return None;
        };
        let sample_format = supported.sample_format();
        let config: cpal::StreamConfig = supported.config();

        // Probe: a busy card fails here. Retry once, since a sound server
        // can take a moment to release a card it just suspended.
        for attempt in 0..2 {
            let probe = device.build_output_stream_raw(&config, sample_format, |_: &mut cpal::Data, _| {}, |_| {}, None);
            match probe {
                Ok(stream) => {
                    drop(stream);
                    eprintln!("[audio] output: {name} (exclusive, {native_rate} Hz, {sample_format:?})");
                    return Some(NegotiatedOutput {
                        tier: FidelityTier::ExclusiveBitPerfect { rate: native_rate, depth },
                        device,
                        config,
                        sample_format,
                        device_name: name.to_string(),
                    });
                }
                Err(e) if attempt == 0 => {
                    eprintln!("[audio] {name} busy ({e}); retrying");
                    std::thread::sleep(Duration::from_millis(150));
                }
                Err(e) => eprintln!("[audio] {name} unavailable ({e}); using shared output"),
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
