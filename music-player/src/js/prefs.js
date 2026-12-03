// Persisted user preferences with change subscriptions.

const KEY = "ethereal.prefs.v2";

const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

export const DEFAULTS = {
  palette: "mood",
  intensity: reducedMotion ? 0.45 : 1,
  starfield: true,
  ring: true,
  sparks: !reducedMotion,
  shockwaves: !reducedMotion,
  rays: true,
  bloom: true,
  aberration: !reducedMotion,
  grain: true,
  backdrop: true,
  parallax: !reducedMotion,
  cameraPunch: !reducedMotion,
  ringDirection: "outward",
  barCount: 96,
  renderScale: 1,
  autoHideChrome: true,
  showFps: false,
  volume: 1,
  outputDevice: null,
  lastFolder: null,
};

let state = { ...DEFAULTS };
try {
  Object.assign(state, JSON.parse(localStorage.getItem(KEY) || "{}"));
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

export function resetVisualPrefs() {
  for (const [k, v] of Object.entries(DEFAULTS)) {
    if (k === "volume" || k === "lastFolder" || k === "outputDevice") continue;
    prefs[k] = v;
  }
}
