// Persisted user preferences with change subscriptions.

import { isPhone } from "./phone.js";

const KEY = "ethereal.prefs.v2";

const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

export const DEFAULTS = {
  // "lacquer" (a grand piano), "dot" (dot-matrix, monochrome),
  // "chrome" (liquid silver in a black studio), "ton618" (a black hole) or
  // "phosphor" (an oscilloscope).
  theme: "lacquer",
  palette: "candle",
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
  // the wave round the window's edge (gl/edges.js), and how strong
  edgeWaves: !reducedMotion,
  edgeStrength: 1, // 0..2
  touch: true, // the pointer plays the theme (gl/hand.js); the ring always turns the track
  ringKnown: false, // the ring has been turned once, so it needs no hint
  aberration: !reducedMotion, // Chrome and TON 618: ripples bend the picture
  backdrop: true, // Lacquer: the cover's colors in the lid behind the stage
  // Chrome and TON 618: resolution and steps of the raymarched scene, 0.5..1
  sceneDetail: isPhone ? 0.5 : 1,
  // Chrome
  chromeWall: true, // the pool of dark metal behind the stage
  chromeFlow: 1, // how far the metal swells and wanders
  chromeKey: 1, // the studio's softboxes
  chromeGlints: !isPhone,
  // TON 618
  tonStars: true,
  tonLens: 1, // the hole's pull on light
  tonTilt: 7, // degrees the disk leans toward the camera
  tonBeaming: 0.35, // how much brighter its approaching side is
  // Phosphor
  phosphorTube: "green", // "green", "amber", "white" or "blue"
  phosphorPersist: 0.3, // seconds a trace takes to fade by about two thirds
  phosphorFigures: true, // stereo Lissajous figures
  phosphorSweep: true, // hits trigger a sweep
  phosphorGrid: true, // graticules and scales
  phosphorScan: 0.6, // scanlines
  phosphorColor: false, // the cover in its own colors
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
  // Lacquer was a wall of coloured lights, whose palette was "mood" unless
  // chosen otherwise. As a piano it is lit by candles unless chosen otherwise.
  if (!("edgeWaves" in stored) && stored.palette === "mood") delete stored.palette;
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

const NOT_VISUAL = new Set(["theme", "volume", "lastFolder", "outputDevice", "exclusive", "keepAwake", "lyrics", "lyricsOnline", "lyricsOffset", "ringKnown"]);

export function resetVisualPrefs() {
  for (const [k, v] of Object.entries(DEFAULTS)) {
    if (!NOT_VISUAL.has(k)) prefs[k] = v;
  }
}
