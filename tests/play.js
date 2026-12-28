// Plays a made-up engine to the parts of the visualizer that decide how
// things move, frame by frame, as the stage does.

import { createCamera, coverSize } from "../src/js/gl/camera.js";
import { createEdgeWave } from "../src/js/gl/edges.js";
import { MOTION } from "../src/js/gl/motion.js";
import { createSignals } from "../src/js/signals.js";

export const G = { I: 1, low: 1, mid: 1, high: 1 };
const POINTER = { x: 0, y: 0, still: true };

/** What the engine sends (FrameSnapshot in audio.rs) while a track plays that has nothing in it. */
export const snapshot = (over = {}) => ({
  playing: true,
  position_secs: 0,
  duration_secs: 200,
  bands: [0, 0, 0],
  hits: [0, 0, 0],
  onsets: new Array(8).fill(0),
  impact: 0,
  change: 0,
  tempo_bpm: 0,
  beat_confidence: 0,
  beat_phase: 0,
  beat_locked: false,
  beat: 0,
  spectrum: new Array(64).fill(0),
  peak: [0, 0],
  rms: [0, 0],
  correlation: 1,
  momentary_lufs: null,
  short_term_lufs: null,
  ...over,
});

/** An event as the engine publishes it: there at once, gone 70 ms later. */
export const held = (t, at, strength = 1) => (t >= at && t < at + 0.07 ? strength * (1 - (t - at) / 0.07) : 0);

/** The same for one that comes every `every` seconds from 0 on. */
export const repeated = (t, every, strength = 1) => held(t, Math.floor(t / every) * every, strength);

/** A beat that is being followed. */
export const beatAt = (t, bpm, confidence = 0.9, strength = 0.8) => ({
  tempo_bpm: bpm,
  beat_confidence: confidence,
  beat_phase: ((t * bpm) / 60) % 1,
  beat_locked: true,
  beat: repeated(t, 60 / bpm, strength),
});

/** A pad that swells and sinks: sound, movement in it, and not one onset. */
export const pad = (t) => {
  const v = 0.35 + 0.2 * Math.sin(t * 0.6);
  return { bands: [v * 0.8, v, v * 0.5], change: 0.25 + 0.15 * Math.sin(t * 0.9) };
};

/**
 * @param music (t) => what differs from an empty snapshot at t
 * @param each called after every frame with everything that moved
 */
export function play({ theme = "dot", secs = 4, fps = 60, music = () => ({}), random = () => 0.9, strength = 1, w = 1280, h = 800, each }) {
  const signals = createSignals();
  const motion = MOTION[theme];
  const camera = createCamera(motion, random);
  const edge = createEdgeWave(motion.edges);
  const { audio } = signals;
  const dt = 1 / fps;
  for (let i = 0; i < Math.round(secs * fps); i++) {
    const t = i * dt;
    signals.advance(dt);
    const now = music(t);
    if (now) signals.ingest(snapshot({ position_secs: t, ...now }), dt);
    else signals.spend();
    camera.step(dt, audio, { g: G, punch: 1, pointer: POINTER, depth: 1, reach: 1 });
    edge.step(dt, audio, G, w, h, strength);
    each?.({ t, i, audio, camera, edge, cover: coverSize(audio, motion, G, 1) });
  }
  return { audio, camera, edge, signals, motion };
}

/** Largest distance from the middle a list of numbers reaches. */
export const reach = (xs) => xs.reduce((m, x) => Math.max(m, Math.abs(x)), 0);

/** How many times a list changes direction by more than `least`. */
export function turns(xs, least) {
  let n = 0;
  let way = 0;
  let from = xs[0];
  for (const x of xs) {
    if (way >= 0 && x < from - least) {
      if (way > 0) n++;
      way = -1;
      from = x;
    } else if (way <= 0 && x > from + least) {
      if (way < 0) n++;
      way = 1;
      from = x;
    } else if ((way > 0 && x > from) || (way < 0 && x < from)) from = x;
  }
  return n;
}

/** Height of the wave: its largest, and its mean square root. */
export function height(edge) {
  let most = 0;
  let sum = 0;
  for (let o = 0; o < edge.wave.length; o += 4) {
    most = Math.max(most, Math.abs(edge.wave[o]));
    sum += edge.wave[o] ** 2;
  }
  return { most, rms: Math.sqrt(sum / (edge.wave.length / 4)) };
}
