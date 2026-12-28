// The island: one body at the foot of the window that the whole interface
// lives in. It is the dock while the pointer is about; left alone it draws in
// to a pill with the cover and a pulse, then melts away. Library, Discover
// and System aren't windows of their own: the same body grows to hold them,
// and flows from one to the next. A message or a new track makes it swell for
// a moment.
//
// Its size, corners and place each hang on a spring of their own, so a change
// of mind halfway carries the motion on instead of starting it again. What is
// inside is laid out once at its final size and uncovered, never squeezed.
//
//   mode    what it holds
//   dock    the transport
//   panel   a panel, standing on the transport
//   note    a message, when nobody was at the controls
//   peek    the track that has just begun
//   mini    cover, title, pulse
//   gone    nothing
//
// The styles are in styles/island.css. The phone keeps its own layout.

import { audio, onFrame } from "../audioState.js";
import { prefs } from "../prefs.js";
import { el } from "./format.js";
import { getArt } from "./library.js";
import { createGlider, reducedMotion, replay } from "./motion.js";

const ROW = 68; // the transport's height
const EDGE = 20; // room below, and at the sides
const TOP = 52; // clear of the title bar
const MINI = 44;
const PEEK = 72;
const PEEK_MS = 3600;
const MINI_MS = 7000; // the pill's stay before it melts away
const NOTE_MS = 4200;
const NAP = 0.02; // px or so: near enough to stop

const PANELS = {
  library: (w, h) => [Math.min(680, w - 2 * EDGE), Math.min(720, h)],
  discover: (w, h) => [Math.min(740, w - 2 * EDGE), Math.min(760, h)],
  system: (w, h) => [Math.min(1240, w - 2 * EDGE), h],
};

// Stiffness and damping: quick to set off, one soft overshoot.
const FEEL = { w: [210, 22], h: [180, 21], r: [260, 26], y: [190, 20], s: [230, 17], o: [260, 32] };

// Places in the spectrum the pulse's bars listen to.
const PULSE = [3, 11, 21, 33, 47];

