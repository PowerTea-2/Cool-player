# Ethereal Player

Tauri 2 (Rust backend, no Electron) + vanilla JS frontend (no bundler —
uses `window.__TAURI__` global, see note in `main.js`).

## Setup

```
# rust toolchain (if missing)
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.sh | sh

# tauri CLI
npm install

# linux only — webview + build deps

# Debian/Ubuntu
sudo apt install libwebkit2gtk-4.1-dev build-essential curl wget file \
  libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev \
  libdbus-1-dev pkg-config libasound2-dev

# Fedora
sudo dnf install webkit2gtk4.1-devel openssl-devel curl wget file \
  libappindicator-gtk3-devel librsvg2-devel dbus-devel \
  alsa-lib-devel gcc gcc-c++ make

# Void
sudo xbps-install -S webkit2gtk-devel base-devel gcc pkg-config curl \
  wget file openssl gtk+3-devel libappindicator librsvg-devel \
  dbus-devel alsa-lib-devel nodejs

npm run dev
```

## Structure

```
src-tauri/       Rust backend (also a lib crate: `ethereal_player`)
  src/lib.rs      exposes audio/beat/decode/fidelity/scan
  src/main.rs     tauri commands, app state
  src/audio.rs    Control/Session/RenderCtx: cpal+rtrb engine, gapless handoff
  src/fidelity.rs FidelityTier + negotiate_output() — exclusive/shared negotiation
  src/decode.rs   symphonia streaming decoder (one packet at a time)
  src/beat.rs     incremental bass/mid/treble FFT analysis
  src/scan.rs     folder scan, tag/art extraction (lofty)
  examples/
    gapless_test.rs   headless test: decode + play + gapless handoff, no UI

src/             frontend (webview)
  index.html      shell
  style.css       layout, library panel, carousel, fidelity badge, z-index stacking order
  main.js         wires tauri invoke -> UI, band/position/fidelity polling, shared bigHit driver
  parallax.js     pointer-driven album art depth (owns #art-sharp's transform)
  particles.js    firefly canvas (unused by default — removed for perf, see below)
  pulse.js        bass-band UI zoom pulse + big-hit punch layer (owns #stage's transform)
  oilring.js      iridescent oil-slick ring around the album art (3-hue constrained)
  bigHit.js       shared beat-tier detector — one instance, many readers
  albumImpact.js  chromatic aberration + blur/shadow punch (owns #art-sharp's filter/box-shadow)
  edgeEffects.js  converging edge streaks + vignette pulse, continuous bass-driven
  starfield.js    ambient frequency-mapped background field, dual-timescale buildup
  carousel.js     album wheel/carousel (§31) — 2D arc approximation, momentum + snap
```

## This session: three real bugs, from your live testing

### Album art turning pink/magenta — SVG filter bug, not a strength issue

`albumImpact.js`'s chromatic-aberration filter has three `feColorMatrix`
steps that each extract one color channel (R/G/B) from the source image.
The green-channel step was missing an explicit `in="SourceGraphic"` — per
the SVG spec, a filter primitive with no `in` attribute (other than the
very first one in a filter) implicitly takes the *previous* primitive's
result as its input instead. So that step was silently operating on the
red-channel-only intermediate result, not the actual source image — its
output came out as essentially zero, meaning the green channel never
contributed to the final composite *at all*, for any aberration amount,
including zero. Red + blue with no green is magenta, unconditionally.
Fixed by making all three channel-extraction steps explicitly
`in="SourceGraphic"`.

### Twitchy zoom + missed beats — one shared bug, both symptoms

