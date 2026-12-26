# Visuals

The stage is one WebGL2 canvas behind the now-playing text and the
dock. Every layer listens to one part of the spectrum, so you can see
what each part of the mix is doing:

| Band | Range | Carries |
| --- | --- | --- |
| Lows | 30–150 Hz | kick and bass |
| Mids | 150 Hz–2.5 kHz | voices and instruments |
| Highs | 2.5–16 kHz | cymbals and air |

System → Visuals has a response slider per band, a switch per layer,
and an overall intensity. Press T to step through the themes: Lacquer,
Dot, Chrome.

![Lacquer](images/lacquer.jpg)

## Lacquer

Polished black chrome, like piano lacquer. The effects carry color: a
palette picked in settings, or "Mood", which drifts from cool to warm as
the music gets denser.

- **Lows**:
  - a liquid corona around the cover that swells with the bass and pumps
    on kicks;
  - a pressure wave on every kick that refracts the whole scene as it
    passes and shoves the ribbons and glitter aside;
  - a lacquer floor that mirrors the scene and ripples as waves cross it.
- **Mids**:
  - five silk ribbons, each shaped by the mid spectrum; a mid hit plucks
    them and the pluck runs outward;
  - the light rays.
- **Highs**:
  - glitter that drifts faster as the highs rise and glints on hi-hats;
  - fizz on the corona's edge and a glint on the sung lyric.

The spectrum ring stands on the corona and shows all three, each bar in
its band's color. Sparks fly off the ring on peaks, off the ribbons on
plucks and off each finished lyric line.

![Dot](images/dot.jpg)

## Dot

Monochrome dot-matrix planes set at different depths, red for accents,
and frosted-glass panels. Lit dots rise off their planes toward you.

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

What gives the planes body and air, each with its own switch:

- **Spectrum echo**: the far panel remembers the last two seconds of the
  spectrum and rolls them outward from the cover, lows at the bottom, highs
  at the top.
- **Light columns**: raised dots of the equalizer and the ring trail beads
  back to their panel, so their height shows from any angle.
- **Lace** (highs): two threads of fine dots outside the ring that part
  where the top of the spectrum is loud, turning against the ring.
- **Afterglow**: bright dots fade over a few frames, drifting outward.
- **Atmosphere**: light behind the cover and shafts streaming from it, as
  bright as the music is loud, and motes at every depth that each listen to
  one of the high bands.

The dots are lit as beads, and a band of reflected light slides across the
cover's relief as the camera swings. All of it follows the measured
spectrum, level and hits.

The camera orbits the cover with the pointer and drifts on its own when
the pointer rests. It overshoots every move, dollies in on kicks and
shakes on big hits.

![Chrome](images/chrome.jpg)

## Chrome

Liquid metal, Y2K. The stage is one raymarched scene, so the shapes flow
into each other and every surface mirrors every other: the globules
mirror the cover, the floor mirrors the whole cluster. Everything
reflects the same studio: an indigo sky, a pink-white horizon,
softboxes, and a ring light behind you that puts a round catchlight in
every globule.

- **Stage**: the cover as a domed glass pillow in a chrome tube bezel.
  The dome is a lens, so the picture swims a little under it, and it
  pumps with the bass. The played part of the bezel is anodized pink,
  and a liquid bead rides it at the playhead. Without a cover, a
  holographic disc.
- **Lows**: six chrome globules riding two orbit rings at their own
  speeds, so they catch up, merge and part. The bass swells them and
  kicks fling them outward. A mirror floor with a grid to the horizon;
  every kick rolls a ripple across it and a shockwave through the frame,
  and big hits splash droplets that bounce on the floor.
- **Mids**: ferrofluid spikes off the bezel, one per slice of the mid
  spectrum, mirrored left and right with the low mids at the top. A mid
  hit runs a pluck down both sides, knocks the rings and releases
  bubbles from the spike tips.
- **Highs**: a thin-film rainbow over all the metal that the highs
  brighten, twinkles in the sky, a trickle of bubbles off the floor, and
  four-point star glints: hi-hats light them on the globules, and every
  hot highlight throws a cross-star flare.
- **Lyrics**: chrome lettering, with a horizon through the strokes.
  Finished lines shed droplets and stars.

The camera is the Dot theme's: it orbits the cover with the pointer,
dollies on kicks, shakes and bulges the frame on big hits, and rolls on
mid hits.

## Motion settings

In System → Visuals → Surface and motion:

- **Pointer parallax** turns the camera's pointer follow on or off.
- **Parallax depth** scales how far it turns.
- **Relief** (Dot) scales how far lit dots rise; at 0% every plane is
  flat.
- **Gooeyness** (Chrome) sets how readily the globules, spikes and
  bezel flow into each other.
- **Camera punch** (under Mids) adds the beat's dolly, shake and roll.

## Frame rate and resolution

Turn on the frame rate overlay in System → Visuals. It reads "N of T
fps", where T is the target: your display's refresh rate divided by the
**Frame rate** setting. With **Render resolution** on Auto, the scene
drops resolution until it holds the target, then creeps back up.
System → Renderer shows the measured display refresh, the GPU, and the
renderer's own counters.

At high refresh rates the frame loop keeps the main thread light:

- Values that change every frame (the title's camera offset, the music's
  energy) are set on the elements that use them, never on the page root,
  which would restyle the whole page.
- The engine is polled at most every 6 ms, about the rate it analyses,
  and the poll runs off the window's main thread.
- Closed panels are hidden, so their glass blur costs nothing, and the
  dock's blur is kept small: it is recomputed every frame over the moving
  visuals.
- The Chrome theme marches rays only inside a sphere around the cover,
  hits the floor as a plane, and skips the spikes and the cover's slab
  wherever a cheap bound shows they can't be nearest. It is still the
  heaviest theme on the GPU; on Auto, resolution drops to hold the
  frame rate.
- The Dot theme's LEDs are instanced quads: the vertex shader works out
  each one's brightness, size and height, the GPU shades only the dots,
  and the far panel draws only the cells the camera can see. The afterglow
  and light shafts share one half-resolution pass; with everything on, a
  frame takes up to three quarters longer to draw than the plain planes
  (measured on a software renderer; a GPU will differ), and
  Afterglow, Atmosphere, Spectrum echo and Light columns can each be turned
  off.

On Linux, see also [why the page can run below the display's
rate](linux.md#frame-rate).
