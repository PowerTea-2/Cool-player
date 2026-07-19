// @tauri-apps/api and @tauri-apps/plugin-dialog are NOT imported here on
// purpose: this project has no bundler, and a webview can't resolve bare
// npm-style specifiers like "@tauri-apps/api/core" on its own — that import
// would throw and silently kill this entire module (nothing below it runs
// at all). Using the runtime-injected window.__TAURI__ global instead
// (enabled via withGlobalTauri in tauri.conf.json) needs no bundler.
const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
import { initParallax } from "./parallax.js";
import { initBeatPulse } from "./pulse.js";
import { initOilRing } from "./oilring.js";
import { createBigHitDetector } from "./bigHit.js";
import { initAlbumImpact } from "./albumImpact.js";
import { initEdgeEffects } from "./edgeEffects.js";
import { initStarfield } from "./starfield.js";
import { initCarousel } from "./carousel.js";
// particles.js (fireflies) intentionally not imported — removed for
// performance per request. To bring them back: add
// `import { initFireflies } from "./particles.js";` above and
// `initFireflies(() => bands, () => currentBigHit);` in the init block
// at the bottom of this file. The file itself is untouched.

let bands = { bass: 0, mid: 0, treble: 0 };
let currentBigHit = 0; // shared decaying "how big was the last hit" pulse — see bigHit.js
const updateBigHit = createBigHitDetector();
let tracks = [];
let currentIndex = -1;
let currentDuration = 0; // from scan-time (lofty) metadata — more reliable than the decoder's best-effort value
let libraryRoot = ""; // scanned root path, used to group tracks by album subfolder
let searchQuery = "";
let albumFilter = null; // album folder name selected via the carousel, or null for the full grouped view
let seeking = false; // true while the user is dragging the seek handle
let libraryIndex = { folderNames: [], groups: new Map(), pathToIndex: new Map(), searchable: [] };
const albumArtCache = new Map(); // embedded covers are expensive to extract/base64; cache per path
let renderQueued = false;
let searchRenderTimer = 0;

function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

async function pollBands() {
  try {
    bands = await invoke("get_bands");
  } catch {
    bands = { bass: 0, mid: 0, treble: 0 };
  }
  // Driven from here — the one place fresh band data actually arrives —
  // rather than from each visual module's own rAF loop. update() is
  // stateful (edge-triggers on a rising threshold crossing, tracks its own
  // cooldown), so calling it more than once per real update would corrupt
  // that state; every module instead just *reads* the resulting
  // currentBigHit value each frame (see bigHit.js).
  currentBigHit = updateBigHit(bands.bass, performance.now());
  setTimeout(pollBands, 16); // ~60Hz — doc §32: no visual benefit polling faster, and flooding IPC beyond this causes frontend jank
}

async function pollPosition() {
  try {
    const { position_secs } = await invoke("get_position");
    if (!seeking) {
      const seek = document.getElementById("seek");
      seek.max = currentDuration || 0;
      seek.value = position_secs || 0;
      document.getElementById("time-current").textContent = formatTime(position_secs);
      document.getElementById("time-duration").textContent = formatTime(currentDuration);
    }
  } catch {
    // no track loaded yet — ignore
  }
  setTimeout(pollPosition, 250);
}

async function pollFidelity() {
  try {
    const info = await invoke("get_fidelity");
    const badge = document.getElementById("fidelity-badge");
    if (info.kind === "exclusive") {
      badge.textContent = `${info.depth}/${info.rate}Hz · Bit-Perfect`;
      badge.classList.add("exclusive");
    } else if (info.kind === "best_effort") {
      badge.textContent = `Shared output`;
      badge.title = info.reason;
      badge.classList.remove("exclusive");
    } else {
      badge.textContent = "";
      badge.classList.remove("exclusive");
    }
  } catch {
    // ignore — badge just stays as it was
  }
  // The tier only ever changes on a track/session boundary, not
  // continuously — no need to poll this as often as bands/position.
  setTimeout(pollFidelity, 1000);
}

