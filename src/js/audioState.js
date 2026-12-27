// Polls the engine once per animation frame and derives everything the
// visuals react to: smoothed bands, tiered hits, tempo, a tempo-locked
// ambient pulse and a slow "temperament" (calm 0 .. intense 1).
//
// One poller, many readers: effects read `audio` each frame and never
// call the engine themselves.

import { invoke } from "./bridge.js";
import { due } from "./pace.js";
import { isPhone } from "./phone.js";

const BANDS = 64;
const FLOOR_DB = -84;
export const WAVE_SAMPLES = 512;

export const audio = {
  connected: false,
  playing: false,
  position: 0,
  duration: 0,
  bands: [0, 0, 0], // smoothed bass/mid/treble 0..1
  rawBands: [0, 0, 0],
  hitPulse: [0, 0, 0], // decaying per-band hit pulse 0..1
  hitEvents: [0, 0, 0], // strength of a hit that started THIS frame, else 0
  onsetPulse: new Float32Array(8),
  onsetEvents: new Float32Array(8), // the same as hitEvents, for the eight onset bands
  bigHit: 0, // decaying pulse from the upper "peak" tier
  bigHitEvent: 0,
  spectrumDb: new Float32Array(BANDS), // raw dBFS per band
  spectrum: new Float32Array(BANDS), // auto-ranged 0..1 for visuals
  peak: [0, 0],
  rms: [0, 0],
  correlation: 1,
  momentaryLufs: -Infinity,
  shortTermLufs: -Infinity,
  tempoBpm: 0,
  beatPhase: 0, // 0..1 within the current beat
  ambientPulse: 0, // soft tempo-locked breathing 0..1
  trend: 0, // slow loudness trend 0..1
  balance: 0.5, // treble share of bass+treble, smoothed
  temperament: 0, // 0 calm .. 1 intense
  energy: 0, // fast overall energy 0..1
  ipcMs: 0,
  ipcHz: 0,
  displayHz: 0, // measured monitor refresh, 0 until known
  // The stereo waveform under the playhead, -1..1. The engine sends it only
  // while someone wants it; whoever draws it keeps setting waveWanted.
  waveWanted: false,
  // Nothing that moves with the sound is on screen, so ten looks a second do.
  unwatched: false,
  waveL: new Float32Array(WAVE_SAMPLES),
  waveR: new Float32Array(WAVE_SAMPLES),
  waveSecs: WAVE_SAMPLES / 22050, // time it spans
};

const prevHits = [0, 0, 0];
const prevOnsets = new Float32Array(8);
let lastBigHitAt = -1e9;
const kickTimes = [];
let refDb = -30; // auto-range reference (slow peak tracker) for the spectrum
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

const BIG_HIT_THRESHOLD = 0.52; // on the 0..1 hit scale (= 4.2x the band's own normal flux)
const BIG_HIT_COOLDOWN_MS = 180;

// The waveform comes as bytes around 128 on a square-root law (beat.rs).
const EXPAND = Float32Array.from({ length: 256 }, (_, b) => {
  const v = (b - 128) / 127;
  return v * Math.abs(v);
});

function ingestWave(f) {
  if (!f.wave) return;
  const bytes = atob(f.wave);
  if (bytes.length < WAVE_SAMPLES * 2) return;
  for (let i = 0; i < WAVE_SAMPLES; i++) {
    audio.waveL[i] = EXPAND[bytes.charCodeAt(i)];
    audio.waveR[i] = EXPAND[bytes.charCodeAt(WAVE_SAMPLES + i)];
  }
  if (f.wave_secs > 0) audio.waveSecs = f.wave_secs;
}

