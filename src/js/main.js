import { invoke, listen, windowControls, isTauri } from "./bridge.js";
import { audio, onFrame, startAudioLoop } from "./audioState.js";
import { prefs, onPrefChange } from "./prefs.js";
import { themeColors, toCss } from "./palette.js";
import { createVisuals } from "./gl/visuals.js";
import { stage, updateStage } from "./layout.js";
import { lyricsForTrack } from "./lyrics.js";
import { createLibrary, getArt } from "./ui/library.js";
import { createDock } from "./ui/dock.js";
import { createSystem } from "./ui/system.js";
import { initSurfaces, reducedMotion, replay, swapText } from "./ui/motion.js";
import { initTooltips } from "./ui/tooltip.js";

const $ = (id) => document.getElementById(id);
// Theme keys in the order T steps through them, with their names.
const THEMES = { lacquer: "Lacquer", dot: "Dot", chrome: "Chrome" };
const THEME_ORDER = Object.keys(THEMES);
const themeKey = () => (THEMES[prefs.theme] ? prefs.theme : "lacquer");
const root = document.documentElement;

// ----------------------------------------------------------------- toast
let toastTimer = 0;
function toast(msg) {
  const t = $("toast");
  $("toast-text").textContent = msg;
  // Restarts the life line when one message replaces another.
  replay(t, "show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 4200);
}

// ------------------------------------------------------------ components
const renderer = createVisuals($("viz"), {
  onError(theme, err) {
    console.error(err);
    if (theme === "lacquer") {
      $("viz").classList.add("no-gl");
      toast("The visualizer couldn't start on this GPU. Playback still works.");
    } else {
      const name = THEMES[theme] ?? theme;
      toast(`The ${name} theme couldn't start on this GPU, so Lacquer is showing.`);
    }
  },
});

let currentIndex = -1;

const library = createLibrary({ onPlay: playTrack, toast });
const dock = createDock({
  onPrev: () => step(-1),
  onNext: () => step(1),
  onTogglePlay: togglePlay,
  onOpenPath: () => openSystem("path"),
});
const system = createSystem({ renderer });

// ------------------------------------------------------------- playback
function showNowPlaying(i) {
  const t = library.tracks[i];
  if (!t) return;
  const album = library.albumOf(i);
  // The whole block goes and comes as one, along with the cover's sweep.
  swapText($("stage-text"), () => {
    $("track-title").textContent = t.title;
    $("track-artist").textContent = t.artist;
    $("track-album").textContent = t.album && t.album !== "Unknown Album" ? t.album : album?.name ?? "";
  });
  document.title = `${t.title} — ${t.artist}`;
  library.setCurrent(i);
  lyricsForTrack(t);
  getArt(t.has_art ? t.path : album?.artPath).then((uri) => {
    if (currentIndex === i) renderer.setArt(uri);
  });
}

let loading = null;
function watchLoading() {
  if (loading && ((audio.playing && audio.position > 0.05) || performance.now() - loading.at > 15000)) loading = null;
  dock.setLoading(Boolean(loading) && performance.now() - loading.at > 180);
}

function queueAfter(i) {
  const n = library.neighbor(i, 1);
  if (n >= 0) invoke("queue_next", { path: library.tracks[n].path }).catch(() => {});
}

function playTrack(i) {
  const t = library.tracks[i];
  if (!t) return;
  currentIndex = i;
  showNowPlaying(i);
  audio.duration = t.duration_secs;
  // Shown only if the engine takes long enough to notice; frame() ends it
  // once the track is heard.
  loading = { path: t.path, at: performance.now() };
  invoke("load_and_play", { path: t.path })
    .then(() => queueAfter(i))
    .catch((err) => {
      loading = null;
      toast(`Couldn't play ${t.title}: ${err}`);
    });
  setTimeout(pollDiagnostics, 400);
}

function step(dir) {
  if (!library.tracks.length) return;
  if (dir < 0 && audio.position > 3) {
    dock.seekTo(0);
    return;
  }
  const n = currentIndex < 0 ? library.neighbor(-1, 0) : library.neighbor(currentIndex, dir);
  if (n >= 0) playTrack(n);
}

function togglePlay() {
  if (currentIndex < 0) {
    const first = library.neighbor(-1, 0);
    if (first >= 0) playTrack(first);
    else openLibrary(true);
    return;
  }
  // Finished with nothing after it: start the track again.
  if (!audio.playing && audio.duration && audio.position >= audio.duration - 0.25) {
    playTrack(currentIndex);
    return;
  }
  invoke("toggle_pause").catch(() => {});
}

// Engine advanced on its own (gapless handoff or format-change reopen).
listen("track-changed", ({ payload }) => {
  const i = library.indexOf(payload);
  if (i < 0) return;
  currentIndex = i;
  audio.duration = library.tracks[i].duration_secs;
  showNowPlaying(i);
  queueAfter(i);
  setTimeout(pollDiagnostics, 300);
});
listen("audio-error", ({ payload }) => {
  loading = null;
  toast(payload);
});

// ----------------------------------------------------------- diagnostics
let diagTimer = 0;
async function pollDiagnostics() {
  clearTimeout(diagTimer);
  try {
    const d = await invoke("get_diagnostics");
    dock.setDiagnostics(d);
    system.setDiagnostics(d);
  } catch {
    // engine busy — next poll will catch up
  }
  diagTimer = setTimeout(pollDiagnostics, system.open ? 250 : 1500);
}

// --------------------------------------------------------------- panels
const libraryEl = $("library");
const scrim = $("scrim");

function syncScrim() {
  scrim.classList.toggle("show", libraryEl.classList.contains("open"));
}
function openLibrary(show = !libraryEl.classList.contains("open")) {
  libraryEl.classList.toggle("open", show);
  libraryEl.setAttribute("aria-hidden", String(!show));
  $("open-library").setAttribute("aria-pressed", String(show));
  if (show) {
    system.close();
    $("open-system").setAttribute("aria-pressed", "false");
    requestAnimationFrame(() => library.activeRow()?.scrollIntoView({ block: "center" }));
  }
  syncScrim();
}
function openSystem(section) {
  openLibrary(false);
  if (section || !system.open) system.show(section);
  else system.close();
  $("open-system").setAttribute("aria-pressed", String(system.open));
  pollDiagnostics();
}
function closePanels() {
  openLibrary(false);
  system.close();
  $("open-system").setAttribute("aria-pressed", "false");
}

$("open-library").addEventListener("click", () => openLibrary());
$("open-system").addEventListener("click", () => openSystem());
$("system-close").addEventListener("click", closePanels);
scrim.addEventListener("click", closePanels);
$("fullscreen").addEventListener("click", () => windowControls.toggleFullscreen());
$("win-min").addEventListener("click", () => windowControls.minimize());
$("win-max").addEventListener("click", () => windowControls.toggleMaximize());
$("win-close").addEventListener("click", () => windowControls.close());
if (!isTauri) document.querySelectorAll(".win-btn, .title-sep").forEach((n) => (n.hidden = true));
$("titlebar").addEventListener("dblclick", (e) => {
  if (e.target.closest("[data-tauri-drag-region]") && !e.target.closest("button")) windowControls.toggleMaximize();
});

// ------------------------------------------------------------- keyboard
window.addEventListener("keydown", (e) => {
  if (e.target.closest("input[type=search], input[type=text]")) {
    if (e.key === "Escape") e.target.blur();
    return;
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  switch (e.key) {
    case " ":
      if (e.target.closest("button, [role=slider], input")) return;
      e.preventDefault();
      togglePlay();
      break;
    case "ArrowLeft":
    case "ArrowRight":
      if (e.target.closest("input[type=range]")) return;
      e.preventDefault();
      if (e.shiftKey) step(e.key === "ArrowLeft" ? -1 : 1);
      else dock.seekBy(e.key === "ArrowLeft" ? -5 : 5);
      break;
    case "ArrowUp":
    case "ArrowDown":
      if (e.target.closest("input[type=range], .track-list")) return;
      e.preventDefault();
      dock.applyVolume(prefs.volume + (e.key === "ArrowUp" ? 0.05 : -0.05));
      break;
    case "m":
    case "M":
      dock.toggleMute();
      break;
    case "l":
    case "L":
      openLibrary();
      if (libraryEl.classList.contains("open")) setTimeout(() => library.focusSearch(), 50);
      break;
    case "s":
    case "S":
      openSystem();
      break;
    case "f":
    case "F":
      windowControls.toggleFullscreen();
      break;
    case "y":
    case "Y":
      prefs.lyrics = !prefs.lyrics;
      break;
    case "t":
    case "T":
      prefs.theme = THEME_ORDER[(THEME_ORDER.indexOf(themeKey()) + 1) % THEME_ORDER.length];
      break;
    case "Escape":
      closePanels();
      break;
    default:
      return;
  }
  wake();
});

// ------------------------------------------------------- idle chrome fade
let idleTimer = 0;
let hoveringChrome = false;
document.querySelectorAll(".chrome").forEach((n) => {
  n.addEventListener("pointerenter", () => (hoveringChrome = true));
  n.addEventListener("pointerleave", () => (hoveringChrome = false));
});
function wake() {
  document.body.classList.remove("idle");
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    const panelOpen = libraryEl.classList.contains("open") || system.open;
    if (prefs.autoHideChrome && audio.playing && !panelOpen && !hoveringChrome) document.body.classList.add("idle");
    else wake();
  }, 3200);
}
["pointermove", "pointerdown", "wheel"].forEach((ev) => window.addEventListener(ev, wake, { passive: true }));
wake();

