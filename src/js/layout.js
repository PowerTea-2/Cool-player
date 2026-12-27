// Stage geometry shared by the WebGL renderer and the DOM (title block),
// in CSS pixels. Two layouts:
//
// - plain: the cover centered, title and artist under it;
// - lyrics: on wide windows the cover moves left and the lyrics take a
//   column on the right; on narrow ones the cover shrinks upward and the
//   lyrics take the space the title had.
//
// Phones have no room beside the cover, so there the equalizer stands on
// the dock. On their side there's none under the cover either, and the title
// takes the lyrics' column.
//
// The stage eases between them on a spring, so toggling lyrics glides.

import { insets, isPhone } from "./phone.js";

const TOP = 44; // title bar
const TITLE = 84; // track title and artist
const DOCK_CLEAR = 112; // dock height plus margin, from the window bottom
// The phone's own (phone.css), before the system's bars are added.
const PHONE_TOP = 52;
const PHONE_DOCK = { upright: 172, side: 84 };
// Up to this width the dock has two rows (app.css), so it needs more room.
const TWO_ROW_WIDTH = 680;
const SECOND_ROW = 40;
const RING = 2.08; // the ring reaches about this many half-sizes from the center

/** Room taken at the top, and at the bottom by the dock. */
function edges(w, h) {
  if (isPhone) return { top: PHONE_TOP + insets.top, dock: (h > w ? PHONE_DOCK.upright : PHONE_DOCK.side) + insets.bottom };
  return { top: TOP, dock: DOCK_CLEAR + (w <= TWO_ROW_WIDTH ? SECOND_ROW : 0) };
}

/** Upright phone: cover, title, equalizer, dock, from the top down. */
function upright(w, h, { top, dock }) {
  const free = h - top - dock;
  const eq = Math.min(110, free * 0.2);
  const half = Math.max(44, Math.min(w * 0.225, 170, (free - TITLE - eq) / (2 * RING)));
  const spare = Math.max(0, free - TITLE - eq - half * 2 * RING);
  const cy = top + spare * 0.4 + half * RING;
  return { cx: w / 2, cy, half, titleTop: cy + half * RING + spare * 0.2, titleCx: w / 2, titleW: w * 0.88, titleAlpha: 1, eqY: h - dock - 10, lyrics: null };
}

/** A phone on its side: cover on the left, words on the right. */
function sideways(w, h, { top, dock }, lyricsOn) {
  const free = h - top - dock;
  const half = Math.max(36, Math.min((free + 20) / (2 * RING), w * 0.13));
  const cx = insets.left + half * RING + 24;
  const cy = top + free / 2;
  const left = cx + half * RING + 28;
  const width = Math.max(160, w - insets.right - 24 - left);
  return {
    cx, cy, half,
    titleTop: cy - 44,
    titleCx: left + width / 2,
    titleW: width,
    titleAlpha: lyricsOn ? 0 : 1,
    eqY: h - dock - 4,
    lyrics: lyricsOn ? { x: left, y: top, w: width, h: free, align: "left" } : null,
  };
}

function plain(w, h) {
  if (isPhone) return h > w ? upright(w, h, edges(w, h)) : sideways(w, h, edges(w, h), false);
  const avail = Math.max(160, h - TOP - TITLE - edges(w, h).dock);
  const half = Math.max(64, Math.min(Math.min(w, h) * 0.17, 230, avail / 4.2));
  const cy = TOP + avail / 2 + 6;
  return { cx: w / 2, cy, half, titleTop: cy + half * RING, titleCx: w / 2, titleW: Math.min(880, w * 0.88), titleAlpha: 1, eqY: null, lyrics: null };
}

function withLyrics(w, h) {
  if (isPhone && w >= h) return sideways(w, h, edges(w, h), true);
  if (w >= 940 && w / h >= 1.15) {
    const avail = Math.max(160, h - TOP - TITLE - DOCK_CLEAR);
    const half = Math.max(56, Math.min((w * 0.46) / 4.3, 200, avail / 4.2));
    const cx = Math.max(half * (RING + 0.12) + 20, w * 0.26);
    const cy = TOP + avail / 2 + 6;
    const left = cx + half * (RING + 0.1) + Math.max(28, w * 0.035);
    const right = w - Math.max(36, w * 0.05);
    return {
      cx,
      cy,
      half,
      titleTop: cy + half * RING,
      titleCx: cx,
      titleW: Math.min(half * 4.4, w * 0.46),
      titleAlpha: 1,
      // The column ends level with the title.
      lyrics: { x: left, y: TOP + 18, w: Math.max(240, right - left), h: Math.min(h - DOCK_CLEAR, cy + half * RING) - (TOP + 18) - 8, align: "left" },
    };
  }
  // Narrow: cover up top, lyrics below it in place of the title.
  const { top: under, dock } = edges(w, h);
  const half = Math.max(44, Math.min(Math.min(w, h) * (isPhone ? 0.14 : 0.12), (h - under - DOCK_CLEAR - 200) / (2 * RING + 0.3)));
  const cy = under + half * (RING + 0.05) + 4;
  const top = cy + half * (RING + 0.05);
  const bottom = h - dock - (isPhone ? 64 : 0); // clear of the equalizer
  return {
    cx: w / 2,
    cy,
    half,
    titleTop: top,
    titleCx: w / 2,
    titleW: Math.min(880, w * 0.88),
    titleAlpha: 0,
    eqY: isPhone ? h - dock - 10 : null,
    lyrics: { x: w * 0.07, y: top, w: w * 0.86, h: Math.max(120, bottom - top), align: "center" },
  };
}

const lerp = (a, b, t) => a + (b - a) * t;

/** Current stage, updated once per frame by updateStage. */
export const stage = { ...plain(1280, 800), top: TOP, dockClear: DOCK_CLEAR, mix: 0, w: 1280, h: 800 };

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
  stage.titleTop = lerp(a.titleTop, b.titleTop, t);
  stage.titleCx = lerp(a.titleCx, b.titleCx, t);
  stage.titleW = lerp(a.titleW, b.titleW, t);
  stage.titleAlpha = lerp(a.titleAlpha, b.titleAlpha, t);
  stage.eqY = a.eqY;
  const e = edges(w, h);
  stage.top = e.top;
  stage.dockClear = e.dock;
  stage.lyrics = b.lyrics;
  stage.mix = t;
  stage.w = w;
  stage.h = h;
  return stage;
}
