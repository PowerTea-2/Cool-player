// Transport dock: play/pause, prev/next, seek, volume, format readout.

import { invoke } from "../bridge.js";
import { audio } from "../audioState.js";
import { prefs } from "../prefs.js";
import { fmtTime, shortRate } from "./format.js";
import { verdictOf } from "./system.js";

export function createDock({ onPrev, onNext, onTogglePlay, onOpenPath }) {
  const $ = (id) => document.getElementById(id);
  const playBtn = $("play");
  const seek = $("seek");
  const fill = $("seek-fill");
  const knob = $("seek-knob");
  const hover = $("seek-hover");
  const timePos = $("time-pos");
  const timeDur = $("time-dur");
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
    hover.style.left = `${r * 100}%`;
    hover.textContent = fmtTime(r * audio.duration);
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
      timePos.textContent = lastPosText = p;
      seek.setAttribute("aria-valuenow", String(Math.round(pos)));
    }
  }

  // --- volume -------------------------------------------------------------
  function applyVolume(v, send = true) {
    const pct = Math.round(Math.max(0, Math.min(1, v)) * 100);
    volume.value = String(pct);
    volume.style.setProperty("--pct", `${pct}%`);
    prefs.volume = pct / 100;
    if (send) invoke("set_volume", { volume: pct / 100 }).catch(() => {});
  }
  volume.addEventListener("input", () => applyVolume(Number(volume.value) / 100));
  applyVolume(prefs.volume);

  // --- readout ------------------------------------------------------------
  function setDiagnostics(d) {
    if (!d || !d.source) {
      formatText.textContent = "No signal";
      verdictText.textContent = "";
      led.className = "led";
      readout.title = "Signal path";
      return;
    }
    const s = d.source;
    const depth = s.bits_per_sample ? `${s.bits_per_sample}/${shortRate(s.sample_rate)}` : `${Math.round(s.bitrate_kbps)} kbps`;
    formatText.textContent = `${s.container || s.codec.toUpperCase()} ${depth}`;
    const v = verdictOf(d);
    verdictText.textContent = v.short;
    led.className = `led ${v.led}`;
    readout.title = `${v.title}\n\n${d.path_notes.join("\n")}`;
  }

  function frame() {
    if (audio.playing !== lastPlaying) {
      lastPlaying = audio.playing;
      playBtn.querySelector("use").setAttribute("href", audio.playing ? "#i-pause" : "#i-play");
      playBtn.setAttribute("aria-label", audio.playing ? "Pause" : "Play");
      document.body.classList.toggle("playing", audio.playing);
    }
    if (!dragging) paint(audio.position);
    const d = fmtTime(audio.duration);
    if (d !== lastDurText) {
      timeDur.textContent = lastDurText = d;
      seek.setAttribute("aria-valuemax", String(Math.round(audio.duration)));
    }
  }

  return { frame, setDiagnostics, seekBy, seekTo, applyVolume };
}
