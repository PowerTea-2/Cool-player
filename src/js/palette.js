// Effect palettes. The interface chrome stays black; only light-emitting
// effects take color. Three hues each — anything additively blended stays
// within 2-3 hues so overlaps sum toward white instead of mud.

import { prefs } from "./prefs.js";

const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);

export const PALETTES = {
  candle: { name: "Candlelight", colors: ["#ffe2b0", "#c98a3c", "#fff4dc"].map(hex) },
  ion: { name: "Ion", colors: ["#33d6ff", "#7a5cff", "#ff3fa8"].map(hex) },
  ember: { name: "Ember", colors: ["#ffae2b", "#ff4f38", "#ffe19a"].map(hex) },
  aurora: { name: "Aurora", colors: ["#3dffb2", "#2fa6ff", "#b86bff"].map(hex) },
  phosphor: { name: "Phosphor", colors: ["#8dffc8", "#4fe0ff", "#effff6"].map(hex) },
  mood: { name: "Mood", colors: null }, // Ion when calm, Ember when intense
};

export const PALETTE_ORDER = ["candle", "mood", "ion", "aurora", "ember", "phosphor"];

const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

/** Resolved [a, b, c] RGB triplets (0..1) for this frame. */
export function resolvePalette(key, temperament) {
  if (key !== "mood" || !PALETTES[key]) {
    return (PALETTES[key] || PALETTES.ion).colors;
  }
  // Cooler and calmer in quiet stretches, warmer as energy builds.
  const t = Math.min(1, Math.max(0, (temperament - 0.25) / 0.6));
  const s = t * t * (3 - 2 * t);
  const cool = PALETTES.ion.colors;
  const warm = PALETTES.ember.colors;
  return [mix(cool[0], warm[0], s), mix(cool[1], warm[1], s), mix(cool[2], warm[2], s)];
}

/**
 * Phosphor's tubes: the trace's own light, its dim trail, and the core of a
 * trace driven hard. After P1, P3, P4 and P11.
 */
export const TUBES = {
  green: { name: "Classic green", colors: ["#4dff88", "#0f9c4a", "#d6ffe2"].map(hex) },
  amber: { name: "Amber", colors: ["#ffb02e", "#b85a08", "#fff0c8"].map(hex) },
  white: { name: "Cool white", colors: ["#e6eef2", "#7e8c96", "#ffffff"].map(hex) },
  blue: { name: "Blue-white", colors: ["#8fc4ff", "#2f62d0", "#f0f7ff"].map(hex) },
};
export const tubeColors = (key) => (TUBES[key] ?? TUBES.green).colors;

/**
 * Fixed accents for the themes that don't take a palette: Dot's white, grey
 * and its one red; Chrome's silvers; TON 618's hot gas.
 */
const THEME_COLORS = {
  dot: [[0.96, 0.96, 0.95], [0.54, 0.54, 0.54], [1, 0.16, 0.12]],
  chrome: [[0.94, 0.94, 0.94], [0.6, 0.6, 0.6], [1, 1, 1]],
  ton618: [[1, 0.66, 0.28], [0.8, 0.27, 0.08], [1, 0.93, 0.8]],
};

/** The three accents a theme shows right now. */
export function themeColors(theme, palette, temperament) {
  if (theme === "phosphor") return tubeColors(prefs.phosphorTube);
  return THEME_COLORS[theme] ?? resolvePalette(palette, temperament);
}

export const toCss = (c, a = 1) =>
  `rgba(${Math.round(c[0] * 255)}, ${Math.round(c[1] * 255)}, ${Math.round(c[2] * 255)}, ${a})`;
