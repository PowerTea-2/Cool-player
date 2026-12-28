// Polls the engine once per animation frame and keeps `audio`, everything the
// visuals react to. What each part of it means, and how it is worked out from
// a snapshot, is in signals.js.
//
// One poller, many readers: effects read `audio` each frame and never
// call the engine themselves.

import { invoke } from "./bridge.js";
import { due } from "./pace.js";
import { isPhone } from "./phone.js";
import { createSignals } from "./signals.js";

export { WAVE_SAMPLES } from "./signals.js";

const signals = createSignals();
export const audio = signals.audio;

let inflight = false;
let lastT = performance.now();
// The engine analyses every 512 samples (86 Hz at 44.1 kHz). Above ~165 Hz
// the poll skips frames: each poll is a round trip through both webview
// processes' main threads, and polling faster than the analysis only
// fetches the same snapshot again.
// A phone's round trip is dearer still, and it draws at most 90 a second.
const MIN_POLL_MS = isPhone ? 10 : 6;
let lastPoll = 0;
let lastIngest = performance.now();
let fresh = false;
let ipcCount = 0;
let ipcWindowStart = performance.now();
const listeners = new Set();

export function onFrame(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// Display refresh, measured from the webview's own frame callbacks over
// the last couple of seconds, snapped to common rates.
const COMMON_HZ = [30, 48, 50, 60, 72, 75, 90, 100, 120, 144, 165, 170, 175, 180, 200, 240, 280, 300, 360];
const intervals = new Float32Array(120);
let intervalCount = 0;
let lastRaf = 0;

function measureDisplay(now) {
  const d = now - lastRaf;
  lastRaf = now;
  // Ignore stalls (hidden window, breakpoints) so they don't drag it down.
  if (d <= 0 || d > 100) return;
  intervals[intervalCount++ % intervals.length] = d;
  if (intervalCount % 30 !== 0 || intervalCount < 60) return;
  const n = Math.min(intervalCount, intervals.length);
  const sorted = Array.from(intervals.subarray(0, n)).sort((a, b) => a - b);
  // A low percentile, not the median: frames that miss a refresh arrive
  // two periods apart, and a heavy scene shouldn't read as a slow display.
  const hz = 1000 / sorted[Math.floor(n * 0.15)];
  const snap = COMMON_HZ.reduce((best, c) => (Math.abs(c - hz) < Math.abs(best - hz) ? c : best), COMMON_HZ[0]);
  const measured = Math.abs(snap - hz) / hz < 0.04 ? snap : Math.round(hz);
  // Hold the highest rate seen: a scene that misses every refresh would
  // otherwise read as a slower display and never be asked to catch up.
  // A resize (possibly a move to another monitor) starts over.
  // Phones do change their refresh rate as they go; one below 58 is still
  // taken for a slow scene.
  const lowered = isPhone && measured >= 58;
  if (measured > audio.displayHz || displayStale || lowered) audio.displayHz = measured;
  displayStale = false;
}
let displayStale = false;
window.addEventListener("resize", () => (displayStale = true));

function loop(now) {
  requestAnimationFrame(loop);
  measureDisplay(now);
  // Whole divisions of the refresh keep frame pacing even; 120 on a 180 Hz
  // panel would judder.
  if (!due(now)) return;

  const dt = Math.min(0.1, (now - lastT) / 1000);
  lastT = now;
  signals.advance(dt);

  if (!inflight && now - lastPoll >= (audio.unwatched ? 100 : MIN_POLL_MS)) {
    inflight = true;
    lastPoll = now;
    const sent = performance.now();
    invoke("get_frame", { wave: audio.waveWanted })
      .then((f) => {
        const t = performance.now();
        audio.ipcMs += (t - sent - audio.ipcMs) * 0.1;
        ipcCount++;
        if (t - ipcWindowStart > 1000) {
          audio.ipcHz = (ipcCount * 1000) / (t - ipcWindowStart);
          ipcCount = 0;
          ipcWindowStart = t;
        }
        // Smoothing runs on the time since the last snapshot, not one
        // frame's dt, so it is the same however often the poll lands.
        const since = Math.min(0.1, (t - lastIngest) / 1000);
        lastIngest = t;
        signals.ingest(f, since);
        fresh = true;
      })
      .catch(() => {
        signals.disconnect();
      })
      .finally(() => {
        inflight = false;
      });
  }
  // Events are one-shot: each snapshot's reach the listeners once.
  if (!fresh) signals.spend();
  fresh = false;

  for (const fn of listeners) fn(dt, now);
}

export function startAudioLoop() {
  requestAnimationFrame(loop);
}
