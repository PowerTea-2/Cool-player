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
Dot, Chrome, TON 618, Phosphor.

The themes share one stage, one layout and one set of movements, and
differ in what everything is made of. The switches in System → Visuals
work in all five, except where a theme is named.

## The composition

Dot sets the layout, and every theme fills the same places. Radii are in
units of half the cover's height, from its middle; depth is in pixels from
the cover's plane, with the camera 1.25 window heights in front of it.

| Place | Where | Depth | Shows |
| --- | --- | --- | --- |
| Field | the whole window | −900 | lows, kick ripples, spectrum echo, clock |
| Equalizer | mirrored, from 1.95 outward to both edges | −260 | mids |
| Cover | the middle, a rounded square of radius 1 | 0 | the album art |
| Progress | a ring at 1.27, clockwise from the top | 0 | time into the track |
| Crown | 1.4 to 1.77 | 0, rising | lows |
| Lace | a fine ring at 1.88 | 0, rising | highs |
| Title | centered under the cover, from 2.08 | 0 | |
| Particles | bursting off the ring | 30 | big hits |
| Lyrics | a column right of the cover, which moves left for it | 110 | |
| Near sparkle | anywhere | 300 | highs |

What lies behind the lyrics is dimmed, in every theme. The numbers are in
`src/js/gl/composition.js`; a new theme takes them from there.

## The stage