`beat.rs`'s `BandAnalyzer` normalized bass/mid/treble against **one shared
running peak**, despite its own doc comment saying each band gets its
*own*. In practice: whichever band had the loudest raw energy at any
moment set the peak that *all three* bands were divided by. A loud
treble/mid moment (a hi-hat, a vocal) would inflate that shared peak,
which then suppressed the *normalized* bass reading for a while afterward
(slow 0.999-per-hop decay) — regardless of what bass itself was doing.
That's both symptoms from one bug: bass reads as erratic because it's
partly reacting to unrelated treble/mid content ("twitchy"), and a real
bass hit shortly after a loud treble moment can get pushed below
`bigHit.js`'s threshold by an artificially inflated divisor ("missed
beats"). Fixed with three independent peaks — `bass_peak`, `mid_peak`,
`treble_peak` — each only tracking and normalizing its own band.

Also softened `pulse.js`'s `SMOOTHING`/`ATTACK` slightly as a
complementary tune (0.25→0.18, 0.5→0.35) — the independent-peaks fix
should be the real improvement here; this just trims a bit of residual
frame-to-frame jitter on top. Left `bigHit.js`'s `THRESHOLD` (0.72)
untouched — if beats still feel like they're not registering after this
fix, that constant is the next thing to loosen, but I didn't want to
blind-tune it on top of a real structural fix without being able to test
either change.

### Oil ring wobble moved from bass to treble

Per feedback that the wobble ("tentacles") read as one more bass-driven
thing among several. `oilring.js`'s wobble amplitude now scales with
treble instead of bass; the blob's base size (`BASE_RADIUS`) was already
a constant and is untouched — only how far the outline reaches beyond it
changed drivers. Rim brightness/rotation-speed were already treble-driven
from before and are unchanged. `smoothedBass` (now unused after the swap)
removed from the file rather than left dead.

## This session: performance fixes + carousel (§31)

### Two real bugs found and fixed

- **"Effects stop after switching tracks" / general lag over a session** —
  root cause: `renderTrackList()` did a full `innerHTML = ""` teardown and
  complete rebuild of the *entire* track list (every `<li>`, every click
  listener) on **every single track change** — manual switches and every
  gapless auto-advance alike. For any real library that's real,
  synchronous, main-thread-blocking work, and JS's single-threaded nature
  means every rAF-driven visual effect visibly freezes for that duration —
  this matches "effects stop while it plays" exactly, and repeated
  automatically through a gapless-chain listening session, the cumulative
  DOM/listener churn plausibly explains "gets laggy after a while" too.
  Fixed: `playTrackAt`/`handleTrackChanged` now call a new
  `updateActiveRow()` that only moves the `.active` class between two
  `<li>` elements (via a `data-index` attribute), instead of rebuilding
  anything. Full rebuilds are now reserved for when the actual data
  changes (a new folder scanned) or the search/album filter changes.
- **A `ReferenceError` I introduced and caught before shipping** — while
  removing fireflies, I deleted `particles.js`'s import but missed the
  leftover `initFireflies(...)` call at the bottom of `main.js`. That
  would throw at module-load time, and since this is a plain `<script
  type="module">` with no try/catch around its top-level init block, the
  exception would have silently killed *every line after it* — every
  other visual effect's init call, all three polling loops, and
  `autoDetectLibrary()`. To be clear about what this is and isn't: this
  could **not** be the cause of what you actually experienced, since it
  would have prevented the library from ever loading at all — it's a bug
  from my own edit a few steps earlier in this same session, caught on
  review before it ever reached you. Worth naming directly rather than
  quietly folding it into the other fix, since they're unrelated.

### Fireflies removed (perf, per request)

`particles.js` is untouched on disk but no longer imported or initialized
in `main.js`. To bring them back: uncomment the two lines flagged with
`particles.js` in `main.js`'s import block and init block.

### Streaks reworked — continuous instead of one-frame pops

