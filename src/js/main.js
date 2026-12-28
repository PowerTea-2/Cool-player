import { invoke, listen, windowControls, isTauri } from "./bridge.js";
import { audio, onFrame, startAudioLoop } from "./audioState.js";
import { breakOff } from "./pace.js";
import { isPhone, keepScreenOn } from "./phone.js";
import { prefs, onPrefChange } from "./prefs.js";
import { themeColors, toCss } from "./palette.js";
import { createVisuals } from "./gl/visuals.js";
import { stage, updateStage } from "./layout.js";
import { initTouch, touch } from "./touch.js";
import { lyricsForTrack } from "./lyrics.js";
import { createLibrary, getArt } from "./ui/library.js";
import { createDock } from "./ui/dock.js";
import { createIsland } from "./ui/island.js";
import { createSystem } from "./ui/system.js";
import { createDiscover } from "./ui/discover/index.js";
import { initSurfaces, reducedMotion, replay, swapText } from "./ui/motion.js";
import { initTooltips } from "./ui/tooltip.js";

const $ = (id) => document.getElementById(id);
// Theme keys in the order T steps through them, with their names.
const THEMES = { lacquer: "Lacquer", dot: "Dot", chrome: "Chrome", ton618: "TON 618", phosphor: "Phosphor" };
const THEME_ORDER = Object.keys(THEMES);
const themeKey = () => (THEMES[prefs.theme] ? prefs.theme : "lacquer");
const root = document.documentElement;

// Before the parts that go in it, so each is made where it will be.
const island = isPhone ? null : createIsland();

// ----------------------------------------------------------------- toast
let toastTimer = 0;
function toast(msg) {
  if (island) return island.say(msg);
  const t = $("toast");
  $("toast-text").textContent = msg;
  // Restarts the life line when one message replaces another.
  replay(t, "show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 4200);
}

// ------------------------------------------------------------ components
const renderer = createVisuals($("viz"), {
  // The new stage comes up out of the dark.
  onChange() {
    if (!reducedMotion()) $("viz").animate?.([{ opacity: 0, transform: "scale(1.06)" }, { opacity: 1, transform: "none" }], { duration: 900, easing: "cubic-bezier(0.16, 0.9, 0.3, 1)" });
  },
  onError(theme, err) {
    console.error(err);
    if (theme === "dot") {
      $("viz").classList.add("no-gl");
      toast("The visualizer couldn't start on this GPU. Playback still works.");
    } else {
      const name = THEMES[theme] ?? theme;
      toast(`The ${name} theme couldn't start on this GPU, so Dot is showing.`);
    }
  },
});

let currentIndex = -1;

const library = createLibrary({
  onPlay: playTrack,
  // The engine carries on through this by itself, also while a phone has
  // the page asleep.
  onOrder: (paths) => invoke("set_queue", { paths }).catch(() => {}),
  toast,
});
const dock = createDock({
  onPrev: () => step(-1),
  onNext: () => step(1),
  onTogglePlay: togglePlay,
  onOpenPath: () => openSystem("path"),
});
const system = createSystem({ renderer });
const discover = createDiscover({
  toast,
  onProgress: (p) => island?.setProgress(p),
  async onImported() {
    await library.refresh();
    currentIndex = library.current; // the tracks' numbers have moved
  },
});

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
  const artPath = t.has_art ? t.path : album?.artPath;
  island?.setTrack(t, artPath);
  getArt(artPath).then((uri) => {
    if (currentIndex === i) renderer.setArt(uri);
  });
}