function setStatus(msg) {
  const el = document.getElementById("status");
  if (el) el.textContent = msg;
  console.log("[ethereal-player]", msg);
}

async function loadFolder(path) {
  setStatus(`Scanning ${path}...`);
  try {
    tracks = await invoke("scan_folder", { path });
  } catch (err) {
    setStatus(`Scan failed: ${err}`);
    return;
  }
  libraryRoot = path;
  currentIndex = -1;
  albumFilter = null;
  rebuildLibraryIndex();
  scheduleTrackListRender();
  setStatus(
    tracks.length > 0
      ? `Found ${tracks.length} track${tracks.length === 1 ? "" : "s"} in ${path}`
      : `No FLAC/MP3/etc found in ${path} — try Choose Folder`
  );
  buildCarouselAlbums();
}

/// One representative cover per album folder (the first track in it that
/// has embedded art), fetched in parallel and handed to the carousel.
/// Matches this project's stated "small local folders" scope — fine to
/// fetch eagerly rather than lazily for a library of that size.
async function cachedAlbumArt(path) {
  if (!path) return null;
  if (!albumArtCache.has(path)) {
    albumArtCache.set(path, invoke("get_album_art", { path }).catch(() => null));
  }
  return albumArtCache.get(path);
}

async function buildCarouselAlbums() {
  const { folderNames, groups } = libraryIndex;
  const albums = await Promise.all(
    folderNames.map(async (name) => {
      const withArt = (groups.get(name) || []).find(({ track }) => track.has_art);
      const artDataUri = withArt ? await cachedAlbumArt(withArt.track.path) : null;
      return { name, artDataUri };
    })
  );
  carousel.setAlbums(albums);
}

async function openFolder() {
  let folder;
  try {
    folder = await invoke("pick_folder");
  } catch (err) {
    setStatus(`Folder picker failed: ${err}`);
    return;
  }
  if (!folder) return; // user cancelled the dialog
  await loadFolder(folder);
}

async function autoDetectLibrary() {
  try {
    const dir = await invoke("default_music_dir");
    if (dir) {
      await loadFolder(dir);
    } else {
      setStatus("No default music folder detected — use Choose Folder");
    }
  } catch (err) {
    setStatus(`Auto-detect failed: ${err}`);
  }
}

/// Immediate subfolder of libraryRoot that a track lives in, e.g. an album
/// folder — or null if the file sits directly in the scanned root (a loose
/// single, not part of any album folder). Handles both path separators
/// since this player targets Windows/macOS/Linux.
function albumFolderOf(trackPath) {
  const norm = (p) => p.replace(/\\/g, "/").replace(/\/+$/, "");
  const root = norm(libraryRoot);
  const full = norm(trackPath);
  if (!root || !full.startsWith(root + "/")) return null;
  const rest = full.slice(root.length + 1);
  const parts = rest.split("/");
  return parts.length > 1 ? parts[0] : null;
}

/// Groups `tracks` by album folder, in one place, so both the sidebar list
/// and the carousel read the same grouping instead of duplicating this
/// logic. Returns { folderNames (sorted), groups (Map: name|null -> [{track,index}]) }.
function rebuildLibraryIndex() {
  const groups = new Map(); // folder name (or null for singles) -> [{track, index}]
  const pathToIndex = new Map();
  const searchable = [];
  tracks.forEach((track, index) => {
    const key = albumFolderOf(track.path);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ track, index });
    pathToIndex.set(track.path, index);
    searchable.push({
      track,
      index,
      text: `${track.title} ${track.artist}`.toLowerCase(),
    });
  });
  const folderNames = [...groups.keys()].filter((k) => k !== null).sort();
  libraryIndex = { folderNames, groups, pathToIndex, searchable };
}

function scheduleTrackListRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    renderTrackList();
  });
}

function makeTrackRow(track, index) {
  const li = document.createElement("li");
  li.textContent = `${track.title} — ${track.artist}`;
  li.dataset.index = index;
  li.classList.toggle("active", index === currentIndex);
  li.addEventListener("click", () => playTrackAt(index));
  return li;
}

