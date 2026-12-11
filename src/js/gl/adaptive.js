// Render resolution that adapts to hold the frame rate, shared by every
// theme's renderer.
//
// "Auto" trades resolution for frame rate: it steps down when frames miss
// the display's pace and creeps back up when there's headroom. A step up
// that immediately fails sets a ceiling for a while, so it doesn't
// oscillate around the GPU's limit.

import { audio } from "../audioState.js";
import { prefs } from "../prefs.js";

export function targetFps() {
  return audio.displayHz ? audio.displayHz / Math.max(1, prefs.frameDivisor | 0) : 0;
}

export function createAdaptiveScale() {
  let scale = 1;
  let lowWindows = 0;
  let highWindows = 0;
  let ceiling = 1;
  let ceilingUntil = 0;
  let lastStepUp = -1e9;

  /** Feed a measured frame rate (about twice a second). */
  function update(fps, now) {
    if (prefs.renderScale !== "auto") {
      scale = 1;
      return;
    }
    const target = targetFps();
    if (!target || document.hidden) return;
    if (now > ceilingUntil) ceiling = 1;
    if (fps < target * 0.9) {
      highWindows = 0;
      if (++lowWindows >= 2) {
        lowWindows = 0;
        if (now - lastStepUp < 4000) {
          ceiling = scale - 0.05;
          ceilingUntil = now + 60000;
        }
        scale = Math.max(0.5, Math.round((scale - 0.1) * 100) / 100);
      }
    } else if (fps > target * 0.97) {
      lowWindows = 0;
      if (++highWindows >= 8 && scale < ceiling) {
        highWindows = 0;
        scale = Math.min(ceiling, Math.round((scale + 0.05) * 100) / 100);
        lastStepUp = now;
      }
    } else {
      lowWindows = highWindows = 0;
    }
  }

  /** The scale to render at now: automatic, or the fixed setting. */
  function current() {
    return prefs.renderScale === "auto" ? scale : Math.max(0.5, Math.min(1, Number(prefs.renderScale) || 1));
  }

  return { update, current };
}