export function createIsland() {
  const $ = (id) => document.getElementById(id);
  const dock = $("dock");
  const face = dock.querySelector(".dock-face");
  const note = $("toast");
  const panels = Object.fromEntries(Object.keys(PANELS).map((id) => [id, $(id)]));

  // ------------------------------------------------------------- the parts
  const row = el("div", { class: "dock-row" });
  row.append(...face.children);
  const menu = el("div", { class: "dock-menu", role: "group", "aria-label": "Panels" }, $("open-library"), $("open-discover"), $("open-system"));
  row.append(el("div", { class: "dock-tabs" }, $("toggle-lyrics"), menu));
  const room = el("div", { class: "island-room" });
  room.append(...Object.values(panels));
  const cover = el("span", { class: "now-cover" });
  const title = el("span", { class: "now-title" });
  const artist = el("span", { class: "now-artist" });
  const bars = PULSE.map(() => el("i"));
  const now = el("div", { class: "island-now", "aria-hidden": "true" }, cover, el("span", { class: "now-text" }, title, artist), el("span", { class: "now-pulse" }, ...bars));
  dock.classList.add("island");
  dock.append(room, row, note, now);

  const glide = createGlider(menu, '[aria-pressed="true"]');
  new MutationObserver(glide).observe(menu, { subtree: true, attributeFilter: ["aria-pressed"] });

  // ---------------------------------------------------------- what it holds
  let vw = 0;
  let vh = 0;
  let mode = "";
  let holds = null; // the panel
  let goal = null;
  let idleAt = 0;
  let peekUntil = 0;
  let noteUntil = 0;
  let noteSize = [0, 0];
  let nowWidth = [160, 240]; // as a pill, and when it peeks
  let hasTrack = false;
  let wasPlaying = false;

  function measure() {
    vw = window.innerWidth;
    vh = window.innerHeight;
    for (const [id, node] of Object.entries(panels)) {
      const [w, h] = PANELS[id](vw, vh - TOP - EDGE);
      node.style.width = `${w}px`;
      node.style.height = `${h - ROW}px`;
    }
  }

  function choose(t) {
    const idle = document.body.classList.contains("idle");
    if (!idle) idleAt = t;
    holds = Object.keys(panels).find((id) => panels[id].classList.contains("open")) ?? null;
    if (holds) return "panel";
    if (!idle) return "dock";
    if (t < noteUntil) return "note";
    if (t < peekUntil && hasTrack) return "peek";
    return hasTrack && t - Math.max(idleAt, peekUntil, noteUntil) < MINI_MS ? "mini" : "gone";
  }

  function sizeFor(m, noted) {
    if (m === "panel") {
      const [w, h] = PANELS[holds](vw, vh - TOP - EDGE);
      return { w, h, r: 34, y: 0, s: 1, o: 1 };
    }
    if (m === "dock") return { w: Math.min(1120, vw - 2 * EDGE), h: ROW + (noted ? noteSize[1] : 0), r: 34, y: 0, s: 1, o: 1 };
    if (m === "note") return { w: noteSize[0], h: noteSize[1] + 8, r: Math.min(28, noteSize[1] / 2 + 4), y: 0, s: 1, o: 1 };
    if (m === "peek") return { w: nowWidth[1], h: PEEK, r: 34, y: 0, s: 1, o: 1 };
    return { w: nowWidth[0], h: MINI, r: MINI / 2, y: m === "gone" ? 34 : 0, s: m === "gone" ? 0.4 : 1, o: m === "gone" ? 0 : 1 };
  }

  // ------------------------------------------------------------- the motion
  const at = {};
  const speed = { w: 0, h: 0, r: 0, y: 0, s: 0, o: 0 };
  let least = 0; // the transport is never laid out narrower: below it, it shrinks
  let moving = false;
  let last = 0;

  function advance(dt) {
    const steps = Math.max(1, Math.ceil(dt / 0.004));
    const d = dt / steps;
    let still = true;
    for (const k in FEEL) {
      const [stiff, damp] = FEEL[k];
      for (let i = 0; i < steps; i++) {
        speed[k] += ((goal[k] - at[k]) * stiff - speed[k] * damp) * d;
        at[k] += speed[k] * d;
      }
      const fine = k === "s" || k === "o" ? NAP / 20 : NAP;
      if (Math.abs(goal[k] - at[k]) < fine && Math.abs(speed[k]) < fine * 20) {
        at[k] = goal[k];
        speed[k] = 0;
      } else still = false;
    }
    return !still;
  }

  function paint() {
    const w = Math.max(24, at.w);
    const h = Math.max(24, at.h);
    dock.style.width = `${w.toFixed(2)}px`;
    dock.style.height = `${h.toFixed(2)}px`;
    // Rising, it domes; sinking, it sags. The foot does a little of the
    // opposite, as something with a skin and a weight would.
    const rush = Math.max(-1, Math.min(1, speed.h / 2600));
    const most = Math.min(w, h) / 2;
    const head = Math.min(most, Math.max(12, at.r + rush * 46));
    const foot = Math.min(most, Math.max(12, at.r - rush * 14));
    const wide = Math.min(w / 2, head * (1 + Math.max(0, rush) * 1.4));
    const round = `${wide.toFixed(1)}px ${wide.toFixed(1)}px ${foot.toFixed(1)}px ${foot.toFixed(1)}px / ${head.toFixed(1)}px ${head.toFixed(1)}px ${foot.toFixed(1)}px ${foot.toFixed(1)}px`;
    face.style.borderRadius = room.style.borderRadius = round;
    row.style.width = `${Math.max(w, least).toFixed(2)}px`;
    row.style.transform = w < least ? `translateX(-50%) scale(${(w / least).toFixed(4)})` : "translateX(-50%)";
    pose();
  }
  let beat = 0;
  function pose() {
    const o = Math.max(0, Math.min(1, at.o));
    dock.style.transform = `translate(-50%, ${at.y.toFixed(2)}px) scale(${(Math.max(0, at.s) + beat).toFixed(4)})`;
    dock.style.opacity = o.toFixed(3);
    dock.style.visibility = o < 0.01 ? "hidden" : "visible";
  }

  function run(t) {
    // In real time however few frames there are: slow ones skip, not crawl.
    const dt = Math.min(0.25, Math.max(0, t - last) / 1000);
    last = t;
    moving = advance(dt);
    paint();
    if (moving) requestAnimationFrame(run);
  }
  function settle() {
    if (reducedMotion() || at.w === undefined) {
      Object.assign(at, goal);
      for (const k in speed) speed[k] = 0;
      paint();
      return;
    }
    if (moving) return;
    moving = true;
    last = performance.now();
    requestAnimationFrame(run);
  }

  // ----------------------------------------------------- what it's told
  function fitNow() {
    const text = title.scrollWidth;
    const by = artist.scrollWidth;
    // What stands round the words in the styles, and a little to spare.
    nowWidth = [Math.min(230, text) + 105, Math.min(300, Math.max(text, by, 90)) + 146];
  }
  let asked = 0;
  function setTrack(track, artPath) {
    const first = !hasTrack;
    hasTrack = true;
    title.textContent = track.title;
    artist.textContent = track.artist;
    if (!first) replay(now, "swap");
    fitNow();
    const mine = ++asked;
    getArt(artPath, 256).then((uri) => {
      if (mine === asked) cover.replaceChildren(...(uri ? [el("img", { src: uri, alt: "" })] : []));
    });
    peekUntil = performance.now() + PEEK_MS;
  }

  function say(text) {
    $("toast-text").textContent = text;
    // Its own width up to a limit, then as many lines as it takes.
    note.style.width = "max-content";
    const w = Math.ceil(Math.min(note.offsetWidth + 1, 620, vw - 2 * EDGE - 24));
    note.style.width = `${w}px`;
    noteSize = [w + 16, note.offsetHeight];
    noteUntil = performance.now() + NOTE_MS;
    replay(note, "show");
  }

  /** How far an import has got, 0..1; null when none is running. */
  function setProgress(p) {
    for (const n of [cover, $("open-discover")]) {
      n.classList.toggle("filling", p != null);
      if (p != null) n.style.setProperty("--done", p.toFixed(3));
    }
  }

  // ---------------------------------------------------------------- a frame
  let key = "";
  function frame() {
    const t = performance.now();
    if (audio.playing !== wasPlaying) {
      wasPlaying = audio.playing;
      if (document.body.classList.contains("idle")) peekUntil = t + PEEK_MS;
    }
    const noted = t < noteUntil;
    if (!noted) note.classList.remove("show");
    const m = choose(t);
    const next = `${m}|${holds}|${noted && noteSize}|${nowWidth}|${vw}|${vh}`;
    if (next !== key) {
      key = next;
      if (m !== mode && m !== "dock" && m !== "panel") fitNow();
      const full = m === "dock" || m === "panel";
      const wasFull = mode === "dock" || mode === "panel";
      goal = sizeFor(m, noted);
      if (full) least = mode && wasFull ? Math.min(at.w, goal.w) : goal.w;
      else if (wasFull) least = at.w;
      if (m !== mode) {
        // Out of nothing it comes as a pill, whatever it is about to be.
        if (mode === "gone" && at.o < 0.05) Object.assign(at, { w: nowWidth[0], h: MINI, r: MINI / 2 });
        mode = m;
        dock.dataset.mode = m;
        row.inert = !full;
      }
      dock.classList.toggle("slim", goal.w < 860);
      document.body.classList.toggle("panel-open", m === "panel");
      settle();
    }
    if (m !== "mini" && m !== "peek") {
      if (beat) {
        beat = 0;
        pose();
      }
      return;
    }
    bars.forEach((b, i) => {
      const v = audio.playing ? 0.16 + 0.84 * audio.spectrum[PULSE[i]] : 0.16;
      b.style.transform = `scaleY(${v.toFixed(2)})`;
    });
    const kick = reducedMotion() || !audio.playing ? 0 : Math.round(audio.bigHit * 40) / 1000;
    if (kick !== beat) {
      beat = kick;
      if (!moving) pose();
    }
  }

  measure();
  window.addEventListener("resize", measure);
  document.fonts?.ready.then(fitNow);
  frame();
  onFrame(frame);

  return { say, setTrack, setProgress };
}
