# Audio engine

```
file -> symphonia -> [analysis] -> [resampler if needed] -> rtrb ring (5 s)
     -> cpal callback (channel map, volume, fades) -> device
```

- **Analysis** runs on the decode thread at the source rate: 2048-point
  FFT, hop 512. Frames are timestamped so the UI reads the one that
  matches the playhead, including after a seek.
- **Hits** are held for 6 hops with linear decay, so a 60 Hz poll never
  misses one. The UI detects the rising edge.
- **Loudness** follows BS.1770 with K-weighting:
  - momentary (400 ms) and short-term (3 s)
  - gated integrated loudness
  - LRA
  - sample peak per channel and a clip count

  Tested against the EBU -23 LUFS reference at 44.1, 48 and 96 kHz.
- **Resampling** happens only when the device can't open at the file's
  rate, which is usual for WASAPI shared mode. It uses an FFT-based
  converter, and the diagnostics report the path as not bit-perfect.
- **Gapless** handoff is sample-accurate when the next file matches the
  open stream's source rate and channel count. Otherwise the stream is
  reopened at the track boundary, with a short gap, and the UI is told
  through `track-changed`.

## The verdict

Shown in the dock and in System → Signal path:

- **Bit-perfect**: exclusive output, and the engine changes nothing.
- **Lossless, shared output**: the engine changes nothing, but the
  sound server's mixer sits between it and the card.
- **Not bit-perfect**: resampled, channels remapped, volume below
  100%, or more bits than the output carries.

Each comes with plain-language notes saying which.

## System sheet

Press S. It shows every metric along the path from the file to the
device: source format, negotiated output, ring buffer, callback timing,
underruns, levels, true loudness (EBU R128), correlation, analysis cost
and renderer stats.

## Known gaps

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