`edgeEffects.js`'s streaks were driven *entirely* by the big-hit pulse,
which is itself a fast-decaying spike (~150ms) on a discrete threshold
crossing — meaning streaks only ever appeared as a brief flash right after
a qualifying hit, with nothing in between. Reworked to add a continuously-
tracked, smoothed bass envelope (its own attack/release, same pattern as
`pulse.js`/`particles.js`) as a baseline that's always present and eases
in/out across many frames; the big-hit pulse now layers an *additional*
kick on top for real peaks, rather than being the only thing driving them.
This is what "scale on the beat range" and "less 1 frame, go in smooth"
needed structurally, not just a tuning tweak.

### Bumped per request

- `pulse.js`: `MAX_ZOOM` 0.22 → 0.4, `BIG_HIT_EXTRA_ZOOM` 0.1 → 0.3 — a
  real, noticeable punch instead of the previous subtle version.
- `albumImpact.js`: aberration/blur/shadow ranges increased alongside it
  ("and stuff"), plus a genuine perf fix: writing to the SVG filter's
  offsets and `#art-sharp`'s `filter`/`box-shadow` unconditionally every
  frame forces WebKitGTK to recompute the whole filter graph 60×/sec even
  when nothing is meaningfully changing (true for most of a track). Now
  skips the write when the value moved less than a small epsilon since
  last frame — same visual result, less idle-frame cost.

### Carousel (§31) — "continue with the scroller"

Implemented as a horizontal arc strip *inside* the library panel (above
the search box), not a full-screen dedicated view — a deliberate scope
reduction given I can't visually test any of this, chosen to bound the
risk to one contained UI element rather than a full-app layout change.

- **Arc**: a 2D approximation (`translateY` curve + scale/blur/grayscale
  falloff by distance from center) rather than true CSS 3D perspective.
  Real 3D transforms are much harder to get looking right (clipping,
  distortion) inside a ~300px-wide panel without being able to see the
  result — this was the safer choice given that constraint.
- **Momentum**: drag tracks the pointer 1:1; release computes velocity
  from a short position/time history, decays it by a friction factor each
  frame (inertia), then eases into a magnetic snap to the nearest whole
  album once velocity drops below a threshold — never a discrete jump.
