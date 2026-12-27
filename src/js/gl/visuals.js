// The visualizer behind the current theme. Each theme has its own copy of
// the shared stage, dressed in its look, on the same canvas; one is made the
// first time its theme is shown and kept, so coming back to it is quick.
// While a new one's shaders are being built the old theme stays up, and one
// that isn't shown gives back the memory its pictures took.

import { LOOKS } from "./looks.js";
import { createStageVisualizer } from "./stageRenderer.js";
import { audio } from "../audioState.js";
import { gpu } from "../pace.js";
import { isPhone } from "../phone.js";
import { prefs } from "../prefs.js";
import { createFences } from "./fences.js";

const ART_SIZE = 512;
const NO_STATS = { ok: false, fps: 0, frameMs: 0, scale: 1, gpu: "unavailable" };

/** The middle of a picture, square, ready to go to the GPU. */
async function square(uri) {
  const img = new Image();
  img.src = uri;
  await img.decode();
  const c = document.createElement("canvas");
  c.width = c.height = ART_SIZE;
  const s = Math.min(img.naturalWidth, img.naturalHeight);
  c.getContext("2d").drawImage(img, (img.naturalWidth - s) / 2, (img.naturalHeight - s) / 2, s, s, 0, 0, ART_SIZE, ART_SIZE);
  return c;
}

/** `onChange` is called as one theme takes over from another. */
export function createVisuals(canvas, { onError, onChange }) {
  let made = {};
  const failed = new Set();
  let shown = null; // the renderer on screen
  let shownTheme = "";
  let art = null; // the cover as a square canvas, or null
  let artToken = 0;
  let fences = null;

  function fail(theme, err) {
    failed.add(theme);
    delete made[theme];
    onError(theme, err);
  }

  function get(theme) {
    if (made[theme]) return made[theme];
    if (failed.has(theme) || !LOOKS[theme]) return null;
    try {
      return (made[theme] = createStageVisualizer(canvas, LOOKS[theme], theme));
    } catch (err) {
      fail(theme, err);
      return null;
    }
  }

  /** The renderer to draw with: the wanted one as soon as it's ready. */
  function active() {
    const theme = get(prefs.theme) ? prefs.theme : "dot";
    const want = get(theme);
    if (!want || want === shown) return want;
    try {
      if (!want.ready()) return shown;
    } catch (err) {
      fail(theme, err);
      return shown;
    }
    if (shown) {
      shown.release();
      onChange?.();
    }
    shown = want;
    shownTheme = theme;
    want.resume();
    if (want.art !== art) want.setArt(art, true);
    if (isPhone && !fences) {
      fences = createFences(canvas.getContext("webgl2"));
      gpu.busy = (now) => fences?.busy(now) ?? false;
    }
    return want;
  }

  // A phone short of memory, or a GPU that took too long over a frame, can
  // take the whole context away. Everything is made again, from the least.
  canvas.addEventListener("webglcontextlost", (e) => {
    e.preventDefault();
    if (shown) shown.lost();
    fences = null;
  });
  canvas.addEventListener("webglcontextrestored", () => {
    for (const r of Object.values(made)) r.dispose();
    made = {};
    shown = null;
  });

  return {
    get stats() {
      return shown?.stats ?? NO_STATS;
    },
    get theme() {
      return shownTheme || "lacquer";
    },
    async setArt(uri) {
      const token = ++artToken;
      let next = null;
      if (uri) {
        try {
          next = await square(uri);
        } catch {
          // not a picture this webview can read
        }
        if (token !== artToken) return; // superseded by a newer track
      }
      art = next;
      shown?.setArt(art);
    },
    frame(dt, stage) {
      const r = active();
      audio.waveWanted = Boolean(LOOKS[shownTheme]?.wave);
      if (!r) return;
      r.frame(dt, stage);
      fences?.mark(performance.now());
    },
    lyricAt(x, y) {
      return shown?.lyricAt(x, y) ?? null;
    },
    /** The stage's own px at depth z under a window point, or null. */
    pick: (x, y, z) => shown?.pick(x, y, z) ?? null,
    /** Camera offset of a rest-screen point at depth z. */
    parallaxAt(x, y, z) {
      return shown?.parallaxAt(x, y, z) ?? [0, 0];
    },
  };
}
