// How often a frame is drawn.
//
// Desktops draw on every Nth refresh of the display, N being a setting.
// Phones by default aim for sixty a second: twice that on a 120 Hz screen
// costs twice the power for motion this soft, and heat is what makes a
// phone slow down. With nothing playing they draw half as often again, and
// so does one that can't keep sixty at the least it can draw.

import { audio } from "./audioState.js";
import { isPhone } from "./phone.js";
import { prefs } from "./prefs.js";

// Shortest time between frames, ms: 60 and 90 Hz screens draw on every
// refresh, 120 and 144 Hz ones on every second.
const PHONE_GAP = 10.5;
const HALF_GAP = 29;
const REST_AFTER = 5000;
let activeAt = 0;

/** Something is moving: playback, or a finger on the screen. */
export function stir() {
  activeAt = performance.now();
}
if (isPhone) for (const e of ["pointerdown", "pointermove"]) window.addEventListener(e, stir, { passive: true });

export const resting = () => isPhone && !audio.playing && performance.now() - activeAt > REST_AFTER;

let halved = false;
/** Settles a phone on thirty frames a second, evenly, or lets it off. */
export const halve = (on) => (halved = on);

/** Refreshes per frame on a display of this rate. */
export function frameEvery(hz) {
  const set = prefs.frameDivisor | 0;
  if (set >= 1) return set;
  return Math.max(1, Math.ceil((halved ? HALF_GAP : PHONE_GAP) / (1000 / hz) - 0.05));
}

// Times drawing has stopped for something other than being slow. A frame
// rate measured across one of these means nothing.
let breaks = 0;
export const breakOff = () => breaks++;
export const breakCount = () => breaks;
document.addEventListener("visibilitychange", breakOff);

/** Set by the visualizer: whether the GPU has fallen behind (see gl/fences.js). */
export const gpu = { busy: () => false };

let count = 0;
let last = 0;
/** Whether to draw on this refresh. */
export function due(now) {
  if (audio.playing) activeAt = now;
  if (gpu.busy(now)) return false;
  const gap = resting() ? HALF_GAP : (prefs.frameDivisor | 0) >= 1 ? 0 : halved ? HALF_GAP : PHONE_GAP;
  if (!gap) return count++ % prefs.frameDivisor === 0;
  if (now - last < gap) return false;
  last = now;
  return true;
}
