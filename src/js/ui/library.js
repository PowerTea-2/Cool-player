// Library: folder scan, album grouping, play order, the drawer's list and
// album wheel. Rows are built only when data or filters change; switching
// tracks just moves the .active class.

import { invoke } from "../bridge.js";
import { isPhone } from "../phone.js";
import { prefs } from "../prefs.js";
import { el, fmtTime } from "./format.js";
import { createWheel } from "./wheel.js";
import { audio } from "../audioState.js";
import { reducedMotion } from "./motion.js";

const artCache = new Map(); // size and path -> Promise<dataUri|null>
const ART_KEPT = isPhone ? 160 : Infinity;

/**
 * The cover in a track's file. `size` is the least it needs to measure;
 * phones scale it down to that, desktops get it as stored.
 */
export function getArt(path, size = 512) {
  if (!path) return Promise.resolve(null);
  const key = isPhone ? `${size}:${path}` : path;
  const kept = artCache.get(key) ?? invoke("get_album_art", { path, size }).catch(() => null);
  // Back in at the end: the first ones out are those not asked for lately.
  artCache.delete(key);
  artCache.set(key, kept);
  if (artCache.size > ART_KEPT) artCache.delete(artCache.keys().next().value);
  return kept;
}

const norm = (p) => p.replace(/\\/g, "/");
const dirOf = (p) => norm(p).replace(/\/[^/]*$/, "");
const baseName = (p) => norm(p).split("/").pop();

