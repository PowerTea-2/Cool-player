// Render resolution that adapts to hold the frame rate, shared by every
// theme's renderer.
//
// "Auto" trades resolution for frame rate: it steps down when frames miss
// the display's pace, all the way at once when they miss it by far, and
// creeps back up when there's headroom. A step up that immediately fails
// sets a ceiling for a while, so it doesn't oscillate around the GPU's
// limit.
//
// Phones start lower, since their screens have far more pixels than their
// GPUs can light sixty times a second, and remember where they settled. One
// that is still behind at the lowest resolution gives up its costliest
// layers, one level at a time (see `level`), and then every other frame.

import { audio } from "../audioState.js";
import { frameEvery, halve, resting } from "../pace.js";
import { isPhone } from "../phone.js";
import { prefs } from "../prefs.js";

const FLOOR = isPhone ? 0.4 : 0.5;
const FIRST = isPhone ? 0.6 : 1;
export const MAX_LEVEL = 3;
const HALF_RATE = MAX_LEVEL + 1;
// How long a level that proved too much is left alone, ms.
const LEVEL_WAIT = 5 * 60000;

/** Frames a second to aim for. A display too swamped to be measured is taken for a 60 Hz one. */
export function targetFps() {
  const hz = audio.displayHz || 60;
  return hz / frameEvery(hz);
}

/** @param key what this renderer's settled state is remembered under */
export function createAdaptiveScale(key) {
  const store = `ethereal.pace.${key}`;
  const top = isPhone ? HALF_RATE : 0;
  let scale = FIRST;
  let level = 0;
  // Until something proves too much, a phone climbs quickly.
  let untried = isPhone;
  if (isPhone) {
    try {
      const was = JSON.parse(localStorage.getItem(store));
      scale = Math.max(FLOOR, Math.min(1, Number(was.scale) || scale));
      // One level is given another chance each time the app starts.
      level = Math.max(0, Math.min(top, was.level | 0) - 1);
      untried = false;
    } catch {
      // first run
    }
  }
  let lowWindows = 0;
  let highWindows = 0;
  let ceiling = 1;
  let ceilingUntil = 0;
  let lastStepUp = -1e9;
  let levelBackAt = -1e9;
  let levelWaitUntil = 0;

  const remember = () => isPhone && localStorage.setItem(store, JSON.stringify({ scale, level }));

  /**
   * Feed a measured frame rate, about twice a second. `usual` is the rate of
   * the middling frame, which one hitch among good frames leaves alone.
   */
  function update(fps, usual, now) {
    if (prefs.renderScale !== "auto") {
      // A fixed resolution is the user's to choose; a phone may still have
      // to leave layers out to be usable.
      scale = FIRST;
      if (!isPhone) return;
    }
    const target = targetFps();
    if (document.hidden || resting()) {
      lowWindows = highWindows = 0;
      return;
    }
    if (now > ceilingUntil) ceiling = 1;
    if (fps < target * 0.9) {
      highWindows = 0;
      const far = usual < target * 0.6;
      if (++lowWindows < 2 && !far) return;
      lowWindows = 0;
      untried = false;
      if (now - lastStepUp < 4000) {
        ceiling = Math.max(FLOOR, Math.round((scale - 0.05) * 100) / 100);
        ceilingUntil = now + 60000;
      }
      if (scale > FLOOR && prefs.renderScale === "auto") {
        // Pixels cost in proportion, so the shortfall says how far to go.
        const next = far ? scale * Math.max(0.5, Math.sqrt(usual / target)) : scale - 0.1;
        scale = Math.max(FLOOR, Math.round(next * 100) / 100);
      } else if (level < top) {
        level = Math.min(top, level + (far ? 2 : 1));
        if (now - levelBackAt < 10000) levelWaitUntil = now + LEVEL_WAIT;
        halve(level === HALF_RATE);
      }
      remember();
    } else if (fps > target * 0.97) {
      lowWindows = 0;
      highWindows++;
      if (scale < ceiling && highWindows >= (untried ? 3 : 8) && prefs.renderScale === "auto") {
        highWindows = 0;
        scale = Math.min(ceiling, Math.round((scale + 0.05) * 100) / 100);
        lastStepUp = now;
        remember();
      } else if (level > 0 && highWindows >= 30 && now > levelWaitUntil) {
        // Steady for a quarter of a minute: see if a layer fits again.
        highWindows = 0;
        level--;
        halve(false);
        levelBackAt = now;
        remember();
      }
    } else {
      lowWindows = highWindows = 0;
    }
  }

  /** The scale to render at now: automatic, or the fixed setting. */
  function current() {
    return prefs.renderScale === "auto" ? scale : Math.max(0.5, Math.min(1, Number(prefs.renderScale) || 1));
  }

  return {
    update,
    current,
    /** This renderer is the one being shown: the pace is its to set. */
    resume() {
      lowWindows = highWindows = 0;
      halve(level === HALF_RATE);
    },
    /** The GPU gave out: come back with the least. */
    worst() {
      scale = FLOOR;
      level = top;
      remember();
    },
    /** Levels of layers left out to keep up: 0 none, up to MAX_LEVEL. */
    get level() {
      return Math.min(MAX_LEVEL, level);
    },
  };
}
