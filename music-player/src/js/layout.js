// Stage geometry shared by the WebGL renderer and the DOM (title block),
// in CSS pixels. Two layouts:
//
// - plain: the cover centered, title and artist under it;
// - lyrics: on wide windows the cover moves left and the lyrics take a
//   column on the right; on narrow ones the cover shrinks upward and the
//   lyrics take the space the title had.
//
// The stage eases between them on a spring, so toggling lyrics glides.

const TOP = 44; // title bar
const BOTTOM = 196; // track title + dock
const DOCK_CLEAR = 112; // dock height plus margin, from the window bottom
const RING = 2.08; // the ring reaches about this many half-sizes from the center
/** The floor line, in half-sizes below the stage center. */
const FLOOR = 2.12;

function plain(w, h) {
  const avail = Math.max(160, h - TOP - BOTTOM);
  const half = Math.max(64, Math.min(Math.min(w, h) * 0.17, 230, avail / 4.2));
  const cy = TOP + avail / 2 + 6;
  return { cx: w / 2, cy, half, floorY: cy + half * FLOOR, titleTop: cy + half * RING, titleCx: w / 2, titleW: Math.min(880, w * 0.88), titleAlpha: 1, lyrics: null };
}

function withLyrics(w, h) {
  if (w >= 940 && w / h >= 1.15) {
    const avail = Math.max(160, h - TOP - BOTTOM);
    const half = Math.max(56, Math.min((w * 0.46) / 4.3, 200, avail / 4.2));
    const cx = Math.max(half * (RING + 0.12) + 20, w * 0.26);
    const cy = TOP + avail / 2 + 6;
    const left = cx + half * (RING + 0.1) + Math.max(28, w * 0.035);
    const right = w - Math.max(36, w * 0.05);
    return {
      cx,
      cy,
      half,
      floorY: cy + half * FLOOR,
      titleTop: cy + half * RING,
      titleCx: cx,
      titleW: Math.min(half * 4.4, w * 0.46),
      titleAlpha: 1,
      // The column stands on the floor line, so the words reflect in it.
      lyrics: { x: left, y: TOP + 18, w: Math.max(240, right - left), h: Math.min(h - DOCK_CLEAR, cy + half * FLOOR) - (TOP + 18) - 8, align: "left" },
    };
  }
  // Narrow: cover up top, lyrics below it in place of the title.
  const half = Math.max(44, Math.min(Math.min(w, h) * 0.12, (h - TOP - DOCK_CLEAR - 200) / (2 * RING + 0.3)));
  const cy = TOP + half * (RING + 0.05) + 4;
  const top = cy + half * (RING + 0.05);
  const bottom = h - DOCK_CLEAR;
  return {
    cx: w / 2,
    cy,
    half,
    // The floor drops below the lyrics so they don't stand in its reflection.
    floorY: Math.max(top + 120, bottom),
    titleTop: top,
    titleCx: w / 2,
    titleW: Math.min(880, w * 0.88),
    titleAlpha: 0,
    lyrics: { x: w * 0.07, y: top, w: w * 0.86, h: Math.max(120, bottom - top), align: "center" },
  };
}

const lerp = (a, b, t) => a + (b - a) * t;

/** Current stage, updated once per frame by updateStage. */
export const stage = { ...plain(1280, 800), mix: 0, w: 1280, h: 800 };

const mix = { x: 0, v: 0 };
let primed = false;

/**
 * Advance the layout spring toward `lyricsOn` and recompute the stage for
 * a w x h window. The lyrics rect stays at its target while the cover
 * moves, so the lyrics layer can fade in place.
 */
export function updateStage(dt, w, h, lyricsOn) {
  const target = lyricsOn ? 1 : 0;
  if (!primed) {
    mix.x = target;
    primed = true;
  }
  // Critically damped: glides without bouncing the cover.
  const steps = Math.max(1, Math.ceil(dt / 0.004));
  const sh = dt / steps;
  for (let i = 0; i < steps; i++) {
    mix.v += ((target - mix.x) * 90 - mix.v * 19) * sh;
    mix.x += mix.v * sh;
  }
  if (Math.abs(target - mix.x) < 1e-4 && Math.abs(mix.v) < 1e-4) {
    mix.x = target;
    mix.v = 0;
  }
  const t = Math.max(0, Math.min(1, mix.x));
  const a = plain(w, h);
  const b = withLyrics(w, h);
  stage.cx = lerp(a.cx, b.cx, t);
  stage.cy = lerp(a.cy, b.cy, t);
  stage.half = lerp(a.half, b.half, t);
  stage.floorY = lerp(a.floorY, b.floorY, t);
  stage.titleTop = lerp(a.titleTop, b.titleTop, t);
  stage.titleCx = lerp(a.titleCx, b.titleCx, t);
  stage.titleW = lerp(a.titleW, b.titleW, t);
  stage.titleAlpha = lerp(a.titleAlpha, b.titleAlpha, t);
  stage.lyrics = b.lyrics;
  stage.mix = t;
  stage.w = w;
  stage.h = h;
  return stage;
}
