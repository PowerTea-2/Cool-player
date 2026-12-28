// Transport dock: play/pause, prev/next, seek, volume, format readout.

import { invoke } from "../bridge.js";
import { audio } from "../audioState.js";
import { prefs } from "../prefs.js";
import { el, fmtTime, fmtRate, shortRate, bitsName, channelsName, linToDb } from "./format.js";
import { verdictOf } from "./system.js";
import { createRoller, replay } from "./motion.js";
import { setTip } from "./tooltip.js";

// The peak strip: LED steps of 3 dB, the top one at full scale.
const VU_STEPS = 14;
const VU_STEP_DB = 3;

export function createDock({ onPrev, onNext, onTogglePlay, onOpenPath }) {
  const $ = (id) => document.getElementById(id);
  const playBtn = $("play");
  const seek = $("seek");
  const fill = $("seek-fill");
  const knob = $("seek-knob");
  const hover = $("seek-hover");
  const ghost = $("seek-ghost");
  const ahead = $("seek-ahead");
  const setPos = createRoller($("time-pos"));
  const setDur = createRoller($("time-dur"));
  const muteBtn = $("mute");
  const bubble = $("volume-bubble");
  const vu = [...$("vu").children].map((node) => ({ node, level: 0, hold: 0, heldFor: 0, shown: "" }));
  const volume = $("volume");
  const formatText = $("format-text");
  const led = $("path-led");
  const readout = $("format-readout");
  const verdictText = $("format-verdict");

  let dragging = false;
  let dragValue = 0;
  let lastPlaying = null;
  let lastPosText = "";
  let lastDurText = "";

  playBtn.addEventListener("click", onTogglePlay);
  $("prev").addEventListener("click", onPrev);
  $("next").addEventListener("click", onNext);
  readout.addEventListener("click", onOpenPath);

  // --- seek ---------------------------------------------------------------
  const ratioAt = (x) => {
    const r = seek.getBoundingClientRect();
    return Math.max(0, Math.min(1, (x - r.left) / r.width));
  };
  seek.addEventListener("pointermove", (e) => {
    const r = ratioAt(e.clientX);
    const at = r * audio.duration;
    const delta = Math.round(at) - Math.round(audio.position);
    hover.style.left = `${r * 100}%`;
    hover.replaceChildren(fmtTime(at), el("span", { class: "seek-delta", text: `${delta < 0 ? "−" : "+"}${fmtTime(Math.abs(delta))}` }));
    ghost.style.transform = `scaleX(${r.toFixed(4)})`;
    if (dragging) {
      dragValue = r * audio.duration;
      paint(dragValue);
    }
  });
  seek.addEventListener("pointerdown", (e) => {
    if (!audio.duration) return;
    seek.setPointerCapture(e.pointerId);
    dragging = true;
    seek.classList.add("dragging");
    dragValue = ratioAt(e.clientX) * audio.duration;
    paint(dragValue);
  });
  const endDrag = () => {
    if (!dragging) return;
    dragging = false;
    seek.classList.remove("dragging");
    replay(knob, "landed");
    seekTo(dragValue);
  };
  seek.addEventListener("pointerup", endDrag);
  seek.addEventListener("pointercancel", endDrag);
  seek.addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      e.stopPropagation();
      seekBy(e.key === "ArrowLeft" ? -5 : 5);
    }
  });

  function seekTo(seconds) {
    const s = Math.max(0, Math.min(audio.duration || 0, seconds));
    audio.position = s;
    invoke("seek", { seconds: s }).catch(() => {});
  }
  function seekBy(d) {
    if (audio.duration) seekTo(audio.position + d);
  }

  // 2000 steps across the bar: well under a pixel, yet it rewrites the fill
  // a few times a second rather than on every frame.
  let lastPct = -1;
  function paint(pos) {
    const pct = audio.duration ? Math.round(Math.min(100, (pos / audio.duration) * 100) * 20) / 20 : 0;
    if (pct !== lastPct) {
      lastPct = pct;
      fill.style.width = `${pct}%`;
      knob.style.left = `${pct}%`;
    }
    const p = fmtTime(pos);
    if (p !== lastPosText) {
      setPos((lastPosText = p));
      seek.setAttribute("aria-valuetext", `${p} of ${lastDurText}`);
      seek.setAttribute("aria-valuenow", String(Math.round(pos)));
    }
  }

  // --- volume -------------------------------------------------------------
  function applyVolume(v, send = true) {
    const pct = Math.round(Math.max(0, Math.min(1, v)) * 100);
    volume.value = String(pct);
    volume.style.setProperty("--pct", `${pct}%`);
    // The volume is a gain on the samples, so its level in dB is exact.
    const text = pct ? `${pct}%` : "Muted";
    const db = pct === 100 ? "0 dB" : pct ? `−${(-linToDb(pct / 100)).toFixed(1)} dB` : "";
    bubble.replaceChildren(text, ...(db ? [el("span", { text: db })] : []));
    bubble.style.setProperty("--pct", String(pct / 100));
    volume.setAttribute("aria-valuetext", db ? `${text}, ${db}` : text);
    muteBtn.dataset.level = pct === 0 ? "0" : pct < 50 ? "1" : "2";
    muteBtn.setAttribute("aria-pressed", String(pct === 0));
    muteBtn.dataset.tip = pct === 0 ? "Unmute" : "Mute";
    prefs.volume = pct / 100;
    if (send) invoke("set_volume", { volume: pct / 100 }).catch(() => {});
  }
  volume.addEventListener("input", () => applyVolume(Number(volume.value) / 100));
  /** Unfolds the fader for a moment, when a key has moved it. */
  let foldTimer = 0;
  function showVolume() {
    const box = volume.parentElement;
    box.classList.add("unfold");
    clearTimeout(foldTimer);
    foldTimer = setTimeout(() => box.classList.remove("unfold"), 1500);
  }
  let preMute = 1;
  function toggleMute() {
    if (prefs.volume > 0) {
      preMute = prefs.volume;
      applyVolume(0);
    } else applyVolume(preMute || 1);
  }
  muteBtn.addEventListener("click", toggleMute);
  applyVolume(prefs.volume);

  // --- readout ------------------------------------------------------------
  let diag = null;
  // The path in three lines: what the file holds, what the decoder makes
  // of it, what goes to the output.
  setTip(readout, () => {
    if (!diag?.source) return el("div", { class: "tip-path" }, el("strong", { text: "Signal path" }), el("p", { text: "Nothing is playing." }));
    const { source: s, output: o } = diag;
    const line = (label, value) => [el("span", { class: "tip-label", text: label }), el("span", { text: value })];
    return el("div", { class: "tip-path" },
      el("strong", { text: verdictOf(diag).title }),
      el("div", { class: "tip-grid" },
        ...line("File", [s.container, bitsName(s), fmtRate(s.declared_sample_rate ?? s.sample_rate)].filter(Boolean).join(", ")),
        ...line("Decoded", `32-bit float, ${fmtRate(s.sample_rate)}, ${channelsName(s.channels)}`),
        ...(o ? line("Output", `${o.sample_format}, ${fmtRate(o.sample_rate)}, ${o.tier}`) : [])),
      el("p", { text: "Click for the whole path." }));
  });

  function setDiagnostics(d) {
    diag = d;
    // How far the decoder has got past the playhead.
    const reach = d?.source && audio.duration ? Math.min(1, d.analysis.analyzed_secs / audio.duration) : 0;
    ahead.style.transform = `scaleX(${reach.toFixed(4)})`;
    if (!d || !d.source) {
      formatText.textContent = "No signal";
      verdictText.textContent = "";
      led.className = "led";
      return;
    }
    const s = d.source;
    const depth = s.bits_per_sample ? `${s.float ? `${s.bits_per_sample}f` : s.bits_per_sample}/${shortRate(s.sample_rate)}` : `${s.bitrate_estimated ? "~" : ""}${Math.round(s.bitrate_kbps)} kbps`;
    const format = `${s.container || s.codec.toUpperCase()} ${depth}`;
    if (formatText.textContent !== format) {
      formatText.textContent = format;
      replay(formatText, "text-in");
    }
    const v = verdictOf(d);
    verdictText.textContent = v.short;
    led.className = `led ${v.led}`;
  }

  // Peaks per channel: straight up, a steady fall, and a held top step.
  function meter(dt) {
    vu.forEach((m, i) => {
      const db = linToDb(audio.peak[i]);
      const level = Math.max(0, Math.min(1, (db + VU_STEPS * VU_STEP_DB) / (VU_STEPS * VU_STEP_DB)));
      m.level = level > m.level ? level : Math.max(level, m.level - dt * 0.9);
      if (m.level >= m.hold || (m.heldFor += dt) > 1) {
        m.hold = m.level >= m.hold ? m.level : Math.max(m.level, m.hold - dt * 0.6);
        if (m.level >= m.hold) m.heldFor = 0;
      }
      const lit = Math.ceil(m.level * VU_STEPS - 0.01);
      const top = Math.ceil(m.hold * VU_STEPS - 0.01);
      const key = `${lit}|${top}`;
      if (key === m.shown) return;
      m.shown = key;
      m.node.style.setProperty("--lit", String(lit));
      m.node.style.setProperty("--top", String(top));
    });
  }

  /** From the moment a track is asked for until it's heard, or fails. */
  function setLoading(on) {
    document.body.classList.toggle("loading", on);
    playBtn.toggleAttribute("aria-busy", on);
  }

  function frame(dt) {
    meter(dt);
    if (audio.playing !== lastPlaying) {
      lastPlaying = audio.playing;
      playBtn.setAttribute("aria-label", audio.playing ? "Pause" : "Play");
      document.body.classList.toggle("playing", audio.playing);
    }
    if (!dragging) paint(audio.position);
    const d = fmtTime(audio.duration);
    if (d !== lastDurText) {
      setDur((lastDurText = d));
      seek.setAttribute("aria-valuemax", String(Math.round(audio.duration)));
    }
  }

  return { frame, setDiagnostics, setLoading, seekBy, seekTo, applyVolume, toggleMute, showVolume };
}
