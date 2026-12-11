# Ethereal Player

A desktop music player with two layers:

- **Stage**: a full-window visualizer drawn in one WebGL2 pass chain, with
  the now-playing text and a small dock on top. Lows, mids and highs each
  drive their own layers, and a lyrics reader (Y) sings along inside the
  same scene.
- **System**: a sheet that shows every metric along the path from the file
  to the device. Source format, negotiated output, ring buffer, callback
  timing, underruns, levels, true loudness (EBU R128), correlation,
  analysis cost and renderer stats.

Two themes, picked in System → Visuals or with T:

- **Lacquer** (default): polished black chrome, like piano lacquer. The
  effects carry color: a palette picked in settings, or "Mood", which
  drifts from cool to warm as the music gets denser.
- **Dot**: monochrome dot-matrix planes set at different depths, red for
  accents, and frosted-glass panels. Lit dots rise off their planes in
  3D. The camera swings hard with the pointer and kicks with the beat.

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

## Windows guide

### Install

1. Open the repository's **Releases** page and download
   `Ethereal.Player_<version>_x64-setup.exe`. It needs 64-bit Windows 10
   or 11.
2. Run it. It installs for your user only, needs no administrator
   rights, and fetches Microsoft's WebView2 runtime if it is missing.
   The `.msi` on the same page is the same app as a per-machine
   package; it asks for administrator rights.
3. The installers aren't code-signed yet, so SmartScreen may stop the
   first run: choose **More info**, then **Run anyway**.

To update, run the newer installer over the old one; settings are kept.
To remove it: Settings → Apps → Installed apps → Ethereal Player →
Uninstall.

### First run

- The library scans your Music folder (`C:\Users\<you>\Music`). To use
  another one, press L and choose **Choose folder**.