/// Lightweight track-switch update: just move the `.active` class, rather
/// than tearing down and rebuilding the whole list (see renderTrackList).
/// A rebuild on every switch is real, synchronous main-thread work that
/// scales with library size — for any real library, doing it on *every*
/// track change (including every gapless auto-advance) is almost
/// certainly what caused both the reported "effects freeze on track
/// switch" (a long-enough synchronous rebuild blocks every rAF-driven
/// visual for its duration) and, compounded over a session, contributed
/// to the general "gets laggy after a while." No-op if the new index
/// isn't currently rendered (e.g. filtered out by search/album filter) —
/// that's fine, nothing to highlight in that case.
function updateActiveRow(newIndex) {
  const list = document.getElementById("track-list");
  const prevActive = list.querySelector("li.active");
  if (prevActive) prevActive.classList.remove("active");
  const newActive = list.querySelector(`li[data-index="${newIndex}"]`);
  if (newActive) newActive.classList.add("active");
}

function clearAlbumFilter() {
  albumFilter = null;
  scheduleTrackListRender();
}

/// Called when the carousel's centered album is selected. Filters the
/// track list below it to just that album — the "expand into tracklist"
/// interaction from doc §31. Uses the View Transitions API for a smooth
/// morph when the browser supports it (progressive enhancement; a plain
/// instant swap otherwise). Untested against WebKitGTK's actual support
/// for this API — falls back cleanly either way.
function selectAlbumFromCarousel(album) {
  const apply = () => {
    albumFilter = album.name;
    scheduleTrackListRender();
  };
  if (document.startViewTransition) {
    document.startViewTransition(apply);
  } else {
    apply();
  }
}

function renderTrackList() {
  const list = document.getElementById("track-list");
  list.innerHTML = "";

  const chip = document.getElementById("album-filter-chip");
  if (chip) chip.style.display = albumFilter ? "" : "none";
  if (chip && albumFilter) {
    chip.querySelector(".label").textContent = albumFilter;
  }

  const query = searchQuery.trim().toLowerCase();
  if (query) {
    // Flat filtered view while searching — easier to scan matches than
    // hunting through (possibly collapsed) folder groups for them.
    const ul = document.createElement("ul");
    for (const { track, index, text } of libraryIndex.searchable) {
      if (!text.includes(query)) continue;
      ul.appendChild(makeTrackRow(track, index));
    }
    list.appendChild(ul);
    return;
  }

  const { folderNames, groups } = libraryIndex;

  if (albumFilter) {
    // Carousel selection — show just that album's tracks, no headings.
    const ul = document.createElement("ul");
    ul.className = "folder-items";
    for (const { track, index } of groups.get(albumFilter) || []) {
      ul.appendChild(makeTrackRow(track, index));
    }
    list.appendChild(ul);
    return;
  }

  const singles = groups.get(null) || [];

  const renderGroup = (heading, items) => {
    const ul = document.createElement("ul");
    ul.className = "folder-items";
    for (const { track, index } of items) {
      ul.appendChild(makeTrackRow(track, index));
    }

    if (heading) {
      const h = document.createElement("h4");
      h.className = "folder-heading";
      h.textContent = heading;
      h.addEventListener("click", () => {
        h.classList.toggle("collapsed");
        ul.classList.toggle("collapsed");
      });
      list.appendChild(h);
    }
    list.appendChild(ul);
  };

  for (const folder of folderNames) {
    renderGroup(folder, groups.get(folder));
  }
  if (singles.length > 0) {
    renderGroup(folderNames.length > 0 ? "Singles" : null, singles);
  }
}