export function createLibrary({ onPlay, onOrder, toast }) {
  const listEl = document.getElementById("track-list");
  const statusEl = document.getElementById("library-status");
  const searchEl = document.getElementById("library-search");
  const countEl = document.getElementById("search-count");
  const filterEl = document.getElementById("album-filter");
  const filterName = document.getElementById("album-filter-name");

  let tracks = [];
  let albums = []; // { key, name, artist, items: [index], artPath }
  let order = []; // play order (indices), grouped by album
  let pathToIndex = new Map();
  let query = "";
  let albumFilter = null;
  let current = -1;
  let searchTimer = 0;

  const wheel = createWheel(document.getElementById("album-wheel"), {
    onSelect: (album) => setAlbumFilter(album.key),
    loadArt: (album) => getArt(album.artPath, 256),
  });

  function setStatus(msg) {
    statusEl.textContent = msg;
  }

  function index() {
    const groups = new Map();
    tracks.forEach((t, i) => {
      // A phone's music is often one folder of downloads, so there the
      // album's name tells records apart as well.
      const key = isPhone ? `${dirOf(t.path)}\n${t.album}` : dirOf(t.path);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(i);
    });
    albums = [...groups.entries()].map(([key, items]) => {
      items.sort((a, b) => baseName(tracks[a].path).localeCompare(baseName(tracks[b].path), undefined, { numeric: true }));
      const first = tracks[items[0]];
      const tagged = first.album && first.album !== "Unknown Album";
      const artists = new Map();
      for (const i of items) artists.set(tracks[i].artist, (artists.get(tracks[i].artist) || 0) + 1);
      const artist = [...artists.entries()].sort((a, b) => b[1] - a[1])[0][0];
      const withArt = items.find((i) => tracks[i].has_art);
      return {
        key,
        name: tagged ? first.album : baseName(dirOf(first.path)) || "Loose tracks",
        artist,
        items,
        artPath: withArt !== undefined ? tracks[withArt].path : null,
      };
    });
    albums.sort((a, b) => a.artist.localeCompare(b.artist) || a.name.localeCompare(b.name));
    order = albums.flatMap((a) => a.items);
    pathToIndex = new Map(tracks.map((t, i) => [t.path, i]));
    onOrder(order.map((i) => tracks[i].path));
  }

  /** What the list shows when it has no rows, with the way out of it. */
  function empty(title, text, action, onAction) {
    const b = action ? el("button", { class: "ghost-btn", text: action }) : null;
    b?.addEventListener("click", onAction);
    listEl.replaceChildren(
      el("div", { class: "empty" },
        el("div", { class: "empty-disc", "aria-hidden": "true" }),
        el("strong", { text: title }),
        el("p", { text }),
        b)
    );
  }
  function skeleton() {
    const rows = Array.from({ length: 9 }, (_, i) => el("div", { class: `skeleton-row${i % 5 ? "" : " head"}`, style: `--i:${i}` }, el("i"), el("b"), el("em")));
    listEl.replaceChildren(el("div", { class: "skeleton", "aria-hidden": "true" }, ...rows));
  }

  function render() {
    listEl.replaceChildren();
    listEl.classList.toggle("searching", Boolean(query.trim()));
    filterEl.hidden = !albumFilter;
    if (albumFilter) filterName.textContent = albums.find((a) => a.key === albumFilter)?.name ?? "";

    const q = query.trim().toLowerCase();
    const frag = document.createDocumentFragment();
    let shown = 0;

    for (const album of albums) {
      if (albumFilter && album.key !== albumFilter) continue;
      const matches = q
        ? album.items.filter((i) => {
            const t = tracks[i];
            return `${t.title} ${t.artist} ${t.album}`.toLowerCase().includes(q);
          })
        : album.items;
      if (!matches.length) continue;
      shown += matches.length;

      const thumb = el("span", { class: "album-thumb" });
      if (album.artPath) {
        thumb.dataset.art = album.artPath;
        thumbObserver.observe(thumb);
      }
      const group = el("section", { class: "album-group" });
      const head = el(
        "button",
        { class: "album-head", "aria-expanded": "true" },
        thumb,
        el("div", { style: "min-width:0" }, el("div", { class: "album-name", text: album.name }), el("div", { class: "album-artist", text: album.artist })),
        el("span", { class: "album-count", text: `${album.items.length} ${album.items.length === 1 ? "track" : "tracks"}` }),
        el("span", { class: "chevron", "aria-hidden": "true" })
      );
      head.addEventListener("click", () => {
        const collapsed = group.classList.toggle("collapsed");
        head.setAttribute("aria-expanded", String(!collapsed));
        // Folded rows leave the tab order as well as the screen.
        list.inert = collapsed;
      });
      const list = el("div", { class: "album-tracks", role: "list" });
      matches.forEach((i) => list.append(row(i, album.items.indexOf(i) + 1)));
      group.append(head, el("div", { class: "album-fold" }, list));
      frag.append(group);
    }
    listEl.append(frag);
    countEl.textContent = q ? String(shown) : "";
    if (!tracks.length) return;
    if (!shown && q) {
      empty("No matches", `Nothing here is called “${query.trim()}”.`, "Clear search", () => {
        searchEl.value = query = "";
        render();
        searchEl.focus();
      });
    }
    if (!shown) setStatus(q ? `No tracks match “${query.trim()}”.` : "This album is empty.");
    else setStatus(`${tracks.length} tracks in ${albums.length} ${isPhone ? "album" : "folder"}${albums.length === 1 ? "" : "s"}`);
  }

  function row(i, number) {
    const t = tracks[i];
    const b = el(
      "button",
      { class: "track" + (i === current ? " active" : ""), role: "listitem", "data-index": i },
      el("span", { class: "track-no", text: String(number) }),
      el("span", { class: "eq", "aria-hidden": "true" }, el("i"), el("i"), el("i")),
      el("span", { class: "track-go", "aria-hidden": "true" }),
      el("div", { style: "min-width:0" }, el("div", { class: "track-name", text: t.title }), el("div", { class: "track-by", text: t.artist })),
      el("span", { class: "track-dur", text: fmtTime(t.duration_secs) })
    );
    b.addEventListener("click", () => onPlay(i));
    return b;
  }

  const thumbObserver = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        thumbObserver.unobserve(e.target);
        getArt(e.target.dataset.art, 128).then((uri) => uri && e.target.replaceChildren(el("img", { src: uri, alt: "" })));
      }
    },
    { root: listEl, rootMargin: "200px" }
  );

  function setAlbumFilter(key) {
    const apply = () => {
      albumFilter = key;
      render();
      listEl.scrollTop = 0;
      // The list alone moves: a view transition would freeze the
      // visualizer behind it for as long as it runs.
      if (!reducedMotion()) listEl.animate?.([{ opacity: 0, transform: "translateY(14px)" }, { opacity: 1, transform: "none" }], { duration: 420, easing: "cubic-bezier(0.16, 0.9, 0.3, 1)" });
    };
    apply();
  }

  searchEl.addEventListener("input", () => {
    query = searchEl.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(render, 90);
  });
  document.getElementById("album-filter-clear").addEventListener("click", () => setAlbumFilter(null));

  async function load(path) {
    setStatus(`Scanning ${path}…`);
    statusEl.classList.add("busy");
    skeleton();
    try {
      tracks = await invoke("scan_folder", { path });
    } catch (err) {
      setStatus(`Couldn't scan ${path}: ${err}`);
      empty("Couldn't read that folder", String(err), "Choose another", chooseFolder);
      return false;
    } finally {
      statusEl.classList.remove("busy");
    }
    prefs.lastFolder = path;
    fill();
    if (!tracks.length) {
      setStatus(`No playable files in ${path}.`);
      empty("No music in this folder", "Choose one with FLAC, WAV, ALAC or AAC (.m4a), MP3 or Ogg Vorbis files.", "Choose a folder", chooseFolder);
    }
    return true;
  }

  function fill() {
    current = -1;
    albumFilter = null;
    index();
    render();
    wheel.setAlbums(albums);
  }

  /** The phone's own list of its music; `ask` may put up its permission dialog. */
  async function loadPhone(ask) {
    setStatus("Reading this phone's music…");
    statusEl.classList.add("busy");
    if (!tracks.length) skeleton();
    let list;
    try {
      list = await invoke("music_library", { ask });
    } catch (err) {
      setStatus("");
      empty("Couldn't read this phone's music", String(err), "Try again", () => loadPhone(true));
      return;
    } finally {
      statusEl.classList.remove("busy");
    }
    if (!list) {
      setStatus("");
      empty("Your music, on this phone", "The player needs to be allowed to read your audio files. They stay on the phone.", "Allow access", () => loadPhone(true));
      return;
    }
    const playing = tracks[current]?.path;
    tracks = list;
    fill();
    if (pathToIndex.has(playing)) setCurrent(pathToIndex.get(playing));
    if (!tracks.length) {
      setStatus("");
      empty("No music on this phone yet", "Copy over FLAC, WAV, ALAC or AAC (.m4a), MP3 or Ogg Vorbis files, then look again.", "Look again", () => loadPhone(true));
    }
  }

  async function chooseFolder() {
    if (isPhone) return loadPhone(true);
    let folder;
    try {
      folder = await invoke("pick_folder");
    } catch (err) {
      toast(`Folder picker failed: ${err}`);
      return;
    }
    if (folder) await load(folder);
  }
  document.getElementById("choose-folder").addEventListener("click", chooseFolder);

  async function autoload() {
    if (isPhone) return loadPhone(false);
    if (prefs.lastFolder && (await load(prefs.lastFolder)) && tracks.length) return;
    try {
      const dir = await invoke("default_music_dir");
      if (dir) await load(dir);
      else {
        setStatus("");
        empty("No library yet", "Point the player at the folder your music is in.", "Choose a folder", chooseFolder);
      }
    } catch (err) {
      setStatus(`Couldn't find your music folder: ${err}`);
    }
  }

  function setCurrent(i) {
    listEl.querySelector(".track.active")?.classList.remove("active");
    current = i;
    const r = listEl.querySelector(`.track[data-index="${i}"]`);
    if (r) r.classList.add("active");
    const album = albums.findIndex((a) => a.items.includes(i));
    if (album >= 0) wheel.scrollTo(album);
  }

  /** Moves the wheel, and draws the active row's progress line. */
  let shownProgress = "";
  function tick() {
    wheel.tick();
    const p = audio.duration ? (audio.position / audio.duration).toFixed(3) : "0";
    if (p === shownProgress) return;
    shownProgress = p;
    listEl.querySelector(".track.active")?.style.setProperty("--progress", p);
  }

  /** Track index `step` positions away from `i` in album play order. */
  function neighbor(i, step) {
    if (!order.length) return -1;
    const pos = order.indexOf(i);
    if (pos < 0) return order[0];
    const next = pos + step;
    if (next < 0 || next >= order.length) return step > 0 ? -1 : order[0];
    return order[next];
  }

  function albumOf(i) {
    return albums.find((a) => a.items.includes(i));
  }

  return {
    load,
    autoload,
    chooseFolder,
    setCurrent,
    neighbor,
    albumOf,
    tick,
    get tracks() {
      return tracks;
    },
    indexOf: (path) => pathToIndex.get(path) ?? -1,
    activeRow: () => listEl.querySelector(".track.active"),
    focusSearch: () => searchEl.focus(),
  };
}