function ingest(f, now, dt) {
  audio.connected = true;
  audio.playing = f.playing;
  audio.position = f.position_secs;
  // The decoder only knows the length when the container declares it;
  // otherwise keep the tag-read length the library set on track start.
  if (f.duration_secs > 0) audio.duration = f.duration_secs;
  audio.peak = f.peak;
  audio.rms = f.rms;
  audio.correlation = f.correlation;
  audio.momentaryLufs = Number.isFinite(f.momentary_lufs) ? f.momentary_lufs : -Infinity;
  audio.shortTermLufs = Number.isFinite(f.short_term_lufs) ? f.short_term_lufs : -Infinity;

  // Bands: fast attack, slower release.
  for (let i = 0; i < 3; i++) {
    const target = f.bands[i] || 0;
    audio.rawBands[i] = target;
    const rate = target > audio.bands[i] ? 28 : 7;
    audio.bands[i] += (target - audio.bands[i]) * (1 - Math.exp(-rate * dt));
  }

  // Hits arrive as a short decaying hold from the engine; a rise means a
  // new onset started since the last poll.
  for (let i = 0; i < 3; i++) {
    const h = f.hits[i] || 0;
    audio.hitEvents[i] = h > prevHits[i] + 0.04 ? h : 0;
    prevHits[i] = h;
    audio.hitPulse[i] = Math.max(audio.hitPulse[i] * Math.exp(-dt / 0.14), audio.hitEvents[i]);
  }
  for (let i = 0; i < 8; i++) {
    const o = (f.onsets[i] || 0) / 255;
    const ev = o > prevOnsets[i] + 0.04 ? o : 0;
    prevOnsets[i] = o;
    audio.onsetEvents[i] = ev;
    audio.onsetPulse[i] = Math.max(audio.onsetPulse[i] * Math.exp(-dt / 0.12), ev);
  }

  // Upper tier: an actual peak, not just any detected hit.
  audio.bigHitEvent = 0;
  const kick = audio.hitEvents[0];
  if (kick > 0) {
    kickTimes.push(now);
    if (kickTimes.length > 24) kickTimes.shift();
    // Nudge the beat phase toward the kick — a soft phase lock.
    const err = audio.beatPhase > 0.5 ? audio.beatPhase - 1 : audio.beatPhase;
    audio.beatPhase -= err * 0.5;
    if (audio.beatPhase < 0) audio.beatPhase += 1;
  }
  const peakCandidate = Math.max(kick, audio.hitEvents[1] * 0.85);
  if (peakCandidate > BIG_HIT_THRESHOLD && now - lastBigHitAt > BIG_HIT_COOLDOWN_MS) {
    lastBigHitAt = now;
    audio.bigHitEvent = Math.min(1, (peakCandidate - BIG_HIT_THRESHOLD) / (1 - BIG_HIT_THRESHOLD) * 0.6 + 0.4);
  }
  audio.bigHit = Math.max(audio.bigHit * Math.exp(-dt / 0.22), audio.bigHitEvent);

  // Spectrum: dBFS, then auto-ranged against a slow peak reference so
  // quiet masters still fill the ring and loud ones don't pin it.
  let frameMax = FLOOR_DB;
  for (let i = 0; i < BANDS; i++) {
    const db = FLOOR_DB + ((f.spectrum[i] || 0) / 255) * -FLOOR_DB;
    audio.spectrumDb[i] = db;
    if (db > frameMax) frameMax = db;
  }
  if (f.playing) {
    refDb = frameMax > refDb ? refDb + (frameMax - refDb) * 0.3 : refDb + (frameMax - refDb) * (1 - Math.exp(-dt / 4));
    refDb = Math.max(refDb, -60);
  }
  const range = 46;
  for (let i = 0; i < BANDS; i++) {
    const v = (audio.spectrumDb[i] - (refDb - range)) / range;
    audio.spectrum[i] = v < 0 ? 0 : v > 1 ? 1 : v;
  }

  // Tempo from the median kick interval, folded into 70..180 BPM.
  while (kickTimes.length && now - kickTimes[0] >= 8000) kickTimes.shift();
  if (kickTimes.length >= 4) {
    const iv = [];
    for (let i = 1; i < kickTimes.length; i++) {
      const d = kickTimes[i] - kickTimes[i - 1];
      if (d > 250 && d < 1600) iv.push(d);
    }
    if (iv.length >= 3) {
      iv.sort((a, b) => a - b);
      let bpm = 60000 / iv[iv.length >> 1];
      while (bpm < 70) bpm *= 2;
      while (bpm > 180) bpm /= 2;
      audio.tempoBpm = audio.tempoBpm ? audio.tempoBpm + (bpm - audio.tempoBpm) * 0.1 : bpm;
    }
  }

  const loud = Number.isFinite(audio.shortTermLufs) ? (audio.shortTermLufs + 36) / 28 : 0;
  audio.trend += (Math.max(0, Math.min(1, loud)) - audio.trend) * (1 - Math.exp(-dt / 6));
  const bal = audio.bands[2] / (audio.bands[0] + audio.bands[2] + 1e-3);
  audio.balance += (bal - audio.balance) * (1 - Math.exp(-dt / 4));
  const tempoNorm = audio.tempoBpm ? Math.max(0, Math.min(1, (audio.tempoBpm - 70) / 110)) : 0.3;
  const target = f.playing ? Math.min(1, audio.trend * 0.5 + tempoNorm * 0.3 + audio.balance * 0.2) : 0;
  audio.temperament += (target - audio.temperament) * (1 - Math.exp(-dt / 5));

  ingestWave(f);

  const e = (audio.bands[0] * 0.5 + audio.bands[1] * 0.3 + audio.bands[2] * 0.2) * (f.playing ? 1 : 0);
  audio.energy += (e - audio.energy) * (1 - Math.exp(-dt * 10));
}

function advanceClock(dt) {
  if (audio.tempoBpm > 0 && audio.playing) {
    audio.beatPhase = (audio.beatPhase + dt * (audio.tempoBpm / 60)) % 1;
    audio.ambientPulse = 0.5 + 0.5 * Math.cos(audio.beatPhase * Math.PI * 2);
  } else {
    audio.ambientPulse *= Math.exp(-dt * 2);
  }
  if (!audio.playing) {
    for (let i = 0; i < 3; i++) audio.bands[i] *= Math.exp(-dt * 4);
    for (let i = 0; i < BANDS; i++) audio.spectrum[i] *= Math.exp(-dt * 5);
    audio.energy *= Math.exp(-dt * 4);
    if (audio.waveWanted) {
      const keep = Math.exp(-dt * 9);
      for (let i = 0; i < WAVE_SAMPLES; i++) {
        audio.waveL[i] *= keep;
        audio.waveR[i] *= keep;
      }
    }
  }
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
  advanceClock(dt);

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
        ingest(f, t, since);
        fresh = true;
      })
      .catch(() => {
        audio.connected = false;
      })
      .finally(() => {
        inflight = false;
      });
  }
  // Hit events are one-shot: each snapshot's reach the listeners once.
  if (!fresh) {
    audio.hitEvents[0] = audio.hitEvents[1] = audio.hitEvents[2] = 0;
    audio.bigHitEvent = 0;
    audio.onsetEvents.fill(0);
  }
  fresh = false;

  for (const fn of listeners) fn(dt, now);
}

export function startAudioLoop() {
  requestAnimationFrame(loop);
}