/// Manual track switch (click, prev/next button) — an immediate load, not
/// gapless. Gapless only happens automatically near the end of a track,
/// driven entirely by the backend; see handleTrackChanged below.
async function playTrackAt(index) {
  if (index < 0 || index >= tracks.length) return;
  currentIndex = index;
  const track = tracks[index];

  document.getElementById("title").textContent = track.title;
  document.getElementById("artist").textContent = track.artist;
  currentDuration = track.duration_secs || 0;
  document.getElementById("seek").max = currentDuration;

  // Fire playback immediately — don't gate audio start on album art
  // extraction, which can take a real moment for a large embedded cover
  // (lofty re-parses the file, then it gets base64-encoded). This was
  // adding straight to the perceived "time to start playing" on top of
  // decode time.
  invoke("load_and_play", { path: track.path }).catch((err) =>
    setStatus(`Playback failed: ${err}`)
  );
  document.getElementById("play-pause").textContent = "⏸";
  updateActiveRow(index);
  queueUpcoming();

  if (track.has_art) {
    const art = await cachedAlbumArt(track.path);
    if (art) {
      document.getElementById("art-blur").src = art;
      document.getElementById("art-sharp").src = art;
    }
  } else {
    document.getElementById("art-blur").src = "";
    document.getElementById("art-sharp").src = "";
  }
}

/// Tells the backend to start decoding the track after the current one, so
/// it's ready for a gapless handoff the instant the engine needs it.
function queueUpcoming() {
  const next = tracks[currentIndex + 1];
  if (next) {
    invoke("queue_next", { path: next.path }).catch(() => {});
  }
}

/// Backend emits this when a gapless handoff completes on its own — i.e.
/// "now playing" changed without the frontend asking for it. Sync the UI
/// to match, then queue up whatever comes after *that* to keep the chain
/// going.
async function handleTrackChanged(path) {
  const index = libraryIndex.pathToIndex.get(path) ?? -1;
  if (index === -1) return;
  currentIndex = index;
  const track = tracks[index];

  document.getElementById("title").textContent = track.title;
  currentDuration = track.duration_secs || 0;
  document.getElementById("artist").textContent = track.artist;
  updateActiveRow(index);
  queueUpcoming();

  if (track.has_art) {
    const art = await cachedAlbumArt(track.path);
    if (art) {
      document.getElementById("art-blur").src = art;
      document.getElementById("art-sharp").src = art;
    }
  }
}

function wireTransport() {
  document.getElementById("play-pause").addEventListener("click", async () => {
    await invoke("toggle_pause");
    const btn = document.getElementById("play-pause");
    btn.textContent = btn.textContent === "⏵" ? "⏸" : "⏵";
  });

  document.getElementById("prev").addEventListener("click", () => {
    if (tracks.length === 0) return;
    const prevIndex = (currentIndex - 1 + tracks.length) % tracks.length;
    playTrackAt(prevIndex);
  });

  document.getElementById("next").addEventListener("click", () => {
    if (tracks.length === 0) return;
    const nextIndex = (currentIndex + 1) % tracks.length;
    playTrackAt(nextIndex);
  });

  const seek = document.getElementById("seek");
  seek.addEventListener("input", () => {
    seeking = true;
    document.getElementById("time-current").textContent = formatTime(Number(seek.value));
  });
  seek.addEventListener("change", (e) => {
    invoke("seek", { seconds: Number(e.target.value) });
    seeking = false;
  });

  document.getElementById("folder-picker").addEventListener("click", openFolder);

  document.getElementById("library-search").addEventListener("input", (e) => {
    searchQuery = e.target.value;
    clearTimeout(searchRenderTimer);
    searchRenderTimer = setTimeout(scheduleTrackListRender, 80);
  });

  document.getElementById("library-toggle").addEventListener("click", () => {
    document.getElementById("library-panel").classList.toggle("hidden");
  });

  document.getElementById("album-filter-clear").addEventListener("click", clearAlbumFilter);
}

setStatus("Ethereal Player loaded");
wireTransport();
const carousel = initCarousel(document.getElementById("album-carousel"), selectAlbumFromCarousel);
initParallax();
initStarfield(() => bands, () => currentBigHit);
initBeatPulse(() => bands.bass, () => currentBigHit);
initOilRing(() => bands, () => currentBigHit);
initAlbumImpact(() => bands, () => currentBigHit);
initEdgeEffects(() => bands, () => currentBigHit);
pollBands();
pollPosition();
pollFidelity();
listen("track-changed", (event) => handleTrackChanged(event.payload));
listen("audio-error", (event) => setStatus(event.payload));
autoDetectLibrary();
