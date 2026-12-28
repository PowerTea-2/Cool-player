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

The themes share one stage and one layout. What fills the places, how it
moves and how it takes the music differ: each is a piece of equipment of its
own, not a coat of paint. The switches in System → Visuals work in all five,
except where a theme is named.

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

Dot builds the stage from planes of small lights set at different depths.
Lit ones rise off their plane toward you. The other four put their own forms
in the same places; [their sections](#the-themes) say what each layer
becomes. In Dot:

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
  stand higher; a new cover is written in row by row. Around it, the
  track's progress as a ring with a raised head in the accent color, and
  the lows' ring, which stacks outward and upward as the bass grows, into
  a crown that leans toward you.
- **Sparks and lyrics**: big hits burst sparks off the ring, flying toward
  the camera as well as outward. Finished lyric lines shed sparks that
  drift out of the page.
- **Near sparkle** (highs): out-of-focus lights in front of everything.
  Hi-hats light a fresh handful.

What gives the stage body and air, each with its own switch:

- **Spectrum echo**: the far panel remembers the last two seconds of the
  spectrum and rolls them outward from the cover, lows at the bottom, highs
  at the top.
- **Light columns** (Dot): raised lights of the equalizer and the ring trail
  beads back to their panel, so their height shows from any angle.
- **Lace** (highs): two fine threads outside the ring that part where the
  top of the spectrum is loud, turning against the ring.
- **Afterglow**: bright lights fade over a few frames, drifting outward.
- **Atmosphere**: light behind the cover and shafts streaming from it, as
  bright as the music is loud, and motes at every depth that each listen to
  one of the high bands.

All of it follows the measured spectrum, level and hits.

The camera orbits the cover with the pointer and drifts on its own when
the pointer rests. How it does that is the theme's:

| Theme | Pointer | Kicks and hits | Leads |
| --- | --- | --- | --- |
| Lacquer | gentle, unhurried | hardly move it; nothing shakes | mids |
| Dot | quick, a little past the mark | dolly in, shake and roll | all three alike |
| Chrome | smooth | a slight push; the metal does the moving | lows |
| TON 618 | slow and wide, so the sky is seen to bend | one long push on big hits | lows |
| Phosphor | quick and dead still after | hardly move it; the beam does the moving | the waveform |

Your settings scale these. The numbers are in `src/js/gl/motion.js`.

## Playing with the pointer

**The ring round the cover turns the track**, in every theme, like a record
under a DJ's hand. Drag it clockwise and the music runs ahead, faster the
faster you turn. Drag it back and it plays backward. Hold it still and it
stops. Let go and it carries on from there; a paused track stays paused. A
label by the pointer shows the time and the speed.

Anywhere else, the pointer does something different in each theme:

| Theme | Move | Press and drag, or click |
| --- | --- | --- |
| Lacquer | the key under the pointer goes down, and the strings it passes sound (to the eye; no notes are added to the music) | keys go down all the way; a click rolls a band of light over the polish |
| Dot | writes on the panel in light, and lifts the cover and the equalizer toward you | writes in red; a click runs outward cell by cell |
| Chrome | a magnet: spikes, rods and droplets are drawn out toward it, and the pool swells | pulls harder; a click sends out a ripple |
| TON 618 | a small mass of its own, bending the stars and the disk behind it | grows heavier; a click sends a shock front through the disk |
| Phosphor | a magnet held to the glass, bending the traces and the picture, with a faint beam that follows it | draws brightly on the screen; a click triggers every sweep at once |

**Play with the pointer**, in System → Visuals → Surface and motion, turns the
second part off. The ring always works. Phones have neither.

## The island

The controls are one body at the foot of the window, and everything opens
out of it:

- Library, Discover and System aren't separate windows. The dock grows into
  each, flows from one to the next, and keeps the transport at its foot.
- Left alone while music plays, it draws in to a pill with the cover, the
  title and a pulse, and after seven seconds melts away. Any movement, or
  Tab, brings it back. **Hide controls while listening** turns this off.
- A new track swells the pill for a moment to show what's playing. Messages
  open inside the body too.
- The volume and the output's verdict stay folded until the pointer is on
  them. A volume key unfolds the fader for a moment.
- An import fills a ring round Discover's button and the pill's cover.

It moves on springs, so it can be turned round halfway. With reduced motion
set in the system, every state is simply there. Phones keep their own layout.

## Edge waves

Hits send waves in from the window's edge. Each starts at a point on the
boundary, runs toward the cover, gathers as it goes and dies out before it
gets there. Kicks send broad ones, big hits three at once, mid hits narrower
ones, and hi-hats small quick ones; in Lacquer a held voice sends gentle ones
too. Up to eight run at a time.

When, where and how strong is decided in one place (`src/js/gl/edges.js`).
Each theme draws them its own way:

- **Lacquer**: lamplight sliding over the polish of the lid, the strings and
  the keys.
- **Dot**: pulses stepping from cell to cell, with the cells behind them
  dying away.
- **Chrome**: swells under the metal that bend what it reflects.
- **TON 618**: ripples in space. Nothing is drawn; the light that crosses
  them is bent.
- **Phosphor**: strokes of the beam that carry the signal and leave a short
  trail.

**Edge waves** and **Edge wave strength** are in System → Visuals → Surface
and motion.

## The themes

![Lacquer](images/lacquer.jpg)

**Lacquer** is a grand piano, taken apart and floating round the cover in a
dark hall with one warm lamp. The keys are solid ivory and ebony. They turn on
a pivot, and a spring brings each one back up with a small bounce.

| Layer | What it is | Follows |
| --- | --- | --- |
| Field | strings running back under the black lid, which holds one long reflection | each string is a place in the spectrum, and what sounded there travels away along it |
| Equalizer | a keyboard either side of the cover, lower register left, upper right, meeting in the mids | the spectrum from the upper bass to the presence of a voice |
| Cover | the picture in a black frame with a brass fillet | |
| Progress | a line of brass inlay with an ivory stud | time |
| Crown | eight octaves bent into a circle | lows; a kick is a run of keys out from the top and the foot |
| Lace | two steel strings that blur as they sound | highs |

A key is struck where the spectrum climbs to a peak or an onset is found,
goes down further the stronger that is, stays down while the sound lasts and
comes up as it dies away. Strong onsets carry on to a few keys beside it, one
after another. The player measures bands and onsets, not notes: a key stands
for a place in the spectrum, and isn't the note being played.

**Light** picks what the brass, the lamp and the strings are tinted with;
Candlelight is the piano's own.

![Dot](images/dot.jpg)

**Dot** is a monochrome LED matrix: round white lights, one red for
accents, the cover as a halftone and the lyrics resampled as fine dots.

It behaves as a display does. The rows are refreshed from the top down, each
brightest as the refresh reaches it. Levels are read thirty times a second
and held in between, and a light has a fixed number of steps of brightness.
The equalizer's lights go on glowing for a moment after they go out. Pulses
move from cell to cell, the ring turns by whole lights, and a new cover is
written in row by row.

![Chrome](images/chrome.jpg)

**Chrome** is liquid silver in a black studio. The metal is raymarched, and
all there is to see in it is the room: white softboxes, the dark between them,
and the metal's own reflection. It is never still: the bezel bulges slowly,
kicks send waves of surface tension through every part of it, and droplets
come off the ring, wander, and are pulled back in. The only color is the
cover's.

| Layer | What it is | Follows |
| --- | --- | --- |
| Metal pool | a sheet of dark metal behind the stage, its folds mirrored left and right | kicks roll swells across it, the bass lifts its middle, the spectrum echo crosses it as fine ripples |
| Equalizer | polished pins drawn up out of a stream of metal, each with a droplet holding its peak | mids; kicks run along the stream as waves |
| Bezel | a poured rim round the cover, which lies under glass | |
| Progress | a wire, thick and lit where the track has been, a bead of mercury at its end | time |
| Crown | ferrofluid: spikes pulled out of a ring, and six loose droplets that part from it and run back together | lows, kicks |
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
over the top and under the foot of the shadow. The sky turns slowly, and the
stars are drawn out into arcs as they pass behind the hole.

| Layer | What it is | Follows |
| --- | --- | --- |
| Stars | the sky and the haze of a distant galaxy, bent on the way past | |
| Equalizer | the accretion disk, with real thickness, running out to both sides; streaks of plasma orbit faster further in | mids thicken and brighten it at their own distance and hurry its turning |
| Crown | the far half of the disk, bent round the shadow | lows brighten the gas nearest the hole and tear it into lanes |
| Shock fronts | pressure fronts running outward: the gas ahead heats and rides up, the gas behind thins | kicks, spectrum echo |
| Flares | bright knots in the gas nearest the front | highs |
| Progress | a hair of light on the shadow's rim with a white-hot head | time |
| Lace | two threads of light round the hole | highs |
| Sparks | embers on their own orbits, thrown off the disk | highs |

The gas runs from white at the inner edge through amber and orange to dark
red. Its settings: **Lensing** (how hard light is bent; at 0% the disk is
flat), **Disk tilt**, **Beaming** (how much brighter the side turning toward
you is), **Stars** and **Scene detail**.

![Phosphor](images/phosphor.jpg)

**Phosphor** is a laboratory oscilloscope. Everything that moves is drawn by
a beam, on a coating that goes on glowing after the beam has passed. The
traces are the signal itself: the engine sends the stereo waveform that is
playing, and the traces are cut from it.

You can watch the beam at work. It runs along each trace with a bright head,
blanks, flies back and waits for its trigger, while what it drew fades. A
sweep draws the stretch of signal that triggered it, which lasts a few
hundredths of a second, slowed down until the eye can follow. A strong hit
triggers a new one at once, brighter and faster. The cover is drawn the same
way, line by line from the top, about every two seconds, and a new one is
written over the old.

| Layer | What it is | Follows |
| --- | --- | --- |
| Far tube | a graticule, and on it the stereo figure: left against right, one each for lows, mids and highs | the waveform; mono draws a line, wide stereo opens it |
| Equalizer | two sweep units, left channel and right, with a trace each for highs, mids and lows inside the mid spectrum's envelope | the waveform, mids |
| Cover | the main tube, the picture as a raster of 74 lines | big hits brighten the beam |
| Progress | a dial of 120 divisions and a pointer | time |
| Crown | the waveform bent round the tube, left channel on the left, on strokes that reach outward | the waveform, lows |
| Lace | the highs' own trace, bent round | the waveform, highs |
| Triggered sweeps | a bright beam crossing the screens | hits |

Its settings: **Tube** (classic green, amber, cool white or blue-white),
**Persistence**, **Scanlines**, **Stereo figures**, **Triggered sweeps**,
**Graticule** and **Cover in color**.

Two settings belong to some of the themes:

- **Ripple lens** (Chrome, TON 618): each kick's ripple bends the picture as
  it passes.
- **Cover backdrop** (Lacquer): the cover's colors, faint in the polish of the
  lid.

The dock, meters, faders and panels follow the theme too: black lacquer and
ivory, frosted glass and round LEDs, or dark glass with beads in silver, in
embers, or in the tube's own light.

## Motion settings

In System → Visuals → Surface and motion:

- **Pointer parallax** turns the camera's pointer follow on or off.
- **Parallax depth** scales how far it turns.
- **Relief** scales how far lit parts rise; at 0% every plane is flat.
- **Edge waves** and **Edge wave strength**: [see above](#edge-waves).
- **Camera punch** (under Mids) adds the beat's dolly, shake and roll, as much
  of each as the theme allows.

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
- Dot's lights are instanced quads: the vertex shader works out each
  one's brightness, size and height, the GPU shades only the lights, and
  the far panel draws only the cells the camera can see.
- The afterglow and light shafts share one half-resolution pass. If the
  GPU can't hold the frame rate, turn off Afterglow, Atmosphere, Spectrum
  echo or Light columns, which cost the most.

- Lacquer's keys are one box drawn a few hundred times, with a spring each on
  the CPU; their lengths, places and black keys are fixed when it starts.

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
