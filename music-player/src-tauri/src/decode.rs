use anyhow::{anyhow, Result};
use std::fs::File;
use std::path::Path;
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::{Decoder, DecoderOptions, CODEC_TYPE_NULL};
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
            &FormatOptions::default(),
            &MetadataOptions::default(),
        )?;
        let mut format = probed.format;

        let track = format
            .tracks()
            .iter()
            .find(|t| t.codec_params.codec != CODEC_TYPE_NULL)
            .ok_or_else(|| anyhow!("no supported audio track in {path}"))?;
        let track_id = track.id;
        let bits_per_sample = track.codec_params.bits_per_sample;
        let total_frames = track.codec_params.n_frames.unwrap_or(0);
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
        let (sample_rate, channels, pending_first_chunk) =
            decode_next_packet(&mut *format, &mut *decoder, track_id)?
                .ok_or_else(|| anyhow!("no decodable audio in {path}"))?;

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
        match decode_next_packet(&mut *self.format, &mut *self.decoder, self.track_id)? {
            Some((_, _, samples)) => Ok(Some(samples)),
            None => Ok(None),
        }
    }

    /// Seeks using the container's own index (FLAC seektable, MP3 VBR
    /// byte-position search, etc.) rather than re-decoding from the start —
    /// symphonia already does this correctly per-format, no need to
    /// hand-roll it.
    pub fn seek(&mut self, seconds: f64) -> Result<()> {
        let time = Time {
            seconds: seconds.trunc().max(0.0) as u64,
            frac: seconds.fract().max(0.0),
        };
        self.format.seek(
            SeekMode::Accurate,
            SeekTo::Time {
                time,
                track_id: Some(self.track_id),
            },
        )?;
        self.decoder.reset();
        self.pending_first_chunk = None;
        Ok(())
    }
}

/// Shared decode-one-packet-at-a-time logic used by both `open()` (to get
/// the first chunk + confirmed format) and `next_chunk()`.
fn decode_next_packet(
    format: &mut dyn FormatReader,
    decoder: &mut dyn Decoder,
    track_id: u32,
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
            Err(SymphoniaError::DecodeError(_)) => continue, // skip bad packet, keep going
            Err(SymphoniaError::IoError(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => {
                return Ok(None);
            }
            Err(e) => return Err(e.into()),
        }
    }
}
