# Ethereal Player

A desktop music player with two layers:

- **Stage**: a full-window visualizer drawn in one WebGL2 pass chain, with
  the now-playing text and a small dock on top.
- **System**: a sheet that shows every metric along the path from the file
  to the device. Source format, negotiated output, ring buffer, callback
  timing, underruns, levels, true loudness (EBU R128), correlation,
  analysis cost and renderer stats.

The chrome is graphite. The effects carry color: a palette picked in
settings, or "Mood", which drifts from cool to warm as the music gets
denser.

Tauri 2 with a Rust audio engine and a vanilla ES-module frontend (no
bundler, uses the `window.__TAURI__` global).

## Why Tauri and not Electron

All of the heavy visuals run on a single WebGL2 canvas: scene FBO, mip
bloom, refraction, instanced sprites and bars. None of it depends on DOM
compositing, so the webview only has to hand GL calls through.

- **Windows**: WebView2 is Chromium. Electron would run the same Blink
  and ANGLE stack, so it would render no better, and the app would cost
  about 150 MB more RAM.
- **Linux**: WebKitGTK runs the full pipeline. Verified under Xvfb with
  software GL.
- **macOS**: WKWebView supports WebGL2.

Switch only if a future feature needs a Chromium-only API, such as
WebGPU on Linux or the Web Audio worklet output path.

## Setup

```
# rust toolchain (if missing)
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.sh | sh

# tauri CLI
npm install

# Linux only: webview and build deps (Debian/Ubuntu)
sudo apt install libwebkit2gtk-4.1-dev build-essential curl wget file \
  libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev \
  libdbus-1-dev pkg-config libasound2-dev

npm run dev      # run
npm run build    # installer
```

Fedora: `webkit2gtk4.1-devel openssl-devel libappindicator-gtk3-devel
librsvg2-devel dbus-devel alsa-lib-devel`.

Void: `webkit2gtk-devel base-devel gtk+3-devel libappindicator
librsvg-devel dbus-devel alsa-lib-devel`.

### Browser preview, no Rust

The frontend runs without Tauri. `bridge.js` falls back to `mock.js`,
which provides a synthetic 124 BPM groove, a fake library and generated
cover art. Serve `src/` with any static server and open it:

```
npx serve src
```

## Structure

```
src-tauri/src/
  main.rs       Tauri commands (heavy ones async, off the main thread)
  audio.rs      engine: control thread, sessions, render callback, gapless
                handoff, loudness tracker, diagnostics snapshot
  decode.rs     symphonia streaming decoder plus source metadata
  resample.rs   FFT sample-rate converter (rubato), decode-thread side
  beat.rs       analysis: 64-band log spectrum, 8 onset bands, per-band
                hit detection, peak/RMS, correlation, K-weighted power
  fidelity.rs   exclusive/shared output negotiation
  scan.rs       folder scan, tags and art (lofty)
  examples/gapless_test.rs   headless engine check

src/
  index.html, styles/app.css, fonts/ (Archivo variable, OFL)
  js/bridge.js       Tauri invoke/listen, or the mock
  js/audioState.js   one poller per frame; derives hits, tempo, beat
                     phase, temperament
  js/gl/             renderer.js, shaders.js, ring.js (bar layout)
  js/ui/             dock, library drawer and album wheel, system sheet
  js/prefs.js        persisted settings; palette.js holds the effect palettes
  js/layout.js       stage geometry shared by the GL and the CSS
```

## Engine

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
- **The bit-perfect verdict** comes with plain-language notes:
  - shared mode
  - resampling
  - channel mapping
  - software volume below 100%

## Keys

| Key | Action |
| --- | --- |
| Space | Play or pause |
| ← / → | Seek 5 s |
| Shift + ← / → | Previous or next track |
| ↑ / ↓ | Volume |
| M | Mute |
| L | Library |
| S | System |
| F | Fullscreen |
| Esc | Close panels |

## Tests

```
cd src-tauri
cargo test --lib                       # loudness reference, spectrum, resampler
cargo run --example gapless_test -- a.flac b.flac
```

## Known gaps

- **Windows exclusive mode**: negotiation is drafted in `fidelity.rs`, but
  there is no WASAPI exclusive render loop yet, so Windows always runs
  shared (through the OS mixer, resampled if the rates differ).
- **macOS**: no exclusive (hog) mode attempt. Always shared.
- **Gapless across resampling**: each track gets its own converter, so the
  filter state restarts at the boundary. The gap is still zero samples,
  but the transition is not mathematically seamless.
- **Hardware volume**: not wired. Volume below 100% is a software gain
  and is flagged as such.
- **Output device choice**: the System sheet lists devices but can't
  switch between them yet. The engine always opens the default device, or
  its `hw:` sibling on Linux when exclusive mode succeeds.