// --------------------------------------------------------------- lyrics
const lyricsBtn = $("toggle-lyrics");
function syncLyricsButton() {
  lyricsBtn.setAttribute("aria-pressed", String(Boolean(prefs.lyrics)));
}
lyricsBtn.addEventListener("click", () => (prefs.lyrics = !prefs.lyrics));
syncLyricsButton();

// Click a line to jump to it.
$("viz").addEventListener("click", (e) => {
  if (!prefs.lyrics) return;
  const t = renderer.lyricAt(e.clientX, e.clientY);
  if (t != null) dock.seekTo(t + (Number(prefs.lyricsOffset) || 0));
});
$("viz").addEventListener("pointermove", (e) => {
  $("viz").style.cursor = prefs.lyrics && renderer.lyricAt(e.clientX, e.clientY) != null ? "pointer" : "";
});

// ------------------------------------------------- live CSS + frame loop
// The title block follows the stage (it moves under the cover when the
// lyrics take the right side). Written only when a value changes.
// Each live value is written on the element that reads it, never on :root:
// a custom property changed on the root restyles the whole document, and
// at 144 Hz and above that alone can cost frames.
const stageText = $("stage-text");
const energyHosts = [document.querySelector(".brand-mark"), $("dock")];
initSurfaces();
initTooltips();
const cssVars = new Map();
function setVar(el, name, value) {
  const key = el.id + name;
  if (cssVars.get(key) === value) return;
  cssVars.set(key, value);
  el.style.setProperty(name, value);
}
function layoutVars() {
  setVar(stageText, "--title-top", `${stage.titleTop.toFixed(1)}px`);
  setVar(stageText, "--title-cx", `${stage.titleCx.toFixed(1)}px`);
  setVar(stageText, "--title-w", `${stage.titleW.toFixed(0)}px`);
  setVar(stageText, "--title-alpha", stage.titleAlpha.toFixed(2));
  // The title rides the camera a little in front of the cover. Half-pixel
  // steps: finer than the eye follows, and many frames write nothing.
  const [x, y] = renderer.parallaxAt(stage.titleCx, stage.titleTop + 24, 60);
  setVar(stageText, "--cam-x", `${(Math.round(x * 2) / 2).toFixed(1)}px`);
  setVar(stageText, "--cam-y", `${(Math.round(y * 2) / 2).toFixed(1)}px`);
}
function applyTheme() {
  root.dataset.theme = themeKey();
}
applyTheme();
updateStage(0, window.innerWidth, window.innerHeight, prefs.lyrics);
layoutVars();