- **Expand into tracklist**: clicking the centered album filters the
  existing sidebar list to just that album (a small chip appears to clear
  the filter back to the full grouped view) via
  `document.startViewTransition` when the browser supports it (progressive
  enhancement — untested against WebKitGTK's actual support), with a
  plain instant fallback otherwise.
- Item DOM nodes are created once in `setAlbums()`; the per-frame loop
  only updates `transform`/`filter`/`opacity` on them — applying the same
  fix as `updateActiveRow()` from the start here, rather than repeating
  the full-rebuild mistake in new code.
- Album covers are fetched eagerly (one representative track's art per
  album folder, in parallel) when a folder loads — matches this project's
  stated "small local folders" scope; would need lazy-loading for a much
  larger library.

**Least-tested part of this session, by a wide margin**: I have no way to
preview drag feel, arc curvature, or momentum tuning in this environment.
The interaction logic is internally consistent by inspection, but "does
this actually feel good to drag" needs your hands on it.

## This is a full audio-engine rearchitecture

Following a bit-perfect playback engine blueprint, this replaced the
previous rodio-based, whole-file-decode, 1s-crossfade engine entirely:

|                | Before                           | Now                                          |
|----------------|-----------------------------------|-----------------------------------------------|
| Audio I/O      | `rodio` (built on cpal)           | raw `cpal`, plus `wasapi` on Windows            |
| Decoding       | whole file into memory up front  | streaming, one packet at a time (`rtrb` ring buffer, ~5s watermark) |
| Track transition | 1s equal-power crossfade       | true sample-accurate gapless (same-format tracks), or an honest small-gap reopen (format changes) |
| Output mode    | always shared/OS-mixed            | attempts exclusive/native-rate first, falls back to shared, tier is reported truthfully either way |

**Scope for this pass was the audio engine only** — no SQLite library
database, no MusicBrainz/ListenBrainz discovery. Those are unimplemented,
not started.

### Fidelity negotiation — what's real vs. drafted

- **Linux**: real and complete. cpal's ALSA backend, given a raw `hw:`/
  `plughw:` device name (as opposed to `default`, usually already routed
  through dmix/PipeWire/PulseAudio), gets exclusive hardware access as a
  natural consequence of ALSA's own semantics — only one process can open
  a raw device at a time. If PipeWire/PulseAudio holds the card, the open
  attempt just fails, which is exactly the signal `fidelity.rs` checks for
  to fall back to `BestEffort`. No extra crate needed beyond cpal itself.
- **Windows**: negotiation logic is drafted in `fidelity.rs`'s
  `windows_exclusive` module using the `wasapi` crate, but **there is no
  working exclusive-mode render loop wired up**. WASAPI exclusive mode
  needs its own COM render loop (`GetBuffer`/`ReleaseBuffer` against the
  `AudioClient`), completely separate from cpal's callback mechanism —
  actually building and testing that requires a real Windows machine,
  which wasn't available anywhere in this session. Rather than claim
  `ExclusiveBitPerfect` while silently producing no audio through an
  unfinished path (exactly the class of bug this project already hit once
  for a different reason — see below), Windows currently always resolves
  to `BestEffort`, honestly. Finishing the real render loop is flagged
  follow-up work, not done here.
- **macOS**: no exclusive-mode attempt at all — no CoreAudio-specific code
  exists in this pass. Always `BestEffort`. Not covered by the source
  blueprint either.

**Bottom line: only test the Linux exclusive path for real right now.**
Windows/macOS will play back correctly (`BestEffort`, same as before) but
won't ever show `ExclusiveBitPerfect` until more work lands.

### Gapless — what "true" means here, and its real limit

A track transition is only genuinely gapless (zero-gap, sample-accurate,
no fade) when the next track's native sample rate *and* channel count
match whatever the currently-open output stream is already configured
for. `Control::queue_next` checks this explicitly. If they match, the next
track decodes into a second ring buffer and the render callback swaps to
it the instant the first one's buffer empties — no crossfade, no fade, no
click.

If the format differs (a 44.1kHz rip next to a 96kHz one, say), a
sample-accurate swap isn't physically possible without reopening the
output device — so the engine doesn't pretend otherwise. It waits for the
current track to actually end, then opens a fresh session for the next
one, same as a manual track switch (small gap, not gapless, but honest).
This is the same tradeoff real bit-perfect players (foobar2000, JRiver,
etc.) all have — it's inherent to exclusive/native-rate output, not a
shortcut taken here.

### A real correctness bug caught and fixed during this rewrite

`rtrb::Producer::push()` has exactly one error variant ("buffer full") —
no "the other side is gone" case. That matters here: if a `Load`/
`QueueNext`/`Seek` supersedes a decode thread that's still running (its
target `Consumer` gets dropped), that thread's backpressure retry-loop
would otherwise spin forever against a `Consumer` nobody will ever read
from again — a real leaked-thread bug, not hypothetical, since rapid
track-switching is completely normal usage. Fixed with an explicit
`Arc<AtomicBool>` cancel signal per decode thread, checked in the retry
loop, since rtrb's own Result can't distinguish these two cases.

### Fixed after first real test run

- **Silence returning permanently after a few minutes**: `load()` was
  tearing down the old session (`_stream` drop, stopping audio
  immediately) *before* confirming the new one actually built
  successfully. If the new one failed for any reason — including a
  plausible transient race where PipeWire/ALSA hasn't fully released a
  device the instant a stream drops — there was no session left at all:
  total, permanent silence, with nothing to fall back to. This hits
  specifically on the format-mismatch reopen path (`tick()`'s handling of
  `RenderEvent::Ended` + `pending_reopen`), which fires mid-playback once
  a queued next track's native format doesn't match. Fixed: build the new
  session first, only swap out the old one on success; a failure now
  leaves whatever was already playing untouched instead of going silent.
