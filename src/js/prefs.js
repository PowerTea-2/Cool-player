// Persisted user preferences with change subscriptions.

import { isPhone } from "./phone.js";

const KEY = "ethereal.prefs.v2";

const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

export const DEFAULTS = {
  // "lacquer" (black keys lit in color), "dot" (dot-matrix, monochrome) or
  // "chrome" (mirror beads, Y2K).
  theme: "lacquer",
  palette: "mood",
  intensity: reducedMotion ? 0.45 : 1,
  // Each band drives its own layers; these scale how hard.
  lowGain: 1,
  midGain: 1,
  highGain: 1,
  // The stage's layers, the same in every theme (they came with Dot, hence
  // the names): lows, mids, highs
  dotRing: true,
  dotRipples: !reducedMotion,
  dotClock: true,
  dotEq: true,
  dotSparkle: true,
  dotLace: true,
  sparks: !reducedMotion,
  // depth: what gives the panels body and air
  dotEcho: true, // the last two seconds of spectrum on the far panel
  dotColumns: true, // light columns under raised dots
  dotTrails: !reducedMotion, // phosphor afterglow
  dotAir: true, // light shafts and haze
  dotRelief: 1, // how far lit dots rise toward the camera
  // Lacquer and Chrome
  aberration: !reducedMotion, // ripples bend the picture and split its colors
  backdrop: true, // the cover's colors on the wall behind the stage
  // Chrome
  chromeIri: 1, // thin-film rainbow on the beads
  chromeStars: !isPhone, // the dearest single layer
  // lyrics
  lyrics: false,
  lyricsOnline: true,
  lyricsOffset: 0, // seconds; positive shows lines later
  bloom: true,
  parallax: !reducedMotion,
  parallaxDepth: 1, // scales pointer parallax
  cameraPunch: !reducedMotion,
  renderScale: "auto", // "auto" or a fixed 0.5..1
  frameDivisor: isPhone ? 0 : 1, // render every Nth display refresh; 0 picks (see pace.js)
  keepAwake: false, // phones: the screen stays on while music plays
  exclusive: false,
  autoHideChrome: true,
  showFps: false,
  volume: 1,
  outputDevice: null,
  lastFolder: null,
};

let state = { ...DEFAULTS };
try {
  const stored = JSON.parse(localStorage.getItem(KEY) || "{}");
  // Saved before adaptive resolution existed: 100% was simply the old
  // default, not a choice, so move it to automatic.
  if (!("frameDivisor" in stored) && stored.renderScale === 1) delete stored.renderScale;
  // Settings of layers that no longer exist are dropped.
  for (const k of Object.keys(stored)) if (!(k in DEFAULTS)) delete stored[k];
  Object.assign(state, stored);
} catch {
  // corrupted prefs — fall back to defaults
}

const subs = new Set();
let saveTimer = 0;

export const prefs = new Proxy(state, {
  set(target, key, value) {
    if (target[key] === value) return true;
    target[key] = value;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => localStorage.setItem(KEY, JSON.stringify(target)), 200);
    for (const fn of subs) fn(key, value);
    return true;
  },
});

export function onPrefChange(fn) {
  subs.add(fn);
  return () => subs.delete(fn);
}

const NOT_VISUAL = new Set(["theme", "volume", "lastFolder", "outputDevice", "exclusive", "keepAwake", "lyrics", "lyricsOnline", "lyricsOffset"]);

export function resetVisualPrefs() {
  for (const [k, v] of Object.entries(DEFAULTS)) {
    if (!NOT_VISUAL.has(k)) prefs[k] = v;
  }
}
