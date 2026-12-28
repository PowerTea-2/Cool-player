# Audio engine

```
file -> symphonia -> [analysis] -> [resampler if needed] -> rtrb ring (5 s)
     -> cpal or AAudio callback (channel map, volume, fades) -> device
```

- **Analysis** runs on the decode thread at the source rate: 2048-point
  FFT, hop 512. Each hop's results are stored with its place in the track,
  and the UI is given the hop that is being heard, including after a seek.
  [What it listens for](#onsets-and-the-beat) has its own section.
- **Onsets, blows and beats** last a single hop, shorter than a drawn frame.
  They are handed to the UI fading out over 70 ms, so a 60 Hz poll never
  misses one. The UI takes each rise as one event.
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

## Onsets and the beat

Four things that are easily taken for one another are kept apart:

| | What it is | Fields of `FrameSnapshot` |
| --- | --- | --- |
| Energy | how loud the lows, mids and highs are | `bands`, `spectrum`, `rms` |
| Onsets | something starts: how suddenly, and in which part of the spectrum | `onsets` (eight bands), `hits` (bass, mids, treble), `impact`, `change` |
| A beat | onsets that keep coming at even distances | `beat_locked`, `beat_confidence`, `beat_phase`, `beat` |
| A tempo | how fast that beat goes | `tempo_bpm` |

There is no tempo without a beat. While none is followed, the tempo, the
phase and the beats are all 0.

### Onsets

Every frequency bin is compared, on a log scale, with itself 22 ms earlier,
and only what rose counts: spectral flux. The comparison is with the loudest
of three neighbouring bins, so a voice that glides to another note hasn't
started anything. The mean over a band's bins is its flux. There are eight
bands from 30 Hz to 16 kHz, and three wider ones for bass, mids and treble.

A peak in a band's flux is an onset when all of this holds:

- It stands clear of the band's own flux of about the last second, by a
  margin that grows with how unsteady that flux is.
- It brings energy with it. A change of chord mostly moves energy from bin to
  bin, and is held down.
- It is loud enough: above −60 dBFS or so, and within 50 dB of the loudest of
  the last seconds.
- The band's last onset is more than 70 ms ago, and its flux has died down
  since.
- It is over quickly. A pad that swells goes on rising for hundreds of
  milliseconds and is no onset, however loud it gets.

`impact` marks a blow that stands out: a hit in the bass or mids at which the
whole sound jumps. The ear gets used to blows, so a steady drum is one only at
first, until a stroke goes well beyond the others. `change` says how much the
spectrum is moving, onset or not, which is what a slowly evolving pad has to
offer.

What this can tell is that something started, how suddenly, how strongly and
where in the spectrum. It doesn't know what played it.

### The beat

One question is asked, over and over: does a steady beat explain when things
start better than no beat at all?

The onsets of all eight bands go in, the lower ones counting for more. Every
moment could be a beat, at any tempo from 40 to 220 BPM, and for each the best
history that leads there is kept: the beat a period earlier, at the same tempo
or nearly, and so on back. A beat on a strong onset is worth something, one
where nothing starts costs something, and both are measured against what a
moment picked at random would give, so a busy texture proves little. Alongside
runs the history without any beat, which costs and gains nothing.

- **Finding a beat** costs as much as several good beats bring in. A handful
  of attacks never makes one.
- **Half and double time** are histories like any other, and the one that
  explains more wins. A slight preference for tempos around 112 BPM settles
  ties. Nothing is folded into a range.
- **Confidence**, 0 to 1, is how well the six beats to either side are borne
  out by onsets, the nearest counting most. A beat is locked on to at 0.5 and
  held down to 0.3.
- **Changes of tempo** are followed from beat to beat, at a price that keeps
  the estimate from jumping between neighbours.
- **Losing it**: once the onsets no longer support the beat, the history
  without one wins. The lock ends with the last beat that was there.

The analysis is up to 5 seconds ahead of what is heard, and the tracker uses
that: a moment is judged once 3.2 more seconds are known, and the answer is
stored with the moment it is about. A lock therefore starts at the first beat
of the rhythm it was found in instead of some seconds after. Nothing that
lies ahead is shown before it is heard.

A new track, a seek and a turn of the ring each start a new analysis, so no
tempo or phase is carried over. After a seek into a track with a plain beat,
it is usually back within a second.

### Who does what

| Stage | Where | Runs on |
| --- | --- | --- |
| Spectrum, energy, levels | `beat.rs` | decode thread |
| Onsets, impact, change | `onset.rs` | decode thread |
| Beat, tempo, confidence | `tempo.rs` | decode thread |
| Which hop is being heard | `audio.rs` | control thread |
| Easing, one-shot events, pulses | `src/js/signals.js` | UI |
| What moves, and how far | `src/js/gl/` | UI |

The audio callback does none of this, and the UI detects nothing of its own.
System → Analysis shows all of it: the onsets of the last eight seconds band
by band, the beats among them, the confidence, the tempo and the phase. For
how the picture uses it, see
[two kinds of motion](visuals.md#two-kinds-of-motion).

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
- **The beat** is sometimes followed at half or twice the tempo a listener
  would tap, or on the off-beat, when the onsets support that just as well.
  Playing that is free with the time isn't followed at all.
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
