// Stage geometry shared by the WebGL renderer and the DOM (title block),
// in CSS pixels. Two layouts:
//
// - plain: the cover centered, title and artist under it;
// - lyrics: on wide windows the cover moves left and the lyrics take a
//   column on the right; on narrow ones the cover shrinks upward and the
//   lyrics take the space the title had.
//
// The stage eases between them on a spring, so toggling lyrics glides.
//
// A phone has its own pair (see phonePlain, phoneWithLyrics): the cover as
// large as the screen allows, and the equalizer on its own line instead of
// beside the cover, where there's no room.

import { covered, mobile } from "./platform.js";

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

// ---------------------------------------------------------------- phone

/** The rings reach this many half-sizes from the center (dot theme). */
const PHONE_RING = 1.72;
const TITLE_H = 78; // title and artist

const upright = (w, h) => h >= w;

function phonePlain(w, h) {
  const top = covered.top;
  const room = h - top - covered.bottom;
  if (upright(w, h)) {
    // Cover, title and equalizer, one under the other; what's left over is
    // shared out between them.
    const half = Math.max(56, Math.min(w * 0.262, (room - TITLE_H) / (2 * PHONE_RING + 1.3), 210));
    const eqHeight = Math.min(half * 0.85, 120);
    const gap = Math.max(0, room - half * 2 * PHONE_RING - TITLE_H - eqHeight * 1.5) / 4;
    const cy = top + gap + half * PHONE_RING;
    const titleTop = cy + half * PHONE_RING + gap;
    return {
      cx: w / 2,
      cy,
      half,
      floorY: cy + half * FLOOR,
      titleTop,
      titleCx: w / 2,
      titleW: w * 0.88,
      titleAlpha: 1,
      eq: { cx: w / 2, y: titleTop + TITLE_H + gap + eqHeight, height: eqHeight, inner: 0, span: w * 0.47 },
      lyrics: null,
    };
  }
  // On its side: the cover left, the title over the equalizer right.
  const half = Math.max(48, Math.min(room / (2 * PHONE_RING), w * 0.13));
  const cx = covered.left + half * PHONE_RING + 12;
  const left = cx + half * (PHONE_RING + 0.15);
  const right = w - covered.right - 20;
  const mid = (left + right) / 2;
  const cy = top + room / 2;
  const eqHeight = Math.min(90, (room - TITLE_H) * 0.55);
  return {
    cx,
    cy,
    half,
    floorY: cy + half * FLOOR,
    titleTop: cy - (TITLE_H + eqHeight * 1.3) / 2,
    titleCx: mid,
    titleW: right - left,
    titleAlpha: 1,
    eq: { cx: mid, y: cy + (TITLE_H + eqHeight * 1.3) / 2, height: eqHeight, inner: 0, span: (right - left) / 2 },
    lyrics: null,
  };
}

function phoneWithLyrics(w, h) {
  const top = covered.top;
  const bottom = h - covered.bottom;
  const a = phonePlain(w, h);
  if (upright(w, h)) {
    // The cover shrinks to the top with the equalizer beside it.
    const half = Math.max(40, Math.min(w * 0.14, (bottom - top) * 0.12));
    const cy = top + half * PHONE_RING;
    const y = cy + half * PHONE_RING + 6;
    return {
      ...a,
      cy,
      half,
      floorY: bottom,
      titleTop: y,
      titleAlpha: 0,
      eq: { cx: w / 2, y: cy, height: half * 0.9, inner: half * 1.85, span: Math.max(60, w / 2 - half * 1.85) },
      lyrics: { x: w * 0.09, y, w: w * 0.82, h: Math.max(100, bottom - y - 8), align: "center" },
    };
  }
  const x = a.cx + a.half * (PHONE_RING + 0.2);
  // The equalizer sinks out of sight: the words need its place.
  return { ...a, titleAlpha: 0, eq: { ...a.eq, y: h + a.eq.height * 2 }, lyrics: { x, y: top, w: w - covered.right - 20 - x, h: bottom - top - 4, align: "left" } };
}

/** Desktop: the equalizer's columns stand either side of the cover. */
function besideCover(s, w) {
  const inner = s.half * 1.95;
  return { cx: s.cx, y: s.cy, height: s.half * 0.95, inner, span: Math.max(120, Math.max(s.cx, w - s.cx) - inner) };
}

const lerp = (a, b, t) => a + (b - a) * t;

/** Current stage, updated once per frame by updateStage. */
export const stage = { ...plain(1280, 800), eq: { cx: 0, y: 0, height: 0, inner: 0, span: 0 }, mix: 0, w: 1280, h: 800 };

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
  const a = mobile ? phonePlain(w, h) : plain(w, h);
  const b = mobile ? phoneWithLyrics(w, h) : withLyrics(w, h);
  stage.cx = lerp(a.cx, b.cx, t);
  stage.cy = lerp(a.cy, b.cy, t);
  stage.half = lerp(a.half, b.half, t);
  stage.floorY = lerp(a.floorY, b.floorY, t);
  stage.titleTop = lerp(a.titleTop, b.titleTop, t);
  stage.titleCx = lerp(a.titleCx, b.titleCx, t);
  stage.titleW = lerp(a.titleW, b.titleW, t);
  stage.titleAlpha = lerp(a.titleAlpha, b.titleAlpha, t);
  if (mobile) for (const k in stage.eq) stage.eq[k] = lerp(a.eq[k], b.eq[k], t);
  else stage.eq = besideCover(stage, w);
  stage.lyrics = b.lyrics;
  stage.mix = t;
  stage.w = w;
  stage.h = h;
  return stage;
}