let loading = null;
function watchLoading() {
  if (loading && ((audio.playing && audio.position > 0.05) || performance.now() - loading.at > 15000)) loading = null;
  dock.setLoading(Boolean(loading) && performance.now() - loading.at > 180);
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
  invoke("load_and_play", { path: t.path }).catch((err) => {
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

// Engine advanced on its own (gapless handoff or format-change reopen), or
// was told to by a media key.
listen("track-changed", ({ payload }) => follow(payload));
function follow(path) {
  const i = library.indexOf(path);
  if (i < 0 || i === currentIndex) return;
  currentIndex = i;
  audio.duration = library.tracks[i].duration_secs;
  showNowPlaying(i);
  setTimeout(pollDiagnostics, 300);
}
/** Catches up with an engine that played on while the page was asleep. */
const catchUp = () => invoke("now_playing").then((path) => path && follow(path)).catch(() => {});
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
  scrim.classList.toggle("show", libraryEl.classList.contains("open") || discover.open || (!isPhone && system.open));
}
const panelOpen = () => libraryEl.classList.contains("open") || discover.open || system.open;
function openLibrary(show = !libraryEl.classList.contains("open")) {
  libraryEl.classList.toggle("open", show);
  libraryEl.setAttribute("aria-hidden", String(!show));
  $("open-library").setAttribute("aria-pressed", String(show));
  if (show) {
    openDiscover(false);
    system.close();
    $("open-system").setAttribute("aria-pressed", "false");
    requestAnimationFrame(library.showCurrent);
  }
  syncScrim();
}
function openDiscover(show = !discover.open) {
  if (show) closePanels();
  discover.toggle(show);
  $("open-discover").setAttribute("aria-pressed", String(show));
  syncScrim();
}
function openSystem(section) {
  openLibrary(false);
  openDiscover(false);
  if (section || !system.open) system.show(section);
  else system.close();
  $("open-system").setAttribute("aria-pressed", String(system.open));
  syncScrim();
  pollDiagnostics();
}
function closePanels() {
  openLibrary(false);
  openDiscover(false);
  system.close();
  $("open-system").setAttribute("aria-pressed", "false");
  syncScrim();
}

$("open-library").addEventListener("click", () => openLibrary());
$("open-discover").addEventListener("click", () => openDiscover());
$("open-system").addEventListener("click", () => openSystem());
$("system-close").addEventListener("click", closePanels);
$("library-close").addEventListener("click", closePanels);
$("discover-close").addEventListener("click", closePanels);
scrim.addEventListener("click", closePanels);
$("fullscreen").addEventListener("click", () => windowControls.toggleFullscreen());
$("win-min").addEventListener("click", () => windowControls.minimize());
$("win-max").addEventListener("click", () => windowControls.toggleMaximize());
$("win-close").addEventListener("click", () => windowControls.close());
if (!isTauri) document.querySelectorAll(".win-btn, .title-sep").forEach((n) => (n.hidden = true));
$("titlebar").addEventListener("dblclick", (e) => {
  if (e.target.closest("[data-tauri-drag-region]") && !e.target.closest("button")) windowControls.toggleMaximize();
});

// ---------------------------------------------------------------- phone
if (isPhone) {
  // Within a thumb's reach: lyrics and the library go beside the transport,
  // and what's playing takes the corner the name had.
  const transport = document.querySelector(".transport");
  transport.prepend($("toggle-lyrics"));
  transport.append($("open-library"));
  document.querySelector(".brand").append($("format-readout"));
  $("library-close").hidden = false;
  $("discover-close").hidden = false;
  $("choose-folder").lastChild.textContent = "Refresh";
  $("track-artist").textContent = "Open the library to choose a track";

  // The back gesture closes a panel; with none open, the app steps back.
  window.phoneBack = () => {
    const open = panelOpen();
    if (open) closePanels();
    return open;
  };

  // A swipe across the stage changes the track.
  let from = null;
  $("viz").addEventListener("pointerdown", (e) => (from = { x: e.clientX, y: e.clientY, at: performance.now(), asleep: document.body.classList.contains("idle") }), { capture: true });
  $("viz").addEventListener("pointerup", (e) => {
    if (!from) return;
    const dx = e.clientX - from.x;
    const quick = performance.now() - from.at < 500;
    if (quick && Math.abs(dx) > 70 && Math.abs(dx) > 2 * Math.abs(e.clientY - from.y)) {
      from.swiped = true;
      step(dx < 0 ? 1 : -1);
    }
  });
  // A touch that woke the controls, or was a swipe, isn't also a tap on a line.
  $("viz").addEventListener("click", (e) => {
    if (from?.asleep || from?.swiped) e.stopImmediatePropagation();
  });

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return;
    wake();
    if (library.tracks.length) catchUp();
    else library.autoload(); // access may have been given in the settings
  });
}
/**
 * Whether a panel hides the stage, so it needn't be drawn. The last frame
 * stays up while the panel slides in, which leaves the GPU to the slide.
 */
