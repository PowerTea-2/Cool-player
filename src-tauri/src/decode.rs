use anyhow::{anyhow, Result};
use std::fs::File;
use std::path::Path;
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::{Decoder, DecoderOptions, CODEC_TYPE_ALAC, CODEC_TYPE_NULL, CODEC_TYPE_OPUS};
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::{FormatOptions, FormatReader, SeekMode, SeekTo};
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;
use symphonia::core::units::Time;

/// Original source bit depth, used during fidelity negotiation to request
/// the device be configured at the track's exact native format rather than
/// something the OS would otherwise convert to. Not derived from the
/// container's declared format — see the comment in `open()`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SourceFormat {
    Pcm16,
    Pcm24,
    Float32,
}

/// Decodes one packet at a time rather than the whole file up front, so
/// memory use stays bounded (a small ring buffer's worth) regardless of
/// track length or bit depth — this replaces the old whole-file decoder
/// that a bounded-memory, gapless-capable engine can't be built on.
pub struct TrackDecoder {
    format: Box<dyn FormatReader>,
    decoder: Box<dyn Decoder>,
    track_id: u32,
    pending_first_chunk: Option<Vec<f32>>,
    pub sample_rate: u32,
    pub channels: u16,
    pub source_format: SourceFormat,
    /// Best-effort — 0 if the container doesn't declare a frame count up
    /// front (some MP3s without a Xing/VBRI header). The UI's duration
    /// display doesn't depend on this; it uses the tag-read duration from
    /// the library scan (`scan.rs`) instead. This is only used internally,
    /// for fidelity-negotiation bookkeeping.
    pub total_frames: u64,
    /// Codec short/long name as symphonia reports it, e.g. ("flac", "Free Lossless Audio Codec").
    pub codec_short: String,
    pub codec_long: String,
    /// Declared source bit depth, when the container states one (lossy codecs don't).
    pub bits_per_sample: Option<u32>,
    pub file_size: u64,
    /// Length from the container's own clock. MP4 counts in its timescale,
    /// which need not be the sample rate the decoder puts out.
    pub declared_secs: Option<f64>,
    /// Damaged packets skipped so far.
    pub bad_packets: u32,
    /// Frames still to drop after a seek, which lands on a packet's start.
    skip: usize,
}

impl TrackDecoder {
    pub fn open(path: &str) -> Result<Self> {
        let file = File::open(path)?;
        let file_size = file.metadata().map(|m| m.len()).unwrap_or(0);
        let mss = MediaSourceStream::new(Box::new(file), Default::default());

        let mut hint = Hint::new();
        if let Some(ext) = Path::new(path).extension().and_then(|e| e.to_str()) {
            hint.with_extension(ext);
        }

        let probed = symphonia::default::get_probe().format(
            &hint,
            mss,
            // Trims the silence MP3 and Vorbis encoders pad a track with, as
            // the file's own header declares it. Without this the padding is
            // played, and "gapless" joins between such files have a gap.
            &FormatOptions { enable_gapless: true, ..Default::default() },
            &MetadataOptions::default(),
        )?;
        let mut format = probed.format;

        let track = format
            .tracks()
            .iter()
            .find(|t| t.codec_params.codec != CODEC_TYPE_NULL)
            .ok_or_else(|| anyhow!("no supported audio track in {path}"))?;
        let track_id = track.id;
        if track.codec_params.codec == CODEC_TYPE_OPUS {
            return Err(anyhow!("Opus audio isn't supported yet"));
        }
        let declared_secs = match (track.codec_params.time_base, track.codec_params.n_frames) {
            (Some(tb), Some(n)) => {
                let t = tb.calc_time(n);
                Some(t.seconds as f64 + t.frac)
            }
            _ => None,
        };
        let declared_frames = track.codec_params.n_frames.unwrap_or(0);
        let (codec_short, codec_long) = symphonia::default::get_codecs()
            .get_codec(track.codec_params.codec)
            .map(|d| (d.short_name.to_string(), d.long_name.to_string()))
            .unwrap_or_else(|| ("unknown".into(), "Unknown codec".into()));
        let mut decoder =
            symphonia::default::get_codecs().make(&track.codec_params, &DecoderOptions::default())?;
        // `track` borrows `format` — its last use is above, so `format` is
        // free to be borrowed mutably again below (next_packet).

        // Decode the first packet immediately, to confirm sample_rate/
        // channels from the decoder's own spec — authoritative for the
        // bytes we're about to hand out — rather than trusting pre-decode
        // container metadata, which can disagree with the actual
        // interleaving and desync every consumer downstream without
        // erroring anywhere. (Same reasoning as the earlier whole-file
        // decoder's fix for this exact bug.)
        let mut bad_packets = 0;
        let (sample_rate, channels, pending_first_chunk) =
            decode_next_packet(&mut *format, &mut *decoder, track_id, &mut bad_packets)?
                .ok_or_else(|| anyhow!("no decodable audio in {path}"))?;

        // The decoder knows the word length where the container doesn't say
        // (ALAC keeps it in its own header).
        let params = decoder.codec_params();
        let bits_per_sample = params.bits_per_sample.or_else(|| {
            let header = params.extra_data.as_ref().filter(|_| params.codec == CODEC_TYPE_ALAC)?;
            // ALACSpecificConfig: frame length (4 bytes), version, bit depth.
            header.get(5).map(|&b| b as u32).filter(|b| (16..=32).contains(b))
        });
        let total_frames = match declared_secs {
            Some(secs) => (secs * sample_rate as f64).round() as u64,
            None => declared_frames,
        };

        let source_format = match bits_per_sample {
            Some(16) => SourceFormat::Pcm16,
            Some(24) => SourceFormat::Pcm24,
            _ => SourceFormat::Float32, // covers true float sources and anything unrecognized (safe default)
        };

        Ok(Self {
            format,
            decoder,
            track_id,
            pending_first_chunk: Some(pending_first_chunk),
            sample_rate,
            channels,
            source_format,
            total_frames,
            codec_short,
            codec_long,
            bits_per_sample,
            file_size,
            declared_secs,
            bad_packets,
            skip: 0,
        })
    }

