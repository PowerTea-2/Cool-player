# Development

Tauri 2 with a Rust audio engine and a vanilla ES-module frontend: no
bundler, no framework, and the frontend reaches Rust through the
`window.__TAURI__` global.

## Run from source

Install the prerequisites for [Windows](windows.md#build-from-source) or
[Linux](linux.md#prerequisites). On macOS: `xcode-select --install`,
then [Rust](https://rustup.rs) and [Node.js](https://nodejs.org).

```bash
npm install
```

```bash
npm run dev
```

The first build compiles the Rust side and takes a few minutes; later
runs are fast. The terminal shows the engine's `[audio]` and `[ui]`
lines.

To build an installer (`.exe` and `.msi` on Windows, `.deb`, `.rpm` and
AppImage on Linux), run `npm run build`. The output lands in
`src-tauri/target/release/bundle/`.

## Browser preview, no Rust

The frontend runs without Tauri. `bridge.js` falls back to `mock.js`,
which provides a synthetic 124 BPM groove, a fake library and generated
cover art. Serve `src/` with any static server and open it:

```bash
npx serve src
```

Add `?mix=bass`, `?mix=vocal` or `?mix=percussion` to the address to tilt
the groove toward one part of the spectrum. Two mixes have no beat for the
engine to follow: `?mix=piano`, played freely, and `?mix=ambient`, slow chords
with a bell now and then. `?phone=28,0,12,0` shows the phone's interface (the
room its bars take: top, right, bottom, left).
`?library=5000` adds that many tracks to the list. `?tools=none`, `noytdlp`,
`noffmpeg` or `old` shows Import without its programs, and `busy` slows it.

## Tests

```bash
npm test
```

```bash
cd src-tauri && dbus-run-session -- cargo test --lib
```

```bash
cd src-tauri && cargo run --example gapless_test -- a.flac b.flac
```

Onsets and the beat are tested on sound made for the purpose
(`src-tauri/src/rhythm_tests.rs`), run through the whole analysis the way the
decoder feeds it: silence, steady tones, swelling pads, wind, scattered bells
and strokes at random, in which no beat may be found; metronomes, kick and
snare, a loose drummer in a band, syncopated and half-time patterns, in which
the right one has to be; and what changes on the way: a new tempo, a break, a
beat that dissolves into a pad, a seek, another track.

`npm test` runs the frontend's part without a page, on Node's own test runner:
what becomes of a snapshot (`tests/signals.test.js`), what moves the camera
(`tests/camera.test.js`) and the edge wave (`tests/edges.test.js`). They play a
made-up engine at different frame rates and hold every theme to the rules:
nothing on the beat without a beat, no shake from a tempo or a steady drum,
movement without either.

The other Rust tests cover the loudness reference, true peak, the spectrum
bands, the resampler, the folder scan's memory of the last one, shrinking
covers, decoding of ALAC and trimming of MP3 padding (these two need `ffmpeg`
to make their files), the sound card's reported format, device-name parsing,
the card reservation handshake (run against a stand-in sound server on a
private D-Bus, which is what `dbus-run-session` provides), the frame-pacing
checks, the LRC parser, the LRCLIB lookup and Search's sources (against local
stand-in servers), and Import: reading formats, the queue, cancelling,
retrying, duplicates and never writing over a file (with scripts standing in
for yt-dlp). One of them reads the source of Search and Import and fails if
either refers to the other, or if Search could write a file. The example plays
files headless through the engine.

Import can also be tried with the real yt-dlp and FFmpeg, against a web
server the test runs itself:

```bash
cd src-tauri && cargo test --lib real_tools -- --ignored --nocapture
```

## What to check by hand

- **Playback speed and pitch**: play a 44.1 kHz file on a device set to
  48 kHz (the Windows default). It should sound right, and System →
  Signal path should say "Resampled".
- **Gapless**: play two tracks from the same album that run into each
  other. There should be no click or silence at the join.
- **Seek**: drag the seek bar while playing. The visuals should keep
  reacting straight after the jump.
- **The ring**: drag round the cover while playing, forward, back and held
  still, then let go. It should sound like a record under a hand, without
  clicks, also just after a seek.
- **Metrics**: press S. Buffer should hold near 100% and underruns should
  stay at 0. LUFS and the meters should move with the music.
- **The island**: open and close the panels in quick succession, by key and by
  button. The body should turn round in mid-motion without a jump.
- **Window**: drag by the title bar, double-click it to maximize, and use
  F for fullscreen.
- **Frame rate**: turn on the overlay in System → Visuals and check it
  holds the target.
- **GPU**: System → Renderer names the card and driver. WebKitGTK reports
  every GPU to pages as "Apple GPU" for privacy, so the app reads the
  real one from the system instead.
- **Exclusive mode** (Linux): System → Output → Exclusive mode. The
  verdict should turn to "Bit-perfect" and other apps go silent until
  you turn it off.
- **Bands**: on a track with a clear kick, the lows' layers should pump
  on each kick, the mids' layers should follow vocals and synths, and
  hi-hats should light the highs' layers.
- **The beat**: press S and open Analysis. With drums, it should say
  Following, with the tempo you would tap (or half or twice that) and a line
  for each beat. With ambient or freely played music it should say None found,
  while the visuals go on moving. Skip to another track or seek, and the old
  tempo should be gone at once.
- **Edge wave**: it should run round the whole window without a jump at the
  corners, also while the window is resized, and swell with the kicks.
- **Lyrics**: press Y and click a line to jump to it.
- **Search**: press D and look for a song. Each source should answer on its
  own, and Open should bring up your browser. The sources' real answers
  are only checked by `cargo test --lib live_sources -- --ignored`.
- **Import**: paste a link to something you may download, inspect it, import
  it, and see it appear in the library while a track keeps playing.

If something fails, copy the lines that start with `[audio]`: they show
the device and mode that were negotiated. The app also writes them, with
any crash report, to a log file that starts fresh each run:
`~/.local/state/ethereal-player/ethereal-player.log` on Linux,
`%LOCALAPPDATA%\ethereal-player\ethereal-player.log` on Windows.

## Project layout

```
src-tauri/src/
  main.rs       starts app.rs
  app.rs        Tauri commands (heavy ones async, off the main thread)
  android.rs    the phone's side: music index, media controls (JNI)
  audio.rs      engine: control thread, play queue, sessions, render
                callback, gapless handoff, loudness tracker, diagnostics snapshot
  output.rs     the open stream: cpal, or AAudio on Android
  decode.rs     symphonia streaming decoder plus source metadata
  tape.rs       sound around the playhead, so the ring can run it both ways
  resample.rs   FFT sample-rate converter (rubato), decode-thread side
  beat.rs       analysis, hop by hop: FFT, 64-band log spectrum, band
                energies, peak/RMS, correlation, K-weighted power, stereo
                waveform; feeds the two below
  onset.rs      where something starts: spectral flux in 8 bands, hits in
                three, blows that stand out
  tempo.rs      whether there is a beat, how sure that is, its tempo and
                where it falls
  rhythm_tests.rs  both, tried on drums, pads and noise made for it
  hwparams.rs   Linux: what each sound card is running at (/proc/asound)
  fidelity.rs   exclusive/shared output negotiation
  reserve.rs    Linux: takes a sound card from PipeWire/PulseAudio (D-Bus)
  sysinfo.rs    GPU name and driver from sysfs and pci.ids
  pacing.rs     why WebKitGTK would hold the page below the display's
                rate (DRM connectors, device access, its vblank search
                replayed, X11 frame timings)
  scan.rs       folder scan, tags and art (lofty); reads only files that
                changed since the last scan
  covers.rs     covers at the size a list needs, kept on disk
  cache.rs      where such things are kept between runs
  log.rs        log lines to stderr and a file; never panics
  search/       Discover → Search: the provider trait, the sources, the
                cache. Downloads nothing, writes no file
  programs/     finding yt-dlp and FFmpeg, running and ending programs
  import/       Discover → Import: reading yt-dlp, converting and tagging, the queue
  desktop.rs    opening a web page, and the clipboard
  lyrics.rs     lyrics: .lrc beside the file, tags, then LRCLIB; LRC
                parser (line and word timing); on-disk cache
src-tauri/gen/android/          the Android app around it (docs/android.md)
src-tauri/examples/gapless_test.rs   headless engine check

src/
  index.html, fonts/ (Archivo variable, OFL)
  styles/app.css     what each part is, and how each theme dresses it
  styles/finish.css  loaded after it: lighting, motion, fine detail
  styles/discover.css  Search and Import
  styles/phone.css   the phone's layout
  js/phone.js        whether this is the phone app; screen edges
  js/pace.js         how often a frame is drawn
  js/bridge.js       Tauri invoke/listen, or the mock
  js/touch.js        the pointer on the stage; the ring that turns the track
  js/audioState.js   one poller per frame, which feeds signals.js
  js/signals.js      eases what the engine heard, and turns its hits and
                     beats into events seen once; detects nothing itself
  js/gl/             visuals.js (the current theme's renderer),
                     stageRenderer.js + stageShaders.js (the stage every
                     theme shares: instanced lights in depth, camera),
                     looks.js (what each theme makes them of), motion.js
                     (how each theme moves), camera.js (what moves the
                     camera and the cover), edges.js (the wave that runs
                     round the window's edge), hand.js (what the pointer does),
                     composition.js (where everything stands, in every
                     theme), scenes/ (every theme but Dot, each filling
                     those places with its own geometry), lyrics.js +
                     lyricShaders.js (glyph atlas, line springs, karaoke
                     wipe), mat4.js, spring.js, program.js
                     (builds shaders without blocking), adaptive.js
                     (resolution that holds the frame rate), fences.js
                     (keeps a phone from queueing frames)
  js/lyrics.js       fetches lyrics per track; which line is sung, how far
  js/ui/island.js    the one body the dock, panels and messages share
  js/ui/             dock, library drawer and album wheel, system sheet,
                     meters.js (its canvases), motion.js (counters,
                     sliding markers, reveals), tooltip.js
  js/ui/discover/    index.js (the panel), search.js and import.js, which
                     don't know of each other
  js/mock-discover.js  the preview's stand-ins for both
  js/prefs.js        persisted settings; palette.js holds the effect palettes
  js/layout.js       stage geometry shared by the GL and the CSS

tests/                          the frontend's tests, without a page
scripts/install-linux.sh        release build plus app-menu entry, per user
.github/workflows/release.yml   Windows installers and Android packages on a
                                draft release
fastlane/                       app-store listing for Android
docs/                           guides, screenshots
```

## Why Tauri and not Electron

All of the heavy visuals run on a single WebGL2 canvas: scene FBO, mip
bloom, refraction, instanced sprites and bars. None of it depends on DOM
compositing, so the webview only has to hand GL calls through.

- **Windows**: WebView2 is Chromium. Electron would run the same Blink
  and ANGLE stack, so it would render no better, and the app would cost
  about 150 MB more RAM.
- **Linux**: WebKitGTK runs the full pipeline.
- **macOS**: WKWebView supports WebGL2.

Switch only if a future feature needs a Chromium-only API, such as
WebGPU on Linux or the Web Audio worklet output path.

## Publish a release

`.github/workflows/release.yml` builds both Windows installers and
the Android packages on GitHub's runners and attaches them to a draft
release (the Android ones once a [signing key](android.md#sign-it) is set up):

1. Set the new version in `src-tauri/tauri.conf.json` (and, to keep them
   in step, `src-tauri/Cargo.toml` and `package.json`).
2. Commit it to `main`, then either run **Release** from the Actions tab
   (Run workflow) or push a matching tag:

   ```bash
   git tag v0.2.0 && git push origin v0.2.0
   ```

3. When the run finishes, open the draft under Releases, check it, and
   publish it.
