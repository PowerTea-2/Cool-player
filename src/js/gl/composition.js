// The stage's composition: where everything sits and how deep. It was worked
// out for Dot and is the same in every theme; a theme chooses what fills a
// slot, never where the slot is. Every renderer and scene reads its numbers
// from here.
//
// Radii and heights are in half-sizes of the cover (`half` in layout.js), so
// they hold at any window size. Depths are CSS px along the camera's axis:
// negative is farther, and the camera stands 1.25 window heights in front.
// A plane is scaled by its depth so that at rest a point lands on the same
// pixel whatever plane it is in (see PLANE_VS).
//
//   slot       radius or place               depth   listens to
//   field      the whole window              -900    lows, clock
//   equalizer  1.95 out to the window edge   -260    mids
//              0.95 either way from the cover's middle
//   cover      1 (a squircle, 1.22 at its corners)  0
//   progress   1.27, clockwise from the top     0    position
//   crown      1.4 out to 1.77                  0    lows
//   lace       1.88                             0    highs
//   title      from 2.08 down                  60
//   particles  leave from the crown            30    hits
//   lyrics     their own column               110
//   sparkle    the whole window               300    highs

export const Z = { field: -900, eq: -260, cover: 0, particles: 30, lyrics: 110, sparkle: 300 };

export const PROGRESS_R = 1.27;
export const LOWS_R = 1.4;
export const RING_DOT = 0.034; // a crown dot's radius
export const CROWN_R = LOWS_R + 4 * 2.7 * RING_DOT; // where its fifth and last row stands
export const LACE_R = 1.88;
export const EQ_INNER = 1.95;
export const EQ_TALL = 0.95;

/** Camera distance at rest, in window heights. */
export const CAMERA = 1.25;

/**
 * The equalizer's slot in CSS px: its middle line, how far out it starts and
 * how far on it runs. Beside the cover, or on a line of its own (phones).
 */
export function eqSlot(st) {
  const inner = st.eqY == null ? st.half * EQ_INNER : 0;
  return { y: st.eqY ?? st.cy, inner, span: Math.max(120, Math.max(st.cx, st.w - st.cx) - inner) };
}
