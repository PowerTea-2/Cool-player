# Audio engine

```
file -> symphonia -> [analysis] -> [resampler if needed] -> rtrb ring (5 s)
     -> cpal or AAudio callback (channel map, volume, fades) -> device
```

- **Analysis** runs on the decode thread at the source rate: 2048-point
  FFT, hop 512. Frames are timestamped so the UI reads the one that
  matches the playhead, including after a seek.
- **Hits** are held for 6 hops with linear decay, so a 60 Hz poll never
  misses one. The UI detects the rising edge.
- **Loudness** follows BS.1770 with K-weighting:
  - momentary (400 ms) and short-term (3 s); their maxima count whole
    windows only
  - gated integrated loudness
  - LRA
  - sample peak per channel, and true peak from 4x oversampling (BS.1770
    Annex 2), which the peak-to-loudness ratio uses
  - a count of samples at full scale: a caution, since a sample can reach
    full scale without having been clipped

  All of it is measured on the decoded signal, before volume and rate
  conversion, over what has actually played. With more than two channels
  the first two are measured.

  Tested against the EBU -23 LUFS reference at 44.1, 48 and 96 kHz.
- **Resampling** happens only when the device can't open at the file's
  rate, which is usual for WASAPI shared mode. It uses an FFT-based
  converter, and the diagnostics report the path as not bit-perfect.
- **Gapless** handoff is sample-accurate when the next file matches the
  open stream's source rate and channel count. Otherwise the stream is
  reopened at the track boundary, with a short gap, and the UI is told
  through `track-changed`.
- **Encoder padding**: MP3 and Vorbis encoders add silence at both ends of
  a track. The decoder trims what the file declares, so albums in those
  formats join up as well.
- **Fades**: play, pause and seek fade over 8 ms to avoid clicks. Those
  samples are scaled, so "bit-perfect" describes steady playback.
- **Dither**: none. When the output holds fewer bits than the signal (16-bit
  output of a lossy, float, resampled or volume-scaled signal), the extra
  bits are truncated, and the signal path says so.

## The verdict

Shown in the dock and in System → Signal path:

- **Bit-perfect**: exclusive output, and the engine changes nothing. For a
  lossy file it reads "Unaltered": the decoder's output arrives intact, but
  the original was already lossy.
- **Lossless to mixer** ("Shared" for a lossy file): the engine changes
  nothing, but the sound server's mixer sits between it and the card.
- **Unverified**: an ALSA `plughw:` device. It is exclusive, but ALSA may
  convert the rate or format on the way and doesn't report it.
- **Altered**: resampled, channels remapped, volume below 100%, or more
  bits than the output carries.

Each comes with plain-language notes saying which.

## System sheet

Five things are easy to confuse, so they are shown apart: what the file
holds (Source, Format), what the decoder makes of it (Source, Decoded), what
the engine does to it (Signal path), the stream that was opened (Output,
Stream), and, on Linux, the rate and format the sound card itself is running
at, read from `/proc/asound` (Sound cards running now). The last one is
whatever is playing on that card, not necessarily this app alone.

Each figure carries a mark for where it comes from: measured by the player,
calculated from other figures, reported by the file, the system or a driver,
or estimated.

Press S. It shows every metric along the path from the file to the
device: source format, negotiated output, ring buffer, callback timing,
underruns, levels, true loudness (EBU R128), correlation, analysis cost
and renderer stats.

## Known gaps

- **Opus** files aren't decoded; the player says so.
- **HE-AAC** plays without its upper band (SBR), at half the sample rate the
  file declares. System → Source shows both rates.
- **Bluetooth**: the link's codec isn't visible to the player, so it can't
  say how the sound is encoded on the way to the headphones.
- **End of a track**: the last analysis window (about 46 ms at 44.1 kHz)
  isn't measured.
- **Windows exclusive mode**: negotiation is drafted in `fidelity.rs`, but
  there is no WASAPI exclusive render loop yet, so Windows always runs
  shared (through the OS mixer, resampled if the rates differ).
- **macOS**: no exclusive (hog) mode attempt. Always shared.
- **Linux exclusive mode** is tested against a stand-in sound server,
  not yet against a real PipeWire release on hardware.
- **GPU names on Windows and macOS**: the webview's own renderer string
  is shown; the sysfs lookup is Linux only.
- **Gapless across resampling**: each track gets its own converter, so the
  filter state restarts at the boundary. The gap is still zero samples,
  but the transition is not mathematically seamless.
- **Hardware volume**: not wired. Volume below 100% is a software gain
  and is flagged as such.
- **Device descriptions**: outputs are listed by their raw host names
  (`hw:CARD=PCH,DEV=0`), not friendly card names.
- **LRCLIB** is tested against a local stand-in server. The request
  follows `HTTPS_PROXY` when it is set.