    /// Decodes and returns the next chunk of interleaved f32 samples, or
    /// `None` at end of stream. Small, bounded work per call — this is what
    /// lets the decode thread feed the ring buffer incrementally instead of
    /// decoding the whole file before playback can start.
    pub fn next_chunk(&mut self) -> Result<Option<Vec<f32>>> {
        if let Some(chunk) = self.pending_first_chunk.take() {
            return Ok(Some(chunk));
        }
        let ch = self.channels.max(1) as usize;
        while let Some((_, _, mut samples)) =
            decode_next_packet(&mut *self.format, &mut *self.decoder, self.track_id, &mut self.bad_packets)?
        {
            if self.skip > 0 {
                let drop = self.skip.min(samples.len() / ch);
                self.skip -= drop;
                samples.drain(..drop * ch);
                if samples.is_empty() {
                    continue;
                }
            }
            return Ok(Some(samples));
        }
        Ok(None)
    }

    /// Seeks using the container's own index (FLAC seektable, MP3 VBR
    /// byte-position search, etc.) rather than re-decoding from the start —
    /// symphonia already does this correctly per-format, no need to
    /// hand-roll it. It stops at the packet that holds the time asked for;
    /// what comes before that time in the packet is dropped, so the next
    /// frame out is the one asked for.
    pub fn seek(&mut self, seconds: f64) -> Result<()> {
        let time = Time {
            seconds: seconds.trunc().max(0.0) as u64,
            frac: seconds.fract().max(0.0),
        };
        let landed = self.format.seek(
            SeekMode::Accurate,
            SeekTo::Time {
                time,
                track_id: Some(self.track_id),
            },
        )?;
        self.decoder.reset();
        self.pending_first_chunk = None;
        let base = self.format.tracks().iter().find(|t| t.id == self.track_id).and_then(|t| t.codec_params.time_base);
        self.skip = base.map_or(0, |b| {
            let secs = |ts| {
                let t = b.calc_time(ts);
                t.seconds as f64 + t.frac
            };
            ((secs(landed.required_ts) - secs(landed.actual_ts)).clamp(0.0, 2.0) * self.sample_rate as f64).round() as usize
        });
        Ok(())
    }
}

