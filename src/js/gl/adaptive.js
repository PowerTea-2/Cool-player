// Render resolution that adapts to hold the frame rate, shared by every
// theme's renderer.
//
// "Auto" trades resolution for frame rate: it steps down when frames miss
// the display's pace and creeps back up when there's headroom. A step up
// that immediately fails sets a ceiling for a while, so it doesn't
// oscillate around the GPU's limit.
//
// Phones start lower, since their screens have far more pixels than their
// GPUs can light sixty times a second, and remember where they settled. One
// that is still behind at the lowest resolution gives up its costliest
// layers instead, one level at a time (see `level`).

import { audio } from "../audioState.js";
import { frameEvery, resting } from "../pace.js";
import { isPhone } from "../phone.js";
import { prefs } from "../prefs.js";

const FLOOR = isPhone ? 0.45 : 0.5;
export const MAX_LEVEL = 3;

export function targetFps() {
  return audio.displayHz ? audio.displayHz / frameEvery(audio.displayHz) : 0;
}

/** @param key what this renderer's settled state is remembered under */
export function createAdaptiveScale(key) {
  const store = `ethereal.pace.${key}`;
  let scale = isPhone ? 0.75 : 1;
  let level = 0;
  if (isPhone) {
    try {
      const was = JSON.parse(localStorage.getItem(store));
      scale = Math.max(FLOOR, Math.min(1, Number(was.scale) || scale));
      // One level is given another chance each time the app starts.
      level = Math.max(0, Math.min(MAX_LEVEL, was.level | 0) - 1);
    } catch {
      // first run
    }
  }
  let lowWindows = 0;
  let highWindows = 0;
  let ceiling = 1;
  let ceilingUntil = 0;
  let lastStepUp = -1e9;

  const remember = () => isPhone && localStorage.setItem(store, JSON.stringify({ scale, level }));

  /** Feed a measured frame rate (about twice a second). */
  function update(fps, now) {
    if (prefs.renderScale !== "auto") {
      scale = 1;
      level = 0;
      return;
    }
    const target = targetFps();
    if (!target || document.hidden || resting()) {
      lowWindows = highWindows = 0;
      return;
    }
    if (now > ceilingUntil) ceiling = 1;
    if (fps < target * 0.9) {
      highWindows = 0;
      if (++lowWindows >= 2) {
        lowWindows = 0;
        if (now - lastStepUp < 4000) {
          ceiling = scale - 0.05;
          ceilingUntil = now + 60000;
        }
        if (scale > FLOOR) {
          // Far behind: straight down rather than a second per step.
          const by = fps < target * 0.6 ? 0.2 : 0.1;
          scale = Math.max(FLOOR, Math.round((scale - by) * 100) / 100);
        } else if (isPhone && level < MAX_LEVEL) level++;
        remember();
      }
    } else if (fps > target * 0.97) {
      lowWindows = 0;
      if (++highWindows >= 8 && scale < ceiling) {
        highWindows = 0;
        scale = Math.min(ceiling, Math.round((scale + 0.05) * 100) / 100);
        lastStepUp = now;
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
    /** Levels of layers left out to keep up: 0 none, up to MAX_LEVEL. */
    get level() {
      return level;
    },
  };
}