- **Seek bar stuck / not interactive, duration wrong**: `duration_secs`
  was hardcoded to `0.0` in `Control::tick()`'s position reporting (with a
  comment saying the frontend has its own value) — but the position-poll
  loop was *also* unconditionally writing that `0` into `seek.max` every
  250ms, stomping the frontend's correct scan-time value almost
  immediately after every track load. A range input with `max=0` has
  nothing to drag across, hence "not interactive." Fixed both ends:
  `Session` now carries a best-effort `duration_secs` (from the decoder's
  `total_frames` when the container declares one) instead of a hardcoded
  0, and the frontend now tracks its own `currentDuration` from scan-time
  (lofty) metadata independently of the poll, so it's correct even for
  files where the container doesn't declare a frame count at all.

### `[audio] output: default (BestEffort: ExclusiveDenied)` + ALSA noise

Expected, not a bug. PipeWire holds the card, so every raw `hw:`/
`plughw:` probe in `fidelity.rs`'s exclusive attempt fails — the
`pcm_dmix`/`pcm_route` lines are libasound's own C code logging those
failed attempts, not this app. Falling back to `BestEffort` is exactly
correct behavior here (see the fidelity negotiation section above) — with
PipeWire/PulseAudio active, `BestEffort` is the expected common case on
Linux, not a malfunction. The one real cost: this probe loop runs on every
`Load`, adding a bit of time and always printing that noise. Not fixed —
flag if it's worth detecting a running PipeWire/Pulse session and skipping
straight to `BestEffort`.

### UI additions this round

- **Bass pulse exaggerated** (`pulse.js`): `MAX_ZOOM` 0.06 → 0.22, snappier
  attack — a real punch on the beat instead of barely perceptible.
- **Oil-slick ring visualizer** (`oilring.js`, new): a dark, organically
  wobbling blob behind the album art (bass drives wobble amplitude) with a
  slowly-rotating rainbow iridescent rim (treble drives brightness/
  thickness) — self-contained, creates its own canvas and inserts it into
  `#stage`, no HTML/CSS changes needed elsewhere. Uses
  `CanvasRenderingContext2D.createConicGradient` for the rotating rainbow
  rim, guarded with a feature check (falls back to just the dark blob, no
  rim, if unsupported) — should be fine given this project's minimum
  webkit2gtk-4.1 requirement, but untested against the actual rendering
  since there's no way to visually preview this in this environment.

### Known gaps / not done

- **Volume**: the render callback's `volume_gain` plumbing exists
  (multiplied per-sample) but nothing sets it away from unity gain — no
  `SetVolume` command, no UI slider. When one's added: it should only
  apply that software path in `BestEffort` tier; `ExclusiveBitPerfect`
  should defer to hardware volume (ALSA mixer element / Windows
  `IAudioEndpointVolume`), matching the blueprint's Section 9 — not
  implemented, and the `alsa` crate was deliberately left out of
  `Cargo.toml` rather than added-but-unused.
- **`TrackState`/`TrackError`** (Loading/Playing/Draining/Error) are
  tracked internally (`audio.rs`) but not exposed via a Tauri command yet
  — no frontend need for it this pass. Same treatment as `detect_downbeats`
  before it: implemented, currently unreachable externally, expect a
  `dead_code`-style compiler note, harmless.
