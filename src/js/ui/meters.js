// The canvases on the levels and analysis pages: level meters, spectrum,
// correlation, loudness history, and what the engine has picked out of the
// rhythm. Everything drawn is a figure from the analysis of the decoded audio;
// the only liberties are peak holds and their fall, which are display
// behaviour and say so where they appear.
//
// The bars are cut from a grid of the theme's lights, unlit ones included,
// like the stage behind them.

import { audio } from "../audioState.js";
import { SHAKES_FROM } from "../gl/camera.js";
import { prefs } from "../prefs.js";
import { toCss } from "../palette.js";
import { linToDb } from "./format.js";

const TEXT = "#7b8089";
const BRIGHT = "#e7eaee";
const HOT = "#ff6b5b";
const FONT = '10px Archivo, "Segoe UI", sans-serif';

// The analysis splits 30 Hz to 16 kHz into log-spaced bands.
const MIN_HZ = 30;
const MAX_HZ = 16000;
const FLOOR_DB = -84;
const LED = 4; // dot pitch in CSS pixels

const HISTORY = 240; // one sample every 250 ms: the last minute
const HISTORY_STEP = 0.25;

const RHYTHM_SECS = 8;
const MARKS = 640; // more than that many seconds hold
const SURE_HZ = 30;
const [BEAT, BLOW] = [8, 9]; // rows after the eight onset bands

