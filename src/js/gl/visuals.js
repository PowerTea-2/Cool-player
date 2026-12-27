// The visualizer behind the current theme. Each theme has its own copy of
// the shared stage, dressed in its look, on the same canvas; one is made the
// first time its theme is shown and kept, so switching is instant.

import { LOOKS } from "./looks.js";
import { createStageVisualizer } from "./stageRenderer.js";
import { audio } from "../audioState.js";
import { prefs } from "../prefs.js";

export function createVisuals(canvas, { onError }) {
  const made = {};
  const failed = new Set();
  let art = null;

  function get(theme) {
    if (made[theme]) return made[theme];
    if (failed.has(theme) || !LOOKS[theme]) return null;
    try {
      const r = createStageVisualizer(canvas, LOOKS[theme], theme);
      // Bring a late renderer up to date with the cover.
      if (art) r.setArt(art);
      return (made[theme] = r);
    } catch (err) {
      failed.add(theme);
      onError(theme, err);
      return null;
    }
  }

  const active = () => get(prefs.theme) ?? get("lacquer");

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
      audio.waveWanted = Boolean(LOOKS[prefs.theme]?.wave);
      active()?.frame(dt, stage);
    },
    lyricAt(x, y) {
      return active()?.lyricAt(x, y) ?? null;
    },
    /** Camera offset of a rest-screen point at depth z. */
    parallaxAt(x, y, z) {
      return active()?.parallaxAt?.(x, y, z) ?? [0, 0];
    },
  };
}