let paletteTimer = 0;
let lastEnergy = -1;
let lastFx = "";
// 1/32 steps per channel: a drifting mood palette settles instead of
// restyling the page twice a second for changes nobody can see.
const quantize = (c) => c.map((v) => Math.round(v * 32) / 32);
const fpsEl = $("fps");
function applyFpsPref() {
  fpsEl.hidden = !prefs.showFps;
}
onPrefChange((k) => {
  if (k === "showFps") applyFpsPref();
  if (k === "palette") paletteTimer = 1;
  if (k === "lyrics") syncLyricsButton();
  if (k === "theme") {
    applyTheme();
    paletteTimer = 1;
    // The new stage comes up out of the dark.
    if (!reducedMotion()) $("viz").animate?.([{ opacity: 0, transform: "scale(1.06)" }, { opacity: 1, transform: "none" }], { duration: 900, easing: "cubic-bezier(0.16, 0.9, 0.3, 1)" });
  }
  if (k === "exclusive") {
    invoke("set_exclusive", { on: prefs.exclusive }).catch(() => {});
    // Taking or returning the card reopens the track; report once it has.
    setTimeout(pollDiagnostics, 700);
  }
});
applyFpsPref();

const eqBars = () => library.activeRow()?.querySelectorAll(".eq i");
let fpsTimer = 0;

