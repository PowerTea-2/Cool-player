// Stage geometry shared by the WebGL renderer and the DOM (title block),
// in CSS pixels. The cover + spectrum ring must fit between the title bar
// and the title/dock area at every window size.

const TOP = 44; // title bar
const BOTTOM = 196; // track title + dock

export function stageGeometry(w, h) {
  const avail = Math.max(160, h - TOP - BOTTOM);
  // The ring reaches ~2.05 half-sizes from the center at full intensity.
  const half = Math.max(64, Math.min(Math.min(w, h) * 0.17, 230, avail / 4.2));
  const cy = TOP + avail / 2 + 6;
  return { cx: w / 2, cy, half, titleTop: cy + half * 2.08 };
}
