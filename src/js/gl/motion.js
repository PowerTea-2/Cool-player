// How each theme moves: the temper of its camera, how it weighs the three
// bands, and how it takes a hit. The stage plays the same music to all of
// them; this is where they answer differently. The user's own settings
// (response, camera punch, parallax depth) scale what is set here.
//
//   follow   the camera's spring after the pointer: stiffness, damping
//   turn     how far the pointer turns it, 1 being Dot's
//   drift    how fast it wanders when the pointer rests
//   kick     how far a kick pushes the camera in
//   hit      the same for a big hit
//   shake    how hard a big hit shakes it
//   roll     how far a mid hit rolls it
//   bounce   how far the cover swells with the lows
//   spin     how much the rings turn
//   bands    how much of the lows, mids and highs the theme shows
//   fall     how fast its lights and levels let go, 1 being Dot's
//   burst    how many particles a hit throws
//   waves    speed of the ripples kicks send out from the cover
//   beat     levels are taken this many times a second and held between, as
//            a display that is refreshed does; 0 follows them smoothly
//   edges    see edges.js
//   tapShock a click sends a ripple out from the cover too

const dot = {
  follow: [34, 5],
  turn: 1,
  drift: 1,
  kick: 1,
  hit: 1,
  shake: 1,
  roll: 1,
  bounce: 1,
  spin: 1,
  bands: [1, 1, 1],
  fall: 1,
  burst: 1,
  waves: 1,
  beat: 30,
  edges: { gains: [1, 0.9, 0.8], pace: 1 },
};

export const MOTION = {
  // Precise: held levels, whole steps.
  dot,

  // A room you sit still in. Voices and melody lead, the lows only lean on
  // it, and nothing lets go in a hurry.
  lacquer: {
    ...dot,
    follow: [7, 5.4],
    turn: 0.42,
    drift: 0.4,
    kick: 0.07,
    hit: 0.09,
    shake: 0,
    roll: 0.03,
    bounce: 0.18,
    spin: 0,
    bands: [0.65, 1.15, 0.85],
    fall: 0.45,
    burst: 0.12,
    waves: 0.55,
    beat: 0,
    edges: { gains: [0.55, 1, 0.7], pace: 0.55, swell: 0.7 },
  },

  // A liquid: the metal moves, not the room.
  chrome: {
    ...dot,
    follow: [15, 6],
    turn: 0.85,
    drift: 0.75,
    kick: 0.25,
    hit: 0.25,
    shake: 0,
    roll: 0.15,
    bounce: 0.45,
    spin: 0.7,
    fall: 0.75,
    burst: 0.6,
    waves: 0.8,
    beat: 0,
    edges: { gains: [1.1, 0.8, 0.6], pace: 0.75 },
  },

  // Too heavy to hurry. The camera swings slowly and far, so the sky is seen
  // to bend, and a big hit is felt as a long push rather than a jolt.
  ton618: {
    ...dot,
    follow: [6, 3.6],
    turn: 1.05,
    drift: 0.5,
    kick: 0.3,
    hit: 0.8,
    shake: 0.12,
    roll: 0.2,
    bounce: 0.25,
    spin: 0.45,
    bands: [1.1, 1, 1],
    fall: 0.6,
    burst: 0.7,
    waves: 0.62,
    tapShock: true,
    beat: 0,
    edges: { gains: [1.1, 0.6, 0.45], pace: 0.6 },
  },

  // An instrument on a bench. The beam moves; the bench doesn't.
  phosphor: {
    ...dot,
    follow: [44, 12],
    turn: 0.55,
    drift: 0.5,
    kick: 0.12,
    hit: 0.15,
    shake: 0,
    roll: 0,
    bounce: 0.1,
    spin: 0.4,
    burst: 0.35,
    beat: 0,
    edges: { gains: [1, 0.85, 0.8], pace: 1.25 },
  },
};
