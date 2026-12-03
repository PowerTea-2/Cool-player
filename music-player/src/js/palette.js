// Effect palettes. The interface chrome stays graphite; only light-emitting
// effects take color. Three hues each — anything additively blended stays
// within 2-3 hues so overlaps sum toward white instead of mud.

const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);

export const PALETTES = {
  ion: { name: "Ion", colors: ["#33d6ff", "#7a5cff", "#ff3fa8"].map(hex) },
  ember: { name: "Ember", colors: ["#ffae2b", "#ff4f38", "#ffe19a"].map(hex) },
  aurora: { name: "Aurora", colors: ["#3dffb2", "#2fa6ff", "#b86bff"].map(hex) },
  phosphor: { name: "Phosphor", colors: ["#8dffc8", "#4fe0ff", "#effff6"].map(hex) },
  mood: { name: "Mood", colors: null }, // Ion when calm, Ember when intense
};

export const PALETTE_ORDER = ["mood", "ion", "aurora", "ember", "phosphor"];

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

export const toCss = (c, a = 1) =>
  `rgba(${Math.round(c[0] * 255)}, ${Math.round(c[1] * 255)}, ${Math.round(c[2] * 255)}, ${a})`;
