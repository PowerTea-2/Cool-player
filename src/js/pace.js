// How often a frame is drawn.
//
// Desktops draw on every Nth refresh of the display, N being a setting.
// Phones by default aim for sixty a second: twice that on a 120 Hz screen
// costs twice the power for motion this soft, and heat is what makes a
// phone slow down. With nothing playing they draw half as often again.

import { audio } from "./audioState.js";
import { isPhone } from "./phone.js";
import { prefs } from "./prefs.js";

// Shortest time between frames, ms: 60 and 90 Hz screens draw on every
// refresh, 120 and 144 Hz ones on every second.
const PHONE_GAP = 10.5;
const RESTING_GAP = 29;
const REST_AFTER = 5000;
let activeAt = 0;

/** Something is moving: playback, or a finger on the screen. */
export function stir() {
  activeAt = performance.now();
}
if (isPhone) for (const e of ["pointerdown", "pointermove"]) window.addEventListener(e, stir, { passive: true });

export const resting = () => isPhone && !audio.playing && performance.now() - activeAt > REST_AFTER;

/** Refreshes per frame on a display of this rate. */
export function frameEvery(hz) {
  const set = prefs.frameDivisor | 0;
  if (set >= 1) return set;
  return Math.max(1, Math.ceil(PHONE_GAP / (1000 / hz) - 0.05));
}

let count = 0;
let last = 0;
/** Whether to draw on this refresh. */
export function due(now) {
  if (audio.playing) activeAt = now;
  const gap = resting() ? RESTING_GAP : (prefs.frameDivisor | 0) >= 1 ? 0 : PHONE_GAP;
  if (!gap) return count++ % prefs.frameDivisor === 0;
  if (now - last < gap) return false;
  last = now;
  return true;
}