export function createMeters({ levels, spectrum, correlation, history, rhythm }) {
  // Sample peak per channel: held for 1.5 s, then falling 20 dB a second.
  const hold = [{ v: 0, t: 0 }, { v: 0, t: 0 }];
  const bandHold = new Float32Array(audio.spectrumDb.length).fill(FLOOR_DB);
  const bandHeld = new Float32Array(bandHold.length);
  const samples = []; // short-term LUFS
  let sampleTimer = 0;
  let corr = 1; // the needle, eased toward the measured value
  let corrLow = 1; // lowest reading of the last few seconds
  let corrLowFor = 0;

  // Only what's on screen is drawn.
  const visible = new Set();
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) e.isIntersecting ? visible.add(e.target) : visible.delete(e.target);
  });
  [levels, spectrum, correlation, history, rhythm].forEach((c) => io.observe(c));

  // Pointer over the spectrum or the history, in CSS pixels.
  const pointer = new Map();
  for (const c of [spectrum, history]) {
    c.addEventListener("pointermove", (e) => pointer.set(c, { x: e.offsetX, y: e.offsetY }));
    c.addEventListener("pointerleave", () => pointer.delete(c));
  }

  function fit(c) {
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(c.clientWidth * dpr);
    const h = Math.round(c.clientHeight * dpr);
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
    const g = c.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, c.clientWidth, c.clientHeight);
    g.font = FONT;
    return [g, c.clientWidth, c.clientHeight, dpr];
  }

  // A tile with one of the theme's lights, at device resolution: a round LED
  // or bead, or a square key.
  let tile = null;
  let tileDpr = 0;
  let tileTheme = "";
  function leds(g, dpr) {
    if (tileDpr !== dpr || tileTheme !== prefs.theme) {
      tileDpr = dpr;
      tileTheme = prefs.theme;
      const n = Math.max(2, Math.round(LED * dpr));
      tile = document.createElement("canvas");
      tile.width = tile.height = n;
      const t = tile.getContext("2d");
      t.fillStyle = "#fff";
      t.beginPath();
      if (prefs.theme === "lacquer") t.rect(n * 0.12, n * 0.12, Math.max(1, n * 0.76), Math.max(1, n * 0.76));
      else t.arc(n / 2, n / 2, n * (prefs.theme === "dot" ? 0.36 : 0.43), 0, Math.PI * 2);
      t.fill();
    }
    return g.createPattern(tile, "repeat");
  }
  /** Cuts what's drawn so far into LEDs and adds the unlit ones behind. */
  function cutToLeds(g, dpr, x, y, w, h) {
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = leds(g, dpr);
    g.globalCompositeOperation = "destination-in";
    g.fillRect(0, 0, g.canvas.width, g.canvas.height);
    g.globalCompositeOperation = "destination-over";
    g.globalAlpha = 0.09;
    g.fillRect(x * dpr, y * dpr, w * dpr, h * dpr);
    g.restore();
  }
  const snap = (v) => Math.round(v / LED) * LED;

  // ------------------------------------------------------------- levels
  // More resolution near full scale, where it matters.
  const levelY = (db, top, h, min = -60) => top + h * Math.pow(Math.max(min, Math.min(0, db)) / min, 0.62);

  function trackHolds(dt) {
    const now = performance.now();
    for (let i = 0; i < 2; i++) {
      const pk = audio.peak[i];
      if (pk >= hold[i].v) hold[i] = { v: pk, t: now };
      else if (now - hold[i].t > 1500) hold[i].v = Math.max(pk, hold[i].v * Math.pow(10, -dt));
    }
    for (let i = 0; i < bandHold.length; i++) {
      const db = audio.spectrumDb[i];
      if (db >= bandHold[i]) {
        bandHold[i] = db;
        bandHeld[i] = 0;
      } else if ((bandHeld[i] += dt) > 0.7) bandHold[i] = Math.max(db, bandHold[i] - 24 * dt);
    }
  }

  function drawLevels(pal) {
    const [g, w, h, dpr] = fit(levels);
    const top = 16;
    const mh = Math.floor((h - 36) / LED) * LED;
    const x0 = 40;
    const gap = 12;
    const barW = Math.floor((w - x0 - 14 - gap) / 2 / LED) * LED;
    const heat = g.createLinearGradient(0, top + mh, 0, top);
    heat.addColorStop(0, toCss(pal[1], 0.9));
    heat.addColorStop(0.72, toCss(pal[0]));
    heat.addColorStop(0.95, toCss(pal[0]));
    // The last decibel under full scale.
    heat.addColorStop(0.96, HOT);
    for (let i = 0; i < 2; i++) {
      const x = x0 + i * (barW + gap);
      const yP = snap(levelY(linToDb(audio.peak[i]), top, mh));
      const yR = snap(levelY(linToDb(audio.rms[i]), top, mh));
      g.fillStyle = heat;
      g.globalAlpha = 0.34; // peak: the pale part above the RMS
      g.fillRect(x, yP, barW, top + mh - yP);
      g.globalAlpha = 1;
      g.fillRect(x, yR, barW, top + mh - yR);
      const yH = snap(levelY(linToDb(hold[i].v), top, mh));
      if (hold[i].v > 0.001) {
        g.fillStyle = hold[i].v >= 0.989 ? HOT : BRIGHT;
        g.fillRect(x, Math.min(yH, top + mh - LED), barW, LED);
      }
    }
    cutToLeds(g, dpr, x0, top, barW, mh);
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalCompositeOperation = "destination-over";
    g.globalAlpha = 0.09;
    g.fillStyle = leds(g, dpr);
    g.fillRect((x0 + barW + gap) * dpr, top * dpr, barW * dpr, mh * dpr);
    g.restore();
    g.textAlign = "right";
    for (const db of [0, -3, -6, -10, -15, -20, -30, -40, -60]) {
      const y = levelY(db, top, mh);
      g.fillStyle = db === 0 ? "rgba(255,255,255,.22)" : "rgba(255,255,255,.07)";
      g.fillRect(32, Math.round(y), 5, 1);
      g.fillStyle = TEXT;
      g.fillText(String(db).replace("-", "−"), 28, y + 3);
    }
    g.textAlign = "center";
    ["L", "R"].forEach((name, i) => {
      g.fillStyle = audio.peak[i] > 0.001 ? BRIGHT : TEXT;
      g.fillText(name, x0 + i * (barW + gap) + barW / 2, h - 6);
    });
  }

  // ----------------------------------------------------------- spectrum
  const TICKS = [[50, "50"], [100, "100"], [200, "200"], [500, "500"], [1000, "1k"], [2000, "2k"], [5000, "5k"], [10000, "10k"]];
  const hz = (t) => MIN_HZ * Math.pow(MAX_HZ / MIN_HZ, t);
  const hzText = (f) => (f >= 1000 ? `${(f / 1000).toFixed(f >= 10000 ? 1 : 2)} kHz` : `${Math.round(f)} Hz`);

  function drawSpectrum(pal) {
    const [g, w, h, dpr] = fit(spectrum);
    const left = 10;
    const top = 12;
    const sw = w - left - 36;
    const sh = Math.floor((h - 36) / LED) * LED;
    const n = audio.spectrumDb.length;
    const bw = sw / n;
    const yOf = (db) => snap(top + sh * Math.min(1, Math.max(0, db / FLOOR_DB)));
    const grad = g.createLinearGradient(0, top, 0, top + sh);
    grad.addColorStop(0, toCss(pal[0]));
    grad.addColorStop(1, toCss(pal[1], 0.75));
    g.fillStyle = grad;
    for (let i = 0; i < n; i++) {
      const y = yOf(audio.spectrumDb[i]);
      g.fillRect(left + i * bw + 0.5, y, Math.max(1, bw - 1.5), top + sh - y);
    }
    g.fillStyle = toCss(pal[2], 0.9);
    for (let i = 0; i < n; i++) {
      if (bandHold[i] <= FLOOR_DB + 1) continue;
      g.fillRect(left + i * bw + 0.5, yOf(bandHold[i]), Math.max(1, bw - 1.5), LED);
    }
    cutToLeds(g, dpr, left, top, sw, sh);

    g.textAlign = "left";
    for (let db = 0; db >= FLOOR_DB; db -= 12) {
      const y = Math.round(top + sh * (db / FLOOR_DB));
      g.fillStyle = "rgba(255,255,255,.06)";
      g.fillRect(left, y, sw, 1);
      g.fillStyle = TEXT;
      g.fillText(String(db).replace("-", "−"), left + sw + 7, y + 3);
    }
    g.textAlign = "center";
    for (const [f, label] of TICKS) {
      const x = Math.round(left + (sw * Math.log(f / MIN_HZ)) / Math.log(MAX_HZ / MIN_HZ));
      g.fillStyle = "rgba(255,255,255,.06)";
      g.fillRect(x, top, 1, sh);
      g.fillStyle = "rgba(255,255,255,.25)";
      g.fillRect(x, top + sh, 1, 4);
      g.fillStyle = TEXT;
      g.fillText(label, x, h - 7);
    }

    // What the pointer is on: the band's middle frequency and its level.
    const p = pointer.get(spectrum);
    if (!p || p.x < left || p.x >= left + sw) return;
    const i = Math.min(n - 1, Math.floor((p.x - left) / bw));
    const db = audio.spectrumDb[i];
    const x = left + (i + 0.5) * bw;
    const y = top + sh * Math.min(1, db / FLOOR_DB);
    g.fillStyle = "rgba(255,255,255,.35)";
    g.fillRect(Math.round(x), top, 1, sh);
    g.fillRect(left, Math.round(y), sw, 1);
    g.fillStyle = "#fff";
    g.beginPath();
    g.arc(x, y, 3, 0, Math.PI * 2);
    g.fill();
    label(g, x, top + 10, w, `${hzText(hz((i + 0.5) / n))}   ${db <= FLOOR_DB ? "below −84" : db.toFixed(1).replace("-", "−")} dBFS`);
  }

  function label(g, x, y, w, text) {
    const tw = g.measureText(text).width + 14;
    const lx = Math.max(4, Math.min(w - tw - 4, x > w / 2 ? x - tw - 8 : x + 8));
    g.fillStyle = "rgba(8,8,9,.88)";
    g.beginPath();
    g.roundRect?.(lx, y - 9, tw, 18, 9);
    g.fill();
    g.strokeStyle = "rgba(255,255,255,.18)";
    g.lineWidth = 1;
    g.stroke();
    g.fillStyle = "#fff";
    g.textAlign = "left";
    g.fillText(text, lx + 7, y + 3.5);
  }

  // -------------------------------------------------------- correlation
  function drawCorrelation(pal, dt) {
    const real = audio.correlation;
    corr += (real - corr) * (1 - Math.exp(-dt * 14));
    if (real <= corrLow || (corrLowFor += dt) > 3) {
      corrLow = real <= corrLow ? real : corrLow + (real - corrLow) * (1 - Math.exp(-dt * 2));
      if (real <= corrLow) corrLowFor = 0;
    }
    const [g, w, h] = fit(correlation);
    const pad = 10;
    const iw = w - pad * 2;
    const xOf = (c) => pad + ((Math.max(-1, Math.min(1, c)) + 1) / 2) * iw;
    // Below zero is the side worth watching.
    g.fillStyle = "rgba(255,107,91,.07)";
    g.fillRect(pad, 10, iw / 2, h - 20);
    for (let i = 0; i <= 20; i++) {
      const x = pad + (iw * i) / 20;
      g.fillStyle = i % 5 ? "rgba(255,255,255,.14)" : "rgba(255,255,255,.4)";
      g.fillRect(Math.round(x), h - (i % 5 ? 6 : 9), 1, i % 5 ? 3 : 6);
    }
    const x = xOf(corr);
    const mid = pad + iw / 2;
    const tone = corr < 0 ? HOT : toCss(pal[0]);
    const grad = g.createLinearGradient(mid, 0, x, 0);
    grad.addColorStop(0, corr < 0 ? "rgba(255,107,91,.1)" : toCss(pal[0], 0.1));
    grad.addColorStop(1, corr < 0 ? "rgba(255,107,91,.8)" : toCss(pal[0], 0.8));
    g.fillStyle = Math.abs(x - mid) > 0.5 ? grad : tone;
    g.fillRect(Math.min(x, mid), 11, Math.abs(x - mid), h - 23);
    g.fillStyle = "rgba(255,255,255,.4)";
    g.fillRect(Math.round(xOf(corrLow)), 9, 1, h - 19);
    g.fillStyle = "#fff";
    g.fillRect(x - 1, 5, 2, h - 11);
  }

  // ------------------------------------------------------------ history
  function sample(dt) {
    sampleTimer += dt;
    if (sampleTimer < HISTORY_STEP) return;
    sampleTimer = Math.min(sampleTimer - HISTORY_STEP, HISTORY_STEP);
    samples.push(audio.playing ? audio.shortTermLufs : NaN);
    if (samples.length > HISTORY) samples.shift();
  }

  function drawHistory(pal) {
    const [g, w, h] = fit(history);
    const y = (l) => 10 + (h - 24) * (Math.max(-40, Math.min(0, l)) / -40);
    const right = w - 34;
    // Newest at the right edge, so the line runs out from under the live
    // reading; the part-step offset keeps it moving between samples.
    const part = Math.min(1, sampleTimer / HISTORY_STEP);
    const xOf = (i) => right - ((samples.length - 1 - i + part) / (HISTORY - 1)) * right;

    g.textAlign = "left";
    for (const l of [0, -10, -20, -30, -40]) {
      g.fillStyle = "rgba(255,255,255,.05)";
      g.fillRect(0, Math.round(y(l)), right, 1);
      g.fillStyle = TEXT;
      g.fillText(String(l).replace("-", "−"), right + 8, y(l) + 3);
    }
    for (const s of [10, 20, 30, 40, 50]) {
      g.fillStyle = "rgba(255,255,255,.05)";
      g.fillRect(Math.round(right - (s / 60) * right), 10, 1, h - 24);
    }
    g.setLineDash?.([2, 4]);
    g.lineWidth = 1;
    for (const [l, text] of [[-14, "−14 streaming"], [-23, "−23 broadcast (EBU R128)"]]) {
      g.strokeStyle = "rgba(255,255,255,.28)";
      g.beginPath();
      g.moveTo(0, y(l));
      g.lineTo(right, y(l));
      g.stroke();
      g.fillStyle = TEXT;
      g.fillText(text, 8, y(l) - 4);
    }
    g.setLineDash?.([]);

    // One run per stretch of playing: an area under a line.
    const fill = g.createLinearGradient(0, 10, 0, h - 14);
    fill.addColorStop(0, toCss(pal[0], 0.28));
    fill.addColorStop(1, toCss(pal[0], 0));
    g.strokeStyle = toCss(pal[0]);
    g.lineWidth = 1.6;
    g.lineJoin = "round";
    for (let i = 0; i < samples.length; i++) {
      if (!Number.isFinite(samples[i])) continue;
      const from = i;
      while (i + 1 < samples.length && Number.isFinite(samples[i + 1])) i++;
      const live = i === samples.length - 1 && audio.playing && Number.isFinite(audio.shortTermLufs);
      g.beginPath();
      for (let k = from; k <= i; k++) g.lineTo(xOf(k), y(samples[k]));
      const end = live ? right : xOf(i);
      if (live) g.lineTo(right, y(audio.shortTermLufs));
      g.stroke();
      g.lineTo(end, h - 14);
      g.lineTo(xOf(from), h - 14);
      g.closePath();
      g.fillStyle = fill;
      g.fill();
      if (live) {
        const ly = y(audio.shortTermLufs);
        g.fillStyle = toCss(pal[2], 0.25);
        g.beginPath();
        g.arc(right, ly, 7, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = toCss(pal[2]);
        g.beginPath();
        g.arc(right, ly, 3, 0, Math.PI * 2);
        g.fill();
      }
    }

    const p = pointer.get(history);
    if (!p || p.x > right || !samples.length) return;
    const i = Math.round(samples.length - 1 + part - ((right - p.x) / right) * (HISTORY - 1));
    if (!Number.isFinite(samples[i])) return;
    const x = xOf(i);
    g.fillStyle = "rgba(255,255,255,.35)";
    g.fillRect(Math.round(x), 10, 1, h - 24);
    g.fillStyle = "#fff";
    g.beginPath();
    g.arc(x, y(samples[i]), 3, 0, Math.PI * 2);
    g.fill();
    const ago = Math.round((samples.length - 1 - i) * HISTORY_STEP);
    label(g, x, Math.max(20, y(samples[i]) - 16), w, `${samples[i].toFixed(1).replace("-", "−")} LUFS   ${ago ? `${ago} s ago` : "now"}`);
  }

  // ------------------------------------------------------------- rhythm
  // What the visuals were told in the last few seconds: every onset in its
  // band, every beat, every blow that stood out far enough to shake the camera,
  // and how sure the engine was that there is a beat at all.
  const marks = new Float32Array(MARKS * 3); // when, which row, how strong
  const sure = new Float32Array(RHYTHM_SECS * SURE_HZ);
  const beat = { count: 0, ago: Infinity, strength: 0 };
  let marked = 0;
  let clock = RHYTHM_SECS;
  let sured = sure.length;
  let looked = 0;

  function mark(row, strength) {
    const o = (marked++ % MARKS) * 3;
    marks[o] = clock;
    marks[o + 1] = row;
    marks[o + 2] = strength;
  }

  function trackRhythm(dt) {
    // Nothing is noted while the sheet is closed, so what came before is not
    // the last few seconds any more.
    const now = performance.now();
    if (now - looked > 1000) {
      marked = beat.count = 0;
      sure.fill(0);
    }
    looked = now;
    clock += dt;
    beat.ago += dt;
    for (let i = 0; i < 8; i++) if (audio.onsetEvents[i] > 0) mark(i, audio.onsetEvents[i]);
    if (audio.bigHitEvent > 0 && audio.bigHit >= SHAKES_FROM) mark(BLOW, audio.bigHit);
    if (audio.beatEvent > 0) {
      mark(BEAT, audio.beatEvent);
      beat.count++;
      beat.ago = 0;
      beat.strength = audio.beatEvent;
    }
    for (const to = Math.floor(clock * SURE_HZ); sured < to; sured++) {
      // Below zero for as long as no beat is being followed.
      sure[sured % sure.length] = audio.beatLocked ? audio.beatConfidence : -audio.beatConfidence;
    }
  }

  function drawRhythm(pal) {
    const [g, w, h] = fit(rhythm);
    const left = 46;
    const right = w - 40;
    const rows = 12; // eight bands, a gap, and the confidence under them
    const step = (h - 20) / rows;
    const xOf = (t) => right - ((clock - t) / RHYTHM_SECS) * (right - left);
    const yOf = (band) => 10 + (7.5 - band) * step;
    const foot = h - 10;
    const high = step * 3.2;

    g.textAlign = "left";
    g.fillStyle = TEXT;
    g.fillText("Highs", 8, yOf(7) + 3);
    g.fillText("Lows", 8, yOf(0) + 3);
    g.fillText("Beat", 8, foot - high / 2 + 3);
    for (let i = 0; i < 8; i++) {
      g.fillStyle = "rgba(255,255,255,.05)";
      g.fillRect(left, Math.round(yOf(i)), right - left, 1);
    }
    g.fillRect(left, Math.round(foot), right - left, 1);

    // How sure, as an area: in colour while a beat is followed, grey while not.
    const first = sured - sure.length + 1;
    for (let i = first; i < sured; ) {
      const followed = sure[i % sure.length] > 0;
      g.fillStyle = followed ? toCss(pal[0], 0.55) : "rgba(255,255,255,.2)";
      g.beginPath();
      g.moveTo(Math.max(left, xOf(i / SURE_HZ)), foot);
      for (; i < sured && sure[i % sure.length] > 0 === followed; i++) {
        g.lineTo(Math.max(left, xOf(i / SURE_HZ)), foot - high * Math.abs(sure[i % sure.length]));
      }
      g.lineTo(Math.min(right, xOf(i / SURE_HZ)), foot - high * Math.abs(sure[(i - 1) % sure.length]));
      g.lineTo(Math.min(right, xOf(i / SURE_HZ)), foot);
      g.fill();
    }

    for (let i = 0; i < Math.min(marked, MARKS); i++) {
      const row = marks[i * 3 + 1];
      const v = marks[i * 3 + 2];
      const x = xOf(marks[i * 3]);
      if (x < left + 4) continue;
      if (row === BEAT) {
        g.fillStyle = toCss(pal[0], 0.2 + 0.6 * v);
        g.fillRect(Math.round(x), 8, 1, foot - 8);
      } else if (row === BLOW) {
        // Hollow, round the lows: it is of the whole sound and not of a band.
        g.strokeStyle = HOT;
        g.globalAlpha = 0.25 + 0.75 * v;
        g.beginPath();
        g.arc(x, yOf(0), 4 + 5 * v, 0, Math.PI * 2);
        g.stroke();
        g.globalAlpha = 1;
      } else {
        g.fillStyle = toCss(pal[row < 3 ? 0 : row < 6 ? 1 : 2], 0.35 + 0.65 * v);
        g.beginPath();
        g.arc(x, yOf(row), 1.2 + step * 0.32 * v, 0, Math.PI * 2);
        g.fill();
      }
    }

    // The bands now, and where in the beat it stands: a column that fills up
    // from one beat to the next.
    for (let i = 0; i < 8; i++) {
      const v = audio.onsetPulse[i];
      g.fillStyle = v > 0.02 ? toCss(pal[i < 3 ? 0 : i < 6 ? 1 : 2], 0.25 + 0.75 * v) : "rgba(255,255,255,.08)";
      g.fillRect(right + 10, yOf(i) - step * 0.3, 20, step * 0.6);
    }
    g.fillStyle = "rgba(255,255,255,.08)";
    g.fillRect(right + 10, foot - high, 20, high);
    if (audio.beatLocked) {
      g.fillStyle = toCss(pal[0], 0.35 + 0.65 * audio.beatPulse);
      g.fillRect(right + 10, foot - high * audio.beatPhase, 20, high * audio.beatPhase);
    }
  }

  return {
    hold,
    beat,
    /** `pal` is the theme's three accents. */
    frame(pal, dt) {
      trackHolds(dt);
      trackRhythm(dt);
      sample(dt);
      if (visible.has(rhythm)) drawRhythm(pal);
      if (visible.has(levels)) drawLevels(pal);
      if (visible.has(spectrum)) drawSpectrum(pal);
      if (visible.has(correlation)) drawCorrelation(pal, dt);
      if (visible.has(history)) drawHistory(pal);
    },
  };
}
