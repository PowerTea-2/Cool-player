// The visualizer behind the current theme. Every theme's renderer draws
// to the same canvas; one is created the first time its theme is shown
// and kept, so switching back and forth is instant.

import { createVisualizer } from "./renderer.js";
import { createDotVisualizer } from "./dotRenderer.js";
import { createChromeVisualizer } from "./chromeRenderer.js";
import { prefs } from "../prefs.js";
import { mobile } from "../platform.js";

const FACTORIES = { lacquer: createVisualizer, dot: createDotVisualizer, chrome: createChromeVisualizer };

export function createVisuals(canvas, { onError }) {
  const made = {};
  const failed = new Set();
  let art = null;

  function get(theme) {
    if (made[theme]) return made[theme];
    if (failed.has(theme) || !FACTORIES[theme]) return null;
    try {
      const r = FACTORIES[theme](canvas);
      // Bring a late renderer up to date with the cover.
      if (art) r.setArt(art);
      return (made[theme] = r);
    } catch (err) {
      failed.add(theme);
      onError(theme, err);
      return null;
    }
  }

  // The phone has the one theme and nothing to fall back to.
  const active = () => get(prefs.theme) ?? (mobile ? null : get("lacquer"));

  return {
    get stats() {
      return active()?.stats ?? { ok: false, fps: 0, frameMs: 0, scale: 1, gpu: "unavailable" };
    },
    get theme() {
      return made[prefs.theme] ? prefs.theme : "lacquer";
    },
    setArt(uri) {
      art = uri;
      for (const r of Object.values(made)) r.setArt(uri);
    },
    frame(dt, stage) {
      active()?.frame(dt, stage);
    },
    lyricAt(x, y) {
      return active()?.lyricAt(x, y) ?? null;
    },
    /** Camera offset of a rest-screen point at depth z; zero for flat themes. */
    parallaxAt(x, y, z) {
      return active()?.parallaxAt?.(x, y, z) ?? [0, 0];
    },
  };
}
