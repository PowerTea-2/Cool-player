// Persisted user preferences with change subscriptions.

import { mobile } from "./platform.js";

const KEY = "ethereal.prefs.v2";

const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

export const DEFAULTS = {
  // "lacquer" (colored light on black), "dot" (dot-matrix, monochrome) or
  // "chrome" (liquid metal, Y2K).
  theme: "lacquer",
  palette: "mood",
  intensity: reducedMotion ? 0.45 : 1,
  // Each band drives its own layers; these scale how hard.
  lowGain: 1,
  midGain: 1,
  highGain: 1,
  // lows
  floor: true,
  corona: true,
  shockwaves: !reducedMotion,
  // mids
  ribbons: true,
  ring: true,
  rays: true,
  // highs
  glitter: true,
  sparks: !reducedMotion,
  // dot theme layers: lows, mids, highs
  dotRing: true,
  dotRipples: !reducedMotion,
  dotClock: true,
  dotEq: true,
  dotSparkle: true,
  dotRelief: 1, // how far lit dots rise toward the camera
  // chrome theme layers: lows, mids, highs
  chromeBlobs: true,
  chromeFloor: true,
  chromeFloorFx: true,
  chromeRipples: !reducedMotion,
  chromeSpikes: true,
  chromeRings: true,
  chromeBubbles: true,
  chromeStars: true,
  chromeIri: 1, // thin-film rainbow on the chrome
  chromeGoo: 1, // how readily the liquid shapes flow into each other
  // lyrics
  lyrics: false,
  lyricsOnline: true,
  lyricsOffset: 0, // seconds; positive shows lines later
  bloom: true,
  aberration: !reducedMotion,
  grain: true,
  backdrop: true,
  parallax: !reducedMotion,
  parallaxDepth: 1, // scales pointer parallax; the dot theme starts deep
  cameraPunch: !reducedMotion,
  ringDirection: "outward",
  barCount: 96,
  renderScale: "auto", // "auto" or a fixed 0.5..1
  frameDivisor: 1, // render every Nth display refresh
  exclusive: false,
  autoHideChrome: true,
  keepAwake: true, // phones: the screen stays on while music plays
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
  // The starfield became the highs' glitter layer.
  if ("starfield" in stored && !("glitter" in stored)) stored.glitter = stored.starfield;
  delete stored.starfield;
  Object.assign(state, stored);
} catch {
  // corrupted prefs — fall back to defaults
}
// The phone app is the dot theme, plays through whatever iOS routes to at
// the volume its buttons set, and finds its own music folder.
if (mobile) Object.assign(state, { theme: "dot", volume: 1, outputDevice: null, exclusive: false, lastFolder: null });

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

const NOT_VISUAL = new Set(["theme", "keepAwake", "volume", "lastFolder", "outputDevice", "exclusive", "lyrics", "lyricsOnline", "lyricsOffset"]);

export function resetVisualPrefs() {
  for (const [k, v] of Object.entries(DEFAULTS)) {
    if (!NOT_VISUAL.has(k)) prefs[k] = v;
  }
}