function stageCovered() {
  const covered = isPhone && panelOpen();
  audio.unwatched = covered && !system.open;
  if (covered) {
    audio.waveWanted = false;
    breakOff();
  }
  return covered;
}
let awake = false;
function syncAwake() {
  const on = isPhone && prefs.keepAwake && audio.playing;
  if (on !== awake) keepScreenOn((awake = on));
}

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
      dock.showVolume();
      break;
    case "m":
    case "M":
      dock.toggleMute();
      dock.showVolume();
      break;
    case "l":
    case "L":
      openLibrary();
      if (libraryEl.classList.contains("open")) setTimeout(() => library.focusSearch(), 50);
      break;
    case "d":
    case "D":
      openDiscover();
      // Not at once: the key would be typed into the field.
      if (discover.open) setTimeout(() => discover.focus(), 50);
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
    case "Tab": // nothing to land on while the controls are away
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
    if (prefs.autoHideChrome && audio.playing && !panelOpen() && !hoveringChrome) document.body.classList.add("idle");
    else wake();
  }, 3200);
}
["pointermove", "pointerdown", "wheel", "focusin"].forEach((ev) => window.addEventListener(ev, wake, { passive: true }));
wake();

// --------------------------------------------------------------- lyrics
const lyricsBtn = $("toggle-lyrics");
function syncLyricsButton() {
  lyricsBtn.setAttribute("aria-pressed", String(Boolean(prefs.lyrics)));
}
lyricsBtn.addEventListener("click", () => (prefs.lyrics = !prefs.lyrics));
syncLyricsButton();

// Before the lyrics, so a drag that ends on a line isn't a click on it.
initTouch($("viz"), $("ring-tip"), { pick: renderer.pick, stage });

// Click a line to jump to it.
$("viz").addEventListener("click", (e) => {
  if (!prefs.lyrics) return;
  const t = renderer.lyricAt(e.clientX, e.clientY);
  if (t != null) dock.seekTo(t + (Number(prefs.lyricsOffset) || 0));
});
$("viz").addEventListener("pointermove", (e) => {
  if (touch.held) return;
  $("viz").style.cursor = touch.over ? "grab" : prefs.lyrics && renderer.lyricAt(e.clientX, e.clientY) != null ? "pointer" : "";
});

// ------------------------------------------------- live CSS + frame loop
// The title block follows the stage (it moves under the cover when the
// lyrics take the right side). Written only when a value changes.
// Each live value is written on the element that reads it, never on :root:
// a custom property changed on the root restyles the whole document, and
// at 144 Hz and above that alone can cost frames.
const stageText = $("stage-text");
// The panels are in the dock and take no light from it, so on a computer its
// surface and the play button are told, not the whole of it.
const energyHosts = [document.querySelector(".brand-mark"), ...(island ? [document.querySelector(".dock-face"), $("play")] : [$("dock")])];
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
  // Three themes share one build of panel in different materials (app.css).
  root.dataset.skin = ["chrome", "ton618", "phosphor"].includes(themeKey()) ? "bezel" : themeKey();
}
applyTheme();
updateStage(0, window.innerWidth, window.innerHeight, prefs.lyrics);
layoutVars();

let paletteTimer = 1; // due at once: the panels take their colors from it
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
  if (k === "palette" || k === "phosphorTube") paletteTimer = 1;
  if (k === "lyrics") syncLyricsButton();
  if (k === "theme") {
    applyTheme();
    paletteTimer = 1;
  }
  if (k === "exclusive") {
    invoke("set_exclusive", { on: prefs.exclusive }).catch(() => {});
    // Taking or returning the card reopens the track; report once it has.
    setTimeout(pollDiagnostics, 700);
  }
});
applyFpsPref();

let fpsTimer = 0;

onFrame((dt) => {
  updateStage(dt, window.innerWidth, window.innerHeight, prefs.lyrics);
  if (!stageCovered()) {
    renderer.frame(dt, stage);
    layoutVars();
  }
  syncAwake();
  watchLoading();
  dock.frame(dt);
  library.tick();
  system.frame(dt);

  // Each new value repaints the glowing edges, so a phone gets fewer.
  const steps = isPhone ? 10 : 50;
  const e = Math.round(Math.min(1, audio.energy * 1.6 + audio.bigHit * 0.5) * steps) / steps;
  if (e !== lastEnergy) {
    lastEnergy = e;
    for (const el of energyHosts) el.style.setProperty("--energy", String(e));
    if (libraryEl.classList.contains("open")) library.bars();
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
// A phone's volume is its own keys'; the samples stay as they are.
if (isPhone) prefs.volume = 1;
invoke("set_volume", { volume: prefs.volume }).catch(() => {});
invoke("set_output_device", { name: prefs.outputDevice ?? null }).catch(() => {});
invoke("set_exclusive", { on: Boolean(prefs.exclusive) }).catch(() => {});
startAudioLoop();
pollDiagnostics();
// The engine may have been playing before this page was (re)loaded.
library.autoload().then(catchUp);
