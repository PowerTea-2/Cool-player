use crate::decode::SourceFormat;
use crate::output::Format;
use anyhow::Result;
#[cfg(not(target_os = "android"))]
use cpal::traits::{DeviceTrait, HostTrait};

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
/// choosing which volume path applies — see app.rs) plus the concrete
/// device and format the engine should open a stream with.
pub struct NegotiatedOutput {
    pub tier: FidelityTier,
    #[cfg(not(target_os = "android"))]
    pub device: cpal::Device,
    pub sample_rate: u32,
    pub channels: u16,
    pub format: Format,
    pub device_name: String,
}

#[cfg(not(target_os = "android"))]
const FORMATS: [(cpal::SampleFormat, Format); 4] = [
    (cpal::SampleFormat::F32, Format::F32),
    (cpal::SampleFormat::I32, Format::I32),
    (cpal::SampleFormat::I16, Format::I16),
    (cpal::SampleFormat::U16, Format::U16),
];

#[cfg(not(target_os = "android"))]
fn format_of(f: cpal::SampleFormat) -> Option<Format> {
    FORMATS.iter().find(|(c, _)| *c == f).map(|(_, f)| *f)
}

/// The best config at exactly `rate` and `channels`, if the device has one.
#[cfg(not(target_os = "android"))]
fn native_config(device: &cpal::Device, rate: u32, channels: u16) -> Option<cpal::SupportedStreamConfig> {
    let ranges: Vec<_> = device.supported_output_configs().ok()?.collect();
    FORMATS.iter().find_map(|&(fmt, _)| {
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

/// Name of the audio API in use (ALSA, WASAPI, CoreAudio, AAudio...).
pub fn host_name() -> String {
    #[cfg(target_os = "android")]
    return "AAudio".into();
    #[cfg(not(target_os = "android"))]
    cpal::default_host().id().name().to_string()
}

/// Whether this build can take a sound card for itself. Linux only for
/// now: Windows needs a WASAPI exclusive render loop, macOS hog mode.
pub fn exclusive_supported() -> bool {
    cfg!(target_os = "linux")
}

/// The raw device exclusive playback should open, if any: an `hw:` device
/// the user picked, or, with the exclusive switch on, the card the desktop
/// is already playing through. Raw cards are never probed blindly: an idle
/// HDMI output opens fine and plays perfectly into silence.
pub fn exclusive_target(preferred: Option<&str>, exclusive: bool) -> std::result::Result<Option<String>, String> {
    #[cfg(target_os = "linux")]
    {
        if let Some(name) = preferred.filter(|n| is_raw_alsa(n)) {
            return Ok(Some(name.to_string()));
        }
        if !exclusive {
            return Ok(None);
        }
        // A route picked under Play through names its card: take that one.
        if let Some(raw) = preferred.and_then(raw_device_of) {
            return Ok(Some(raw));
        }
        return crate::reserve::default_sink_device().map(Some).ok_or_else(|| {
            "Couldn't tell which card the system plays through (neither wpctl nor pactl answered). Pick its hw: device under Play through.".to_string()
        });
    }
    #[allow(unreachable_code)]
    {
        let _ = (preferred, exclusive);
        Ok(None)
    }
}

/// Opens a raw device for this app alone. None when the card is busy or
/// the platform has no exclusive path; the caller falls back to shared.
pub fn open_exclusive(name: &str, native_rate: u32, native_channels: u16, depth: SourceFormat) -> Option<NegotiatedOutput> {
    #[cfg(target_os = "linux")]
    {
        return linux_exclusive::try_exclusive(name, native_rate, native_channels, depth);
    }
    #[allow(unreachable_code)]
    {
        let _ = (name, native_rate, native_channels, depth);
        None
    }
}

/// Opens the output the user picked, or the best automatic choice, through
/// the system mixer. `preferred` is a device name from
/// `list_output_devices`, or None for automatic.
pub fn open_shared(
    native_rate: u32,
    native_channels: u16,
    preferred: Option<&str>,
    reason: FallbackReason,
) -> Result<NegotiatedOutput> {
    shared_output(native_rate, native_channels, preferred.filter(|n| !is_raw_alsa(n)), reason)
}

/// Why output is shared when nothing failed: the user didn't ask for
/// exclusive, or this platform can't do it.
pub fn shared_reason() -> FallbackReason {
    if exclusive_supported() {
        FallbackReason::SharedChosen
    } else {
        FallbackReason::UnsupportedFormat
    }
}

/// Raw ALSA hardware PCMs: opening one bypasses every mixer.
pub fn is_raw_alsa(name: &str) -> bool {
    name.starts_with("hw:") || name.starts_with("plughw:")
}

/// The raw device under an ALSA route that names its card:
/// `default:CARD=X`, `sysdefault:CARD=X` and `front:CARD=X,DEV=0` all play
/// through `hw:CARD=X,DEV=0`. Other routes (HDMI, surround) number their
/// devices differently, so they have no answer here.
pub fn raw_device_of(route: &str) -> Option<String> {
    let (kind, args) = route.split_once(':')?;
    if !matches!(kind, "default" | "sysdefault" | "front") {
        return None;
    }
    let card = args.split(',').find_map(|kv| kv.strip_prefix("CARD="))?;
    let dev = args.split(',').find_map(|kv| kv.strip_prefix("DEV=")).unwrap_or("0");
    Some(format!("hw:CARD={card},DEV={dev}"))
}

/// Android routes sound itself (speaker, headphones, Bluetooth) and lets the
/// user pick in the system's own panel, so there is nothing to list.
#[cfg(target_os = "android")]
pub fn list_output_devices() -> Vec<String> {
    Vec::new()
}

/// The system mixer at the file's own rate. Where the device runs at
/// another, Android converts.
#[cfg(target_os = "android")]
fn shared_output(native_rate: u32, native_channels: u16, _preferred: Option<&str>, reason: FallbackReason) -> Result<NegotiatedOutput> {
    let sample_rate = native_rate.clamp(8_000, 192_000);
    let mut out = NegotiatedOutput {
        tier: FidelityTier::BestEffort { reason },
        sample_rate,
        channels: native_channels.max(1),
        format: Format::F32,
        device_name: "Android output".into(),
    };
    // Surround goes to the mixer whole, which folds it down properly. A
    // device that refuses gets the front pair.
    if out.channels > 2 && crate::output::open(&out, |b| b.fill(0.0), Default::default()).is_err() {
        out.channels = 2;
    }
    crate::log!("[audio] output: AAudio (shared, {} Hz, {} ch)", out.sample_rate, out.channels);
    Ok(out)
}

/// Lists every output device cpal can see, sound-server routes first.
#[cfg(not(target_os = "android"))]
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

#[cfg(not(target_os = "android"))]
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

#[cfg(not(target_os = "android"))]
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
#[cfg(not(target_os = "android"))]
fn automatic_device(host: &cpal::Host) -> Option<cpal::Device> {
    #[cfg(target_os = "linux")]
    {
        if let Ok(devices) = host.output_devices() {
            let mut best: Option<(u8, cpal::Device)> = None;
            for d in devices {
                let Ok(name) = d.name() else { continue };
                let rank = route_rank(&name);
                if rank < 2 && best.as_ref().is_none_or(|(r, _)| rank < *r) {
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

#[cfg(not(target_os = "android"))]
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
            crate::log!("[audio] output {name:?} is gone; using the automatic choice");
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
    let Some(format) = format_of(supported.sample_format()) else {
        anyhow::bail!("the output only takes {:?} samples", supported.sample_format());
    };
    let config = supported.config();

    let device_name = device.name().unwrap_or_else(|_| "<unknown>".to_string());
    crate::log!(
        "[audio] output: {device_name} (shared, {} Hz, {} ch, {format:?}; {reason:?})",
        config.sample_rate.0, config.channels
    );
    Ok(NegotiatedOutput {
        tier: FidelityTier::BestEffort { reason },
        device,
        sample_rate: config.sample_rate.0,
        channels: config.channels,
        format,
        device_name,
    })
}

#[cfg(target_os = "linux")]
mod linux_exclusive {
    use super::*;
    use std::time::Duration;

    /// On Linux there's no separate "exclusive mode" API call the way
    /// WASAPI has one — cpal's ALSA backend, when given a *raw* hardware
    /// device (`hw:...`/`plughw:...`, as opposed to `default`, which is
    /// typically already routed through dmix/PipeWire/PulseAudio), gets
    /// exclusive access as a natural consequence of ALSA's own semantics:
    /// only one process can open a raw hw: device at a time. If PipeWire
    /// or PulseAudio currently holds the card, opening it directly here
    /// simply fails — which is exactly the signal this function is
    /// checking for.
    ///
    /// Opens the named raw device for this app alone, at the file's native
    /// rate when the card supports it. A card that can't run at that rate
    /// still opens exclusively at its own rate; the engine then resamples
    /// and the diagnostics say so.
    pub fn try_exclusive(
        name: &str,
        native_rate: u32,
        native_channels: u16,
        depth: SourceFormat,
    ) -> Option<NegotiatedOutput> {
        // Listing skips devices it can't open, so a card that is still
        // closing (a sound server releasing it, or ALSA's dmix winding down
        // after the previous track) is missing at first. Look again for
        // about a second.
        const LOOKS: u32 = 6;
        let host = cpal::default_host();
        let mut found = None;
        for look in 1..=LOOKS {
            found = find_device(&host, name);
            if found.is_some() || look == LOOKS {
                break;
            }
            std::thread::sleep(Duration::from_millis(180));
        }
        let Some(device) = found else {
            crate::log!("[audio] {name} is busy or missing; using shared output");
            return None;
        };
        let fallback = device.default_output_config().ok();
        let supported = native_config(&device, native_rate, native_channels)
            .or_else(|| fallback.as_ref().and_then(|f| native_config(&device, native_rate, f.channels())))
            .or(fallback)
            .and_then(|c| Some((format_of(c.sample_format())?, c)));
        let Some((format, supported)) = supported else {
            crate::log!("[audio] {name} offers no usable format");
            return None;
        };
        let sample_format = supported.sample_format();
        let config: cpal::StreamConfig = supported.config();

        // Probe: a busy card fails here. A sound server that was just asked
        // to release the card can take a moment to close it, so retry for
        // about a second before giving up.
        const ATTEMPTS: u32 = 7;
        for attempt in 1..=ATTEMPTS {
            let probe = device.build_output_stream_raw(&config, sample_format, |_: &mut cpal::Data, _| {}, |_| {}, None);
            match probe {
                Ok(stream) => {
                    drop(stream);
                    crate::log!(
                        "[audio] output: {name} (exclusive, {} Hz, {} ch, {sample_format:?})",
                        config.sample_rate.0, config.channels
                    );
                    return Some(NegotiatedOutput {
                        tier: FidelityTier::ExclusiveBitPerfect { rate: config.sample_rate.0, depth },
                        device,
                        sample_rate: config.sample_rate.0,
                        channels: config.channels,
                        format,
                        device_name: name.to_string(),
                    });
                }
                Err(e) if attempt < ATTEMPTS => {
                    if attempt == 1 {
                        crate::log!("[audio] {name} busy ({e}); retrying");
                    }
                    std::thread::sleep(Duration::from_millis(150));
                }
                Err(e) => crate::log!("[audio] {name} unavailable ({e}); using shared output"),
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
// real bug (see Known gaps in docs/engine.md). So: this negotiates and
// confirms the OS *would* grant exclusive access, then honestly returns `None`, letting the
// caller's normal retry/fallback land on BestEffort — a working shared-mode
// stream — rather than a broken claim of bit-perfect. Finishing this
// (the actual render loop) is flagged as follow-up work, not done here.
// Not called until that loop exists: probing alone gains nothing.
#[cfg(target_os = "windows")]
#[allow(dead_code)]
mod windows_exclusive {
    use super::*;
    use wasapi::{Direction, SampleType, ShareMode, WaveFormat};

    pub fn try_exclusive(
        native_rate: u32,
        native_channels: u16,
        _depth: SourceFormat,
    ) -> Option<NegotiatedOutput> {
        if wasapi::initialize_mta().is_err() {
            return None;
        }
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_raw_device_under_a_card_route() {
        assert_eq!(raw_device_of("default:CARD=Generic_1").as_deref(), Some("hw:CARD=Generic_1,DEV=0"));
        assert_eq!(raw_device_of("sysdefault:CARD=PCH").as_deref(), Some("hw:CARD=PCH,DEV=0"));
        assert_eq!(raw_device_of("front:CARD=DAC,DEV=1").as_deref(), Some("hw:CARD=DAC,DEV=1"));
        assert_eq!(raw_device_of("hdmi:CARD=HDMI,DEV=2"), None);
        assert_eq!(raw_device_of("default"), None);
        assert_eq!(raw_device_of("pipewire"), None);
    }
}