- It plays FLAC, MP3, AAC (`.m4a`) and WAV.
- Press S for System: the signal path, levels, output and renderer.
  T switches theme, Y shows lyrics, F goes fullscreen. All keys are
  under [Keys](#keys).

### Sound

- Output goes through Windows' audio mixer (shared mode). Exclusive mode
  isn't available on Windows yet, so its switch is greyed out.
- **Automatic** uses the Windows default device. To pick another,
  press S, open **Output**, and choose it under **Play through**.
- Windows mixes at the device's own sample rate. When a file's rate
  differs, the app converts it and System → Signal path says
  "Resampled". To play 44.1 kHz files untouched, set the device to
  44.1 kHz: Control Panel → Sound → your device → Properties → Advanced
  → Default Format.

### Troubleshooting

- **Blank window**: install the WebView2 Evergreen runtime from
  [Microsoft](https://developer.microsoft.com/microsoft-edge/webview2/),
  then start the app again.
- **No sound but the meters move**: the app is playing to a device you
  aren't listening to. Pick yours under System → Output → Play through.
- **Settings to defaults**: quit the app and delete
  `%LOCALAPPDATA%\com.ethereal.player`. Fetched lyrics are cached in
  `%LOCALAPPDATA%\ethereal-player\lyrics`.
- **Anything else**: the app logs what it did, which device it opened,
  and any crash, to `%LOCALAPPDATA%\ethereal-player\ethereal-player.log`.
  It starts fresh on each run.

### Build from source

In PowerShell:

1. Install Git, Rust and Node.js:

   ```
   winget install Git.Git Rustlang.Rustup OpenJS.NodeJS.LTS
   ```

2. Install the [Visual Studio C++ Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/)
   with the **Desktop development with C++** workload. Rust needs its
   linker and the Windows SDK.
3. Open a new PowerShell window so the new tools are on the path, then:

   ```
   git clone https://github.com/PowerTea-2/Cool-player.git
   cd Cool-player\music-player
   npm install
   npm run dev
   ```

   The first build takes a few minutes. The terminal shows the engine's
   `[audio]` lines, which say which device and mode were opened.
4. To build the installers: `npm run build`. They land in
   `src-tauri\target\release\bundle\nsis` and `...\bundle\msi`.

If PowerShell says running scripts is disabled when you type `npm`,
run `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` once, or use
`npm.cmd` in place of `npm`.

### Publish a release

`.github/workflows/release.yml` builds both installers on GitHub's
Windows runners and attaches them to a draft release:

1. Set the new version in `music-player/src-tauri/tauri.conf.json` (and,
   to keep them in step, `music-player/src-tauri/Cargo.toml` and
   `music-player/package.json`).
2. Commit it to `main`, then either run **Release** from the Actions tab
   (Run workflow) or push a matching tag:
   `git tag v0.2.0 && git push origin v0.2.0`.
3. When the run finishes, open the draft under Releases, check it, and
   publish it.

## Install and test

The app builds on Windows, Linux and macOS. Windows is the main target.

### 1. Get the code

```
git clone https://github.com/PowerTea-2/Cool-player.git
cd Cool-player/music-player
```

### 2. Prerequisites

**Windows 10/11**: see [Build from source](#build-from-source) in the
Windows guide.

**Linux (Debian/Ubuntu)**

```
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
sudo apt install libwebkit2gtk-4.1-dev build-essential curl wget file \
  libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev \
  libdbus-1-dev pkg-config libasound2-dev nodejs npm
```

Fedora: `webkit2gtk4.1-devel openssl-devel libappindicator-gtk3-devel
librsvg2-devel dbus-devel alsa-lib-devel`.

Void: `libwebkit2gtk41-devel gtk+3-devel libsoup3-devel librsvg-devel
alsa-lib-devel openssl-devel pkg-config base-devel`. The older
`webkit2gtk-devel` package is the 4.0 API, which Tauri 2 can't use.

Arch: `webkit2gtk-4.1 base-devel openssl librsvg alsa-lib`.

To confirm the webview libraries are found before building:

```
pkg-config --modversion javascriptcoregtk-4.1 webkit2gtk-4.1
```

If this prints "not found", the build fails at `javascriptcore-rs-sys`.
Install the 4.1 development package for your distro and run it again.

**macOS**: `xcode-select --install`, then Rust and Node as above.

### 3. Run

```
npm install
npm run dev
```

The first build compiles the Rust side and takes a few minutes. Later
runs are fast. On first start the app scans your Music folder. Use
**Choose folder** in the library (L) to point it somewhere else.

To build an installer (`.msi` and `.exe` on Windows), run:

```
npm run build
```

The output lands in `src-tauri/target/release/bundle/`.

### Linux: install as an app

To open the player from your app menu instead of running `npm run dev`
in its folder, build and install it for your user:

```
scripts/install-linux.sh
```

It makes a release build (a few minutes the first time) and installs:

- the app to `~/.local/bin/ethereal-player`,
- its menu entry to `~/.local/share/applications/ethereal-player.desktop`,
- its icon to `~/.local/share/icons/hicolor/`.

It is built against your own WebKitGTK and audio libraries, like the dev
build. Run the script again after `git pull` to update; your settings
and library stay. `scripts/install-linux.sh --uninstall` removes it.
For every user, run `sudo PREFIX=/usr/local scripts/install-linux.sh`.

Started from the menu, the app has no terminal, so it also writes its
`[audio]` and `[ui]` lines to `~/.local/state/ethereal-player/ethereal-player.log`,
fresh on each start. If something goes wrong, that file says what.

### 4. What to check

- **Playback speed and pitch**: play a 44.1 kHz file on a device set to
  48 kHz (the Windows default). It should sound right, and System →
  Signal path should say "Resampled".
- **Gapless**: play two tracks from the same album that run into each
  other. There should be no click or silence at the join.
- **Seek**: drag the seek bar while playing. The visuals should keep
  reacting straight after the jump.
- **Metrics**: press S. Buffer should hold near 100% and underruns should
  stay at 0. LUFS and the meters should move with the music.
- **Window**: drag by the title bar, double-click it to maximize, and use
  F for fullscreen.
- **Frame rate**: turn on the FPS readout in System → Visuals. It reads
  "N of T fps", where T is the target: your display's refresh rate
  divided by the **Frame rate** setting. With **Render resolution** on
  Auto, the scene drops resolution until it holds the target, then
  creeps back up. System → Renderer shows the measured display refresh.
- **GPU**: System → Renderer names the card and driver. WebKitGTK reports
  every GPU to pages as "Apple GPU" for privacy, so the app reads the
  real one from the system instead.
- **Exclusive mode** (Linux): System → Output → Exclusive mode. The
  verdict should turn to "Bit-perfect" and other apps go silent until
  you turn it off.
- **Bands**: on a track with a clear kick, the corona around the cover
  should swell and a pressure wave should roll out on each kick. Vocals
  and synths should bend the ribbons, and hi-hats should make the
  glitter glint. System → Visuals has a response slider per band.
- **Lyrics**: press Y. The cover slides left and the lines appear on the
  right (on narrow windows, under a smaller cover). System → Lyrics says
  where they came from. Click a line to jump to it.

If something fails, copy the lines that start with `[audio]`. They show
the device and mode that were negotiated. `npm run dev` prints them in its
terminal; the app also writes them, with any crash report, to a log file
that starts fresh each run: `~/.local/state/ethereal-player/ethereal-player.log`
on Linux, `%LOCALAPPDATA%\ethereal-player\ethereal-player.log` on Windows.

### No sound on Linux

The meters move but nothing is heard: the engine is playing into an
output you aren't listening to. ALSA's `default` device is card 0
unless a sound server's ALSA plugin redirects it, and card 0 is often
HDMI.

1. Press S, open **Output** and pick the device under **Play through**:
   - `pipewire` or `pulse`: follows the system's chosen output.
   - `hw:`: one card, opened directly. The app asks the sound server to
     give the card up first, the same way Exclusive mode does.

   The choice is saved and the track reopens there at the same position.
2. **Automatic** picks `pipewire`, then `pulse`, then `default`. If
   neither sound-server device is listed, install its ALSA plugin:
   - Gentoo: `media-plugins/alsa-plugins` with `USE="pulseaudio"`. It
     works with PipeWire's Pulse server too.
   - Debian/Ubuntu: `pipewire-alsa`.
   - Arch: `pipewire-alsa`.
   - Fedora: `pipewire-alsa`.
3. Check from a terminal:

   ```
   aplay -L | grep -E "^(pipewire|pulse|default|hw:)"
   ```

   `wpctl status` (PipeWire) shows which sink is the default.

The `Found no matching channel map` lines are libasound probing
surround layouts while listing devices. They are harmless.

### Exclusive mode on Linux

Shared output goes through the sound server's mixer. The samples reach
it untouched, so a lossless file shows "Lossless, shared output", but
the mixer can still resample or mix in other apps before the card.

**Exclusive mode** hands the card to the app alone:

1. The app asks PipeWire or PulseAudio to release the card over D-Bus
   (the `org.freedesktop.ReserveDevice1` protocol, the same one JACK
   uses). That is the card of the output picked under System → Output
   (`default:CARD=…`, `sysdefault:CARD=…` or `front:CARD=…`), or the
   default output's card when none is picked.
2. It closes its own shared stream: a `dmix` route on the same card
   holds the card too. Then it opens the card's `hw:` device at the
   file's own rate and word length, retrying for about a second while
   the card comes free.
3. Other apps on that card go silent until you turn it off or quit.
   The card goes back to the sound server automatically.

If the sound server refuses, playback stays shared and System → Output →
Exclusive status says why. The engine mixes in 32-bit float, so a
24-bit file is bit-perfect and a 32-bit integer file is rounded to 24.

Exclusive mode isn't available on Windows and macOS yet.

### Frame rate on Linux

WebKitGTK can hold animation at 60 fps on a faster display for three
reasons, and the app deals with each:

1. **A 60 fps preference.** WebKitGTK 2.42 and newer prefer 60 fps by
   default. The app turns that off at startup.
2. **No vblank source.** WebKit times frames from the kernel's DRM vblank
   events on the GPU driving your monitor, and falls back to a fixed
   60 Hz timer when it can't use them. It finds that GPU by matching
   GTK's name for the monitor (`DisplayPort-0` on X11 with AMD) against
   the kernel's (`DP-1`). Where the names differ, the app answers GTK's
   question with no name, so WebKit matches the monitor by its size
   instead. WebKit also needs to open `/dev/dri/cardN`: your user must
   be in the `video` group. On NVIDIA's driver, enable
   `nvidia-drm.modeset=1`.
3. **X11 without frame timings.** On X11, GTK 3 paints at the window
   manager's reported refresh only when the window manager sends frame
   timings (`_NET_WM_FRAME_TIMINGS`); otherwise it paints at 60 Hz. A
   Wayland session lifts this, as does GNOME's window manager on X11.

Beyond those, the app replays WebKitGTK's own search for the vblank
(the monitor's connector, its CRTC, one vblank wait) and checks whether
WebKitGTK is actually reading it. A page held at a steady 62 to 63 fps
is WebKitGTK's fallback timer; the most common reason is a WebKitGTK
built without libdrm, which the app detects from the library itself.

System → Renderer shows the display's refresh, the display server and
output, and, when the page animates below the display, a **Why not the
display's rate** box with what was found on your system and what to do.
The same findings are logged as `[ui] display:` and `[ui] frame pacing:`
lines in the terminal running `npm run dev`, the pacing ones five seconds
after startup, once the page is animating.

At high refresh rates the frame loop keeps the main thread light:

- Values that change every frame (the title's camera offset, the music's
  energy) are set on the elements that use them, never on the page root,
  which would restyle the whole page.
- The engine is polled at most every 6 ms, about the rate it analyses,
  and the poll runs off the window's main thread.
- Closed panels are hidden, so their glass blur costs nothing, and the
  dock's blur is kept small: it is recomputed every frame over the moving
  visuals.
- The dot camera reuses its matrices instead of allocating every frame.
- Dot theme LEDs are instanced quads rather than full-screen shaders, so
  the GPU shades the dots and skips the black between them.

### Engine tests

```
cd src-tauri
dbus-run-session -- cargo test --lib
cargo run --example gapless_test -- a.flac b.flac
```

The tests cover the loudness reference, the spectrum bands, the
resampler, device-name parsing, the card reservation handshake (run
against a stand-in sound server on a private D-Bus, which is what
`dbus-run-session` provides), the LRC parser, and the LRCLIB lookup
(against a local stand-in server). The example plays files headless
through the engine.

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
  reserve.rs    Linux: takes a sound card from PipeWire/PulseAudio (D-Bus)
  sysinfo.rs    GPU name and driver from sysfs and pci.ids
  pacing.rs     why WebKitGTK would hold the page below the display's
                rate (DRM connectors, device access, its vblank search
                replayed, X11 frame timings)
  scan.rs       folder scan, tags and art (lofty)
  log.rs        log lines to stderr and a file; never panics
  lyrics.rs     lyrics: .lrc beside the file, tags, then LRCLIB; LRC
                parser (line and word timing); on-disk cache
  examples/gapless_test.rs   headless engine check

src/
  index.html, styles/app.css, fonts/ (Archivo variable, OFL)
  js/bridge.js       Tauri invoke/listen, or the mock
  js/audioState.js   one poller per frame; derives hits, tempo, beat
                     phase, temperament
  js/gl/             visuals.js (the current theme's renderer),
                     renderer.js + shaders.js (Lacquer: band layers,
                     composite), dotRenderer.js + dotShaders.js (Dot:
                     planes in depth, camera), lyrics.js (glyph atlas,
                     line springs, karaoke wipe), ring.js (bar layout),
                     mat4.js, spring.js, program.js, adaptive.js
                     (resolution that holds the frame rate)
  js/lyrics.js       fetches lyrics per track; which line is sung, how far
  js/ui/             dock, library drawer and album wheel, system sheet
  js/prefs.js        persisted settings; palette.js holds the effect palettes
  js/layout.js       stage geometry shared by the GL and the CSS

scripts/install-linux.sh   release build plus app-menu entry, per user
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
- **The verdict** in the dock and System → Signal path:
  - **Bit-perfect**: exclusive output, and the engine changes nothing.
  - **Lossless, shared output**: the engine changes nothing, but the
    sound server's mixer sits between it and the card.
  - **Not bit-perfect**: resampled, channels remapped, volume below
    100%, or more bits than the output carries.

  Each comes with plain-language notes saying which.

## Stage

In Lacquer, every layer listens to one part of the spectrum and takes
that band's color from the palette, so you can see what each part of the mix is
doing:

- **Lows** (30–150 Hz, kick and bass):
  - a liquid corona around the cover that swells with the bass and pumps
    on kicks;
  - a pressure wave on every kick that refracts the whole scene as it
    passes and shoves the ribbons and glitter aside;
  - a lacquer floor that mirrors the scene and ripples as waves cross it.
- **Mids** (150 Hz–2.5 kHz, voices and instruments):
  - five silk ribbons, each shaped by the mid spectrum; a mid hit plucks
    them and the pluck runs outward;
  - the light rays.
- **Highs** (2.5–16 kHz, cymbals and air):
  - glitter that drifts faster as the highs rise and glints on hi-hats;
  - fizz on the corona's edge and a glint on the sung lyric.

The spectrum ring stands on the corona and shows all three, each bar in
its band's color. Sparks fly off the ring on peaks, off the ribbons on
plucks and off each finished lyric line.

### Dot theme

The same three bands, as planes of round LEDs at different depths:

- **Far panel** (lows): a field of LEDs that are off but faintly visible.
  Every kick rolls a swell across it: the lit crest rises toward you with
  a shallow trough behind, like a wave on water. The bass lifts a mound
  around the cover, and a raised dot-matrix clock shows time into the
  track in whichever corner is clear; its colon keeps the beat.
- **Equalizer** (mids): mirrored columns either side of the cover, read
  from the mid spectrum. Lit columns stand forward by their level, and the
  red peaks float ahead of them as they hold and fall. A mid hit sweeps a
  raised pluck outward and rolls the camera.
- **Stage**: the cover as a halftone relief, where brighter dots are both
  bigger and higher, so the picture stands off its backing like a pressed
  print; a new cover sweeps in on a raised wave. Around it, the track's
  progress as a ring of dots with a raised red head, and the lows' ring,
  which stacks outward and upward as the bass grows, into a crown that
  leans toward you.
- **Particles and lyrics**: big hits burst dots off the ring, flying
  toward the camera as well as outward. Lyrics are resampled as fine dots,
  and finished lines shed dots that drift out of the page.
- **Near sparkle** (highs): out-of-focus dots in front of everything.
  Hi-hats light a fresh handful.

The camera orbits the cover with the pointer and drifts on its own when
the pointer rests. It overshoots every move, dollies in on kicks and
shakes on big hits. **Parallax depth** in System → Visuals scales how far
it turns (both themes); **Pointer parallax** turns it off. **Relief**
scales how far lit dots rise; at 0% every plane is flat.

Each of those LEDs is its own small quad, drawn instanced: the vertex
shader works out its brightness, size and height, so only the dots
themselves are shaded, and the far panel draws only the cells the camera
can see.

## Lyrics

Press Y, or use the button on the title bar. Lyrics are looked for in
this order:

1. `Song.lrc` beside `Song.flac` (any case).
2. The file's own tags (`LYRICS`, `UNSYNCEDLYRICS`, `SYNCEDLYRICS`, ID3
   USLT). A timed copy wins over a plain one.
3. [LRCLIB](https://lrclib.net), if **Look up lyrics online** is on
   (System → Lyrics; on by default). The request carries the artist,
   title, album and length, and nothing else. Answers, including "not
   found", are cached in your cache folder under
   `ethereal-player/lyrics` (on Linux, `~/.cache/ethereal-player/lyrics`).
   Misses are asked again after a week.

Timed lyrics (LRC, including enhanced LRC with per-word times) light up
as they are sung. Plain lyrics scroll with the track. Long instrumental
gaps show a beat-pulsing pause. If the lines run early or late, move
**Timing** in System → Lyrics.

## Keys

| Key | Action |
| --- | --- |
| Space | Play or pause |
| ← / → | Seek 5 s |
| Shift + ← / → | Previous or next track |
| ↑ / ↓ | Volume |
| M | Mute |
| L | Library |
| Y | Lyrics |
| T | Theme (Lacquer or Dot) |
| S | System |
| F | Fullscreen |
| Esc | Close panels |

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
- **Lyrics are read-only**: there's no editor, and a wrong match from
  LRCLIB is fixed by putting a `.lrc` beside the file.