onFrame((dt) => {
  updateStage(dt, window.innerWidth, window.innerHeight, prefs.lyrics);
  renderer.frame(dt, stage);
  layoutVars();
  watchLoading();
  dock.frame(dt);
  library.tick();
  system.frame(dt);

  const e = Math.round(Math.min(1, audio.energy * 1.6 + audio.bigHit * 0.5) * 50) / 50;
  if (e !== lastEnergy) {
    lastEnergy = e;
    for (const el of energyHosts) el.style.setProperty("--energy", String(e));
    const bars = eqBars();
    if (bars) bars.forEach((b, i) => b.style.setProperty("--h", audio.playing ? audio.bands[i].toFixed(2) : "0.15"));
  }
  paletteTimer += dt;
  if (paletteTimer > 0.5) {
    paletteTimer = 0;
    const [a, b, c] = themeColors(prefs.theme, prefs.palette, audio.temperament);
    // These do live on :root (much of the chrome reads them), so they are
    // written only when the colour has really moved.
    const fx = `${toCss(quantize(a))}|${toCss(quantize(b))}|${toCss(quantize(c))}`;
    if (fx !== lastFx) {
      lastFx = fx;
      const [fa, fb, fc] = fx.split("|");
      root.style.setProperty("--fx-a", fa);
      root.style.setProperty("--fx-b", fb);
      root.style.setProperty("--fx-c", fc);
    }
  }
  if (prefs.showFps && (fpsTimer += dt) > 0.25) {
    fpsTimer = 0;
    const s = renderer.stats;
    const target = s.targetFps ? ` of ${Math.round(s.targetFps)}` : "";
    fpsEl.textContent = `${s.fps.toFixed(0)}${target} fps  ${Math.round(s.scale * 100)}% res\nscript ${s.frameMs.toFixed(1)} ms  engine ${audio.ipcMs.toFixed(1)} ms`;
  }
});

// ------------------------------------------------------------------ boot
invoke("set_volume", { volume: prefs.volume }).catch(() => {});
invoke("set_output_device", { name: prefs.outputDevice ?? null }).catch(() => {});
invoke("set_exclusive", { on: Boolean(prefs.exclusive) }).catch(() => {});
startAudioLoop();
pollDiagnostics();
library.autoload();