/// Shared decode-one-packet-at-a-time logic used by both `open()` (to get
/// the first chunk + confirmed format) and `next_chunk()`.
fn decode_next_packet(
    format: &mut dyn FormatReader,
    decoder: &mut dyn Decoder,
    track_id: u32,
    bad_packets: &mut u32,
) -> Result<Option<(u32, u16, Vec<f32>)>> {
    loop {
        let packet = match format.next_packet() {
            Ok(p) => p,
            Err(SymphoniaError::IoError(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => {
                return Ok(None);
            }
            Err(SymphoniaError::ResetRequired) => return Ok(None),
            Err(e) => return Err(e.into()),
        };
        if packet.track_id() != track_id {
            continue;
        }

        match decoder.decode(&packet) {
            Ok(decoded) => {
                // Fresh buffer per packet, sized to *this* packet's own
                // capacity — block size (FLAC especially) isn't constant
                // across packets, so reusing one buffer sized from an
                // earlier packet corrupts/truncates later ones.
                let spec = *decoded.spec();
                let capacity = decoded.capacity() as u64;
                let mut buf = SampleBuffer::<f32>::new(capacity, spec);
                buf.copy_interleaved_ref(decoded);
                return Ok(Some((
                    spec.rate,
                    spec.channels.count() as u16,
                    buf.samples().to_vec(),
                )));
            }
            Err(SymphoniaError::DecodeError(_)) => {
                *bad_packets += 1; // skip it, keep going, and own up to it
                continue;
            }
            Err(SymphoniaError::IoError(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => {
                return Ok(None);
            }
            Err(e) => return Err(e.into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn make(name: &str, args: &[&str]) -> Option<std::path::PathBuf> {
        let out = std::env::temp_dir().join(format!("ethereal-decode-{}-{name}", std::process::id()));
        let ok = Command::new("ffmpeg")
            .args(["-v", "error", "-y", "-f", "lavfi", "-i", "sine=440:r=44100:d=2"])
            .args(args)
            .arg(&out)
            .status();
        ok.is_ok_and(|s| s.success()).then_some(out)
    }

    fn decoded_frames(d: &mut TrackDecoder) -> u64 {
        let mut n = 0;
        while let Some(c) = d.next_chunk().unwrap() {
            n += c.len() as u64 / d.channels as u64;
        }
        n
    }

    /// Needs ffmpeg to write the files; passes without checking when it's
    /// missing.
    #[test]
    fn reads_alac_and_its_word_length() {
        let Some(path) = make("a.m4a", &["-c:a", "alac", "-sample_fmt", "s32p", "-bits_per_raw_sample", "24"]) else { return };
        let mut d = TrackDecoder::open(path.to_str().unwrap()).unwrap();
        assert_eq!((d.codec_short.as_str(), d.bits_per_sample, d.sample_rate), ("alac", Some(24), 44_100));
        assert_eq!(d.total_frames, 88_200);
        assert_eq!(decoded_frames(&mut d), 88_200);
        std::fs::remove_file(path).ok();
    }

    /// A jump lands on the frame asked for, not on the start of its packet.
    #[test]
    fn seeks_to_the_very_frame() {
        let Some(path) = make("c.flac", &["-c:a", "flac"]) else { return };
        let mut whole = Vec::new();
        let mut d = TrackDecoder::open(path.to_str().unwrap()).unwrap();
        while let Some(c) = d.next_chunk().unwrap() {
            whole.extend(c);
        }
        d.seek(1.2345).unwrap();
        let at = (1.2345f64 * 44_100.0) as usize;
        let got = d.next_chunk().unwrap().unwrap();
        let off = (at - 2..at + 3).find(|&k| whole[k..k + 64] == got[..64]);
        assert!(off.is_some());
        std::fs::remove_file(path).ok();
    }

    /// Encoder padding is trimmed, so a track is exactly as long as what
    /// was encoded and joins to the next without a gap.
    #[test]
    fn trims_mp3_encoder_padding() {
        let Some(path) = make("b.mp3", &["-c:a", "libmp3lame", "-b:a", "192k"]) else { return };
        let mut d = TrackDecoder::open(path.to_str().unwrap()).unwrap();
        assert_eq!(d.total_frames, 88_200);
        assert_eq!(decoded_frames(&mut d), 88_200);
        assert_eq!(d.bits_per_sample, None);
        std::fs::remove_file(path).ok();
    }
}