- **Edge case**: if `QueueNext` is called with a format-incompatible path
  (queuing an honest reopen), then called *again* with a format-compatible
  one before the first ever resolves, the earlier incompatible reopen gets
  correctly cleared — but not the reverse ordering (compatible-then-
  incompatible doesn't retract an already-in-flight gapless prefetch).
  Documented in `audio.rs`'s `queue_next`. Not hit by the frontend's actual
  calling pattern (one `QueueNext` per track start).
- **Fidelity badge** was added to the UI (small, next to the now-playing
  text) since the blueprint calls it out specifically as a UI-facing
  requirement — otherwise this pass avoided frontend changes beyond that.

## Visualizer rework (doc v8, §27-32)

Scope for this round was the visualizer/UI sections only — §31 (album
carousel/wheel picker) was explicitly deferred, not started; it's a
separate large navigation feature, not a visual effect.

### A direct conflict with your own prior direction, resolved toward the doc

You'd earlier asked for the oil ring's rim to be a full rainbow. This doc
is specific and detailed about why that's wrong: §27 — *"constrain the
palette to 2-3 hues for anything additively blended... a wide rainbow
sums toward muddy gray-brown instead."* Treated the doc as the newer,
more specific instruction and tightened `oilring.js`'s rim from a full
360° sweep to 3 fixed hues (magenta/cyan/gold). Flagging this explicitly
in case that's not the tradeoff you wanted — easy to revert.

### What shipped

- **`bigHit.js`** — one shared beat-tier detector (§27's core mechanic):
  edge-triggered on bass crossing a high threshold, with a cooldown and a
  decay curve, so effects read a smoothly-fading "how big was the last
  hit" value instead of a bare boolean. Driven from exactly one place
  (`main.js`'s `pollBands`, where fresh band data actually arrives) —
  every visual module just *reads* the resulting shared value each frame.
  This matters because `update()` is stateful (edge-triggering, cooldown
  tracking); calling it redundantly from several independent rAF loops
  would corrupt that state.
- **`oilring.js`** (reworked) — bass still drives wobble amplitude
  (§27: bass = big/slow/enveloping), but treble now drives the rim's
  rotation *speed* as well as its brightness (§27: treble = small/fast/
  sharp — a shimmer that visibly speeds up on highs reads as "sharp" in a
  way a same-speed-but-brighter rim doesn't). Palette tightened per above.
  A real bug caught and fixed while writing this: the rotation-speed
  increment used `t - (frame.lastT || t)`, which evaluates to `t - t = 0`
  on the very first call... except `frame.lastT` starts `undefined`, so
  it was actually computing `t - undefined = NaN` — and `NaN` poisons
  every subsequent `+=` forever, freezing rotation from frame one onward,
  permanently. Fixed with a properly-initialized closure variable and an
  explicit `dt = lastT === null ? 0 : t - lastT` guard.
- **`albumImpact.js`** (new) — §28's replacement for the earlier "sparks"
  idea: a brief chromatic-aberration flicker (via an SVG filter — there's
  no native CSS chromatic-aberration) plus a short blur and a growing
  drop-shadow, all converging *inward* rather than throwing anything
  outward from the art. Small on ordinary beats (driven by treble),
  the full punch gated to the shared big-hit pulse. Owns only
  `#art-sharp`'s `filter`/`box-shadow` — deliberately never `transform`,
  which `parallax.js` already owns on that same element; verified there's
  no property collision between the two.
- **`edgeEffects.js`** (new) — §29's converging streaks + vignette pulse.
  Approximates radial motion blur cheaply (several parallel strokes per
  streak at decreasing opacity, rather than true per-pixel radial
  sampling) — reads as speed at a fraction of the cost. Streak angle/
  length re-jitter by ±10-15% on each new hit (latched so it re-rolls once
  per hit, not continuously while the pulse decays) so repeated triggers
  don't look like a canned loop, per the doc's specific callout.
- **`starfield.js`** (new) — §30's ambient background. ~260 points mapped
  to vertical thirds by frequency band (bass bottom, mids middle, highs
  top — the standard spectrogram/waterfall convention the doc names
  directly), each with its own fast (per-frame band read) and slow
  (rolling loudness trend, ~5-15s decay) brightness driver, so quiet
  passages have their own subtle life and loud sections have somewhere to
  build from. Includes the rare single-star streak easter egg on a strong
  hit, kept genuinely rare per the doc's own instruction not to overuse it.
  Color kept near-white/pale-blue, deliberately outside the oil ring's
  accent palette, so it stays background rather than competing for
  attention.
- **`pulse.js`** (extended, not replaced) — kept the existing ambient
  bass zoom, added an optional big-hit "punch" layered on top of the same
  `scale()` transform (one owner of `#stage`'s transform, not two modules
  fighting over it each frame).
- **Hann windowing** (`beat.rs`) — §32 specifically calls for Hann-
  windowed FFT blocks; the analyzer was using an implicit rectangular
  window, which causes spectral leakage (energy bleeding across frequency
  bins) and noisier band readings. Precomputed once per analyzer, applied
  before every FFT call — pure analysis-math change, doesn't touch the
  decode/render audio path at all, so it carried none of the risk a
  playback-path change would.
- **IPC poll rate** (`main.js`) — bumped `pollBands` from ~30Hz to ~60Hz,
  matching §32's explicit "throttle to roughly 60Hz... the eye can't tell
  the difference above that" guidance (was previously under that anyway,
  just not at the doc's specific number).
- **z-index stacking order** — established one coherent order across old
  and new layers instead of ad-hoc per-module guesses: `0` stage (art +
  oil ring) → `1` scrim → `2` starfield → `3` fireflies → `4` edge streaks
  → `5` UI (now-playing/transport/library panel, bumped up from `3` to
  make room). Two of the new modules initially picked z-index values that
  collided with existing layers (starfield at the scrim's `1`, edge
  effects at fireflies' old `2`) — caught and renumbered before shipping.
- **`particles.js` (fireflies), caught on final review** — hue was still
  `55 + rand*140` (a continuous gold-through-green-through-cyan spread),
  the same wide-palette issue just fixed on the oil ring, and it wasn't
  wired to the shared big-hit pulse at all. Tightened to the same 3-hue
  set as `oilring.js` (magenta/cyan/gold) so the whole screen reads as one
  palette rather than the ring being disciplined next to fireflies
  scattered across a wider range, and added a brief glow/size kick on
  `bigHit` so a real peak reads across every layer together.

### Known gaps vs. the doc, this round

- **§32's three-thread split**: the doc wants FFT analysis on its own
  dedicated thread, fully separate from decode. Our analyzer currently
  runs *inside* the decode thread (still correctly kept off the render/
  audio-callback thread, which is the constraint that actually matters
  for glitch-free audio — but not the doc's specific three-way split).
  Not changed this round: restructuring thread boundaries touches the
  audio path you just confirmed is working perfectly, there's no
  toolchain here to verify a threading change is safe, and this round's
  declared scope was the visualizer. Flagging honestly rather than
  quietly changing audio-critical code, or quietly claiming compliance
  without doing it.
- **WebGL** (§32 suggests it for headroom at "a few hundred" points):
  stayed on Canvas2D. At desktop scale, a few hundred points and a couple
  dozen streaks is comfortably within Canvas2D's budget; WebGL would mean
  a shader pipeline for marginal benefit at this scale. Flagged in an
  earlier turn rather than silently decided.
- **Genuinely can't preview any of this visually** — no way to render a
  webview from this environment. Everything above is correct by
  inspection and consistent with itself (verified z-index, verified no
  property collisions, verified the shared detector's call discipline),
  but the actual on-screen feel — is the palette really not muddy, does
  the streak jitter actually read as organic, is 260 stars too many or
  too few — can only be judged by actually running it. Tell me what
  looks/feels off and it's a quick, targeted fix from there.

## Running things

Headless engine test, no Tauri window:

```
cd src-tauri
cargo run --example gapless_test -- /path/to/track1.flac
cargo run --example gapless_test -- /path/to/track1.flac /path/to/track2.flac
```

Watch for the `[audio] output: ...` line — confirms which device and tier
got negotiated. Full app:

```
npm run dev
```
