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

The themes share one stage, one layout and one set of movements, and
differ in what everything is made of. The switches in System → Visuals
work in all three.

## The stage

Planes of small lights set at different depths. Lit ones rise off their
plane toward you.

- **Far panel** (lows): a field of lights that are off but faintly
  visible. Every kick rolls a swell across it: the lit crest rises toward
  you with a shallow trough behind, like a wave on water. The bass lifts a
  mound around the cover, and a raised clock shows time into the track in
  whichever corner is clear; its colon keeps the beat.
- **Equalizer** (mids): mirrored columns either side of the cover, read
  from the mid spectrum. Lit columns stand forward by their level, and the
  peaks, in the accent color, float ahead of them as they hold and fall. A
  mid hit sweeps a raised pluck outward and rolls the camera.
- **Cover**: built from the same lights as a relief, where brighter parts
  stand higher; a new cover sweeps in on a raised wave. Around it, the
  track's progress as a ring with a raised head in the accent color, and
  the lows' ring, which stacks outward and upward as the bass grows, into
  a crown that leans toward you.
- **Sparks and lyrics**: big hits burst sparks off the ring, flying toward
  the camera as well as outward. Finished lyric lines shed sparks that
  drift out of the page.
- **Near sparkle** (highs): out-of-focus lights in front of everything.
  Hi-hats light a fresh handful.

What gives the planes body and air, each with its own switch:

- **Spectrum echo**: the far panel remembers the last two seconds of the
  spectrum and rolls them outward from the cover, lows at the bottom, highs
  at the top.
- **Light columns**: raised lights of the equalizer and the ring trail
  beads back to their panel, so their height shows from any angle.
- **Lace** (highs): two fine threads outside the ring that part where the
  top of the spectrum is loud, turning against the ring.
- **Afterglow**: bright lights fade over a few frames, drifting outward.
- **Atmosphere**: light behind the cover and shafts streaming from it, as
  bright as the music is loud, and motes at every depth that each listen to
  one of the high bands.

All of it follows the measured spectrum, level and hits.

The camera orbits the cover with the pointer and drifts on its own when
the pointer rests. It overshoots every move, dollies in on kicks and
shakes on big hits.

## The themes

![Lacquer](images/lacquer.jpg)

**Lacquer** is a wall of square keys under black piano lacquer. Unlit keys
are black and only catch the room's reflections; lit ones glow through
their glossy coat. The colors come from a palette picked in settings, or
"Mood", which drifts from cool to warm as the music gets denser. The cover
is a mosaic of colored keys.

![Dot](images/dot.jpg)

**Dot** is a monochrome LED matrix: round white lights, one red for
accents, the cover as a halftone and the lyrics resampled as fine dots.

![Chrome](images/chrome.jpg)

**Chrome** is mirror beads, Y2K: ice, lilac and pink. Each bead reflects
the same studio, with an indigo sky, a pink-white horizon and softboxes,
and carries an oil-film rainbow at its rim. The cover sits in a polished
bezel, and hot reflections throw four-point stars.

Lacquer and Chrome also have:

- **Ripple lens**: each kick's ripple bends the picture as it passes and
  splits its colors.
- **Cover backdrop**: the wall behind the stage takes the cover's colors.

The dock, meters, faders and panels follow the theme too: they're lit in
square keys, round LEDs or beads, on lacquer, frosted glass or chrome gel.

## Motion settings

In System → Visuals → Surface and motion:

- **Pointer parallax** turns the camera's pointer follow on or off.
- **Parallax depth** scales how far it turns.
- **Relief** scales how far lit parts rise; at 0% every plane is flat.
- **Iridescence** (Chrome) sets how strong the rainbow at the beads' rims
  is.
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
- The stage's lights are instanced quads: the vertex shader works out each
  one's brightness, size and height, the GPU shades only the lights, and
  the far panel draws only the cells the camera can see.
- The afterglow and light shafts share one half-resolution pass. If the
  GPU can't hold the frame rate, turn off Afterglow, Atmosphere, Spectrum
  echo or Light columns, which cost the most.

On Linux, see also [why the page can run below the display's
rate](linux.md#frame-rate).