Lacquer and Dot build the stage from planes of small lights set at
different depths. Lit ones rise off their plane toward you. Chrome, TON 618
and Phosphor put their own forms in the same places; [their
sections](#the-themes) say what each layer becomes.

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
- **Light columns** (Lacquer and Dot): raised lights of the equalizer and the ring trail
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

**Chrome** is liquid silver in a black studio. All the metal is one
raymarched surface, and all there is to see in it is the room: white
softboxes, the dark between them, and the metal's own reflection. The only
color is the cover's.

| Layer | What it is | Follows |
| --- | --- | --- |
| Metal pool | a sheet of dark metal behind the stage, its folds mirrored left and right | kicks roll swells across it, the bass lifts its middle, the spectrum echo crosses it as fine ripples |
| Equalizer | polished pins on a stream of metal, each with a droplet holding its peak | mids |
| Bezel | a poured rim round the cover, which lies under glass | |
| Progress | a wire, thick and lit where the track has been, a bead of mercury at its end | time |
| Crown | ferrofluid: spikes pulled out of a ring, letting go of a drop when they're long | lows |
| Lace | two fine wires that part and shiver | highs |
| Glints | short crosses off the hottest reflections | highs |
| Droplets | the particles and motes, as mercury | hits, highs |

Its settings: **Softboxes** (how bright the lamps are), **Flow** (how far
the metal moves on its own), **Metal pool**, **Glints** and **Scene
detail**.

![TON 618](images/ton618.jpg)

**TON 618** is a black hole, named after one of the heaviest known. The
cover stands before its shadow. Every ray of light is followed step by step
and bent by the hole's gravity, so the far side of the disk shows lifted
over the top and under the foot of the shadow, and the stars behind shift
as the camera moves.

| Layer | What it is | Follows |
| --- | --- | --- |
| Stars | the sky, bent on its way past | |
| Equalizer | the accretion disk, with real thickness, running out to both sides; streaks of plasma orbit faster further in | mids thicken and brighten it at their own distance and hurry its turning |
| Crown | the far half of the disk, bent round the shadow | lows brighten the gas nearest the hole and tear it into lanes |
| Shock rings | bright rings running outward through the gas | kicks, spectrum echo |
| Progress | a hair of light on the shadow's rim with a white-hot head | time |
| Lace | two threads of light round the hole | highs |
| Sparks | embers on their own orbits, thrown off the disk | highs |

The gas runs from white at the inner edge through amber and orange to dark
red. Its settings: **Lensing** (how hard light is bent; at 0% the disk is
flat), **Disk tilt**, **Beaming** (how much brighter the side turning toward
you is), **Stars** and **Scene detail**.

![Phosphor](images/phosphor.jpg)

**Phosphor** is a laboratory oscilloscope. One beam draws everything that
moves, on a coating that goes on glowing after the beam has passed. The
traces are the signal itself: the engine sends the stereo waveform that is
playing, and the traces are cut from it.

| Layer | What it is | Follows |
| --- | --- | --- |
| Far tube | a graticule, and on it the stereo figure: left against right, one each for lows, mids and highs | the waveform; mono draws a line, wide stereo opens it |
| Equalizer | two sweep units, left channel and right, with a trace each for highs, mids and lows inside the mid spectrum's envelope | the waveform, mids |
| Cover | the main tube, the picture as its raster | |
| Progress | a dial of 120 divisions and a pointer | time |
| Crown | the waveform bent round the tube, left channel on the left, on strokes that reach outward | the waveform, lows |
| Lace | a fine shaking trace | highs |
| Triggered sweeps | a bright beam crossing the screens | hits |

Its settings: **Tube** (classic green, amber, cool white or blue-white),
**Persistence**, **Scanlines**, **Stereo figures**, **Triggered sweeps**,
**Graticule** and **Cover in color**.

Two settings belong to some of the themes:

- **Ripple lens** (Lacquer, Chrome, TON 618): each kick's ripple bends the
  picture as it passes. In Lacquer it also splits its colors.
- **Cover backdrop** (Lacquer): the wall behind the stage takes the cover's
  colors.

The dock, meters, faders and panels follow the theme too: lacquer and square
keys, frosted glass and round LEDs, or dark glass with beads in silver, in
embers, or in the tube's own light.

## Motion settings

In System → Visuals → Surface and motion:

- **Pointer parallax** turns the camera's pointer follow on or off.
- **Parallax depth** scales how far it turns.
- **Relief** scales how far lit parts rise; at 0% every plane is flat.
- **Camera punch** (under Mids) adds the beat's dolly, shake and roll.

## Frame rate and resolution

Turn on the frame rate overlay in System → Visuals. It reads "N of T
fps", where T is the target: your display's refresh rate divided by the
**Frame rate** setting. With **Render resolution** on Auto, the scene
drops resolution until it holds the target, then creeps back up. A frame
rate far below the target drops it in one go.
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
- A theme's shaders are built side by side, where the driver can, while the
  previous theme stays up. A theme that isn't showing gives back the memory
  it draws to.
- The library makes rows and covers only near the part on screen, and does
  nothing while it's closed.
- The stage's lights are instanced quads: the vertex shader works out each
  one's brightness, size and height, the GPU shades only the lights, and
  the far panel draws only the cells the camera can see.
- The afterglow and light shafts share one half-resolution pass. If the
  GPU can't hold the frame rate, turn off Afterglow, Atmosphere, Spectrum
  echo or Light columns, which cost the most.

## What the themes need

All five need WebGL2. Half-float render targets give the bright parts their
range; without them the stage falls back to 8 bits and highlights clip
sooner.

- **Chrome and TON 618** follow a ray for every pixel, so they ask far more
  of the GPU than the others, and more the larger the window. They are made
  for a dedicated graphics chip. **Scene detail** draws them at three
  quarters or half resolution with fewer steps, while the text, the cover and
  the particles stay sharp; phones start at half. Automatic render resolution
  works on top of that.
- **Phosphor** is light on the GPU. It asks the engine for the waveform, a
  few kilobytes with each poll, which no other theme does.

Known limitations:

- TON 618's hole is a still one (Schwarzschild), and its picture is taken
  from much farther away than the stage's camera, so that it fits the
  window. Its brightness is set for the eye, not computed.
- With Persistence set long, Phosphor's trails keep to the stage when the
  camera turns, as they would on glass, but not when the window is resized:
  it starts with a clean tube.
- In Chrome, metal reflects other metal once. At half detail it reflects
  only the studio.

On Linux, see also [why the page can run below the display's
rate](linux.md#frame-rate).
