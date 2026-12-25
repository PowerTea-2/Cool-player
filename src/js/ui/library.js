// Library: folder scan, album grouping, play order, the drawer's list and
// album wheel. Rows are built only when data or filters change; switching
// tracks just moves the .active class.

import { invoke } from "../bridge.js";
import { mobile } from "../platform.js";
import { prefs } from "../prefs.js";
import { el, fmtTime } from "./format.js";
import { createWheel } from "./wheel.js";

const artCache = new Map(); // path -> Promise<dataUri|null>

export function getArt(path) {
  if (!path) return Promise.resolve(null);
  if (!artCache.has(path)) artCache.set(path, invoke("get_album_art", { path }).catch(() => null));
  return artCache.get(path);
}

const norm = (p) => p.replace(/\\/g, "/");
const dirOf = (p) => norm(p).replace(/\/[^/]*$/, "");
const baseName = (p) => norm(p).split("/").pop();

export function createLibrary({ onPlay, onReload, toast }) {
  const listEl = document.getElementById("track-list");
  const statusEl = document.getElementById("library-status");
  const searchEl = document.getElementById("library-search");
  const filterEl = document.getElementById("album-filter");
  const filterName = document.getElementById("album-filter-name");

  let root = "";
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
    loadArt: (album) => getArt(album.artPath),
  });

  function setStatus(msg) {
    statusEl.textContent = msg;
  }

  function index() {
    const groups = new Map();
    tracks.forEach((t, i) => {
      // One album per folder. Files put straight into a phone's music
      // folder have no album folder, so there their tags decide.
      const dir = dirOf(t.path);
      const key = mobile && dir === norm(root) ? `${dir}/${t.album}` : dir;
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
        name: tagged ? first.album : baseName(key) || "Loose tracks",
        artist,
        items,
        artPath: withArt !== undefined ? tracks[withArt].path : null,
      };
    });
    albums.sort((a, b) => a.artist.localeCompare(b.artist) || a.name.localeCompare(b.name));
    order = albums.flatMap((a) => a.items);
    pathToIndex = new Map(tracks.map((t, i) => [t.path, i]));
    if (mobile) shareOrder();
  }

  // The engine keeps the play order on a phone: this page sleeps while the
  // screen is locked.
  function shareOrder() {
    const queue = albums.flatMap((a) =>
      a.items.map((i) => {
        const { path, title, artist, album } = tracks[i];
        return { path, title, artist, album: album === "Unknown Album" ? a.name : album, art_path: a.artPath };
      })
    );
    invoke("set_queue", { tracks: queue }).catch(() => {});
  }

  function render() {
    listEl.replaceChildren();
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

      const thumb = el("img", { class: "album-thumb", alt: "" });
      if (album.artPath) {
        thumb.dataset.art = album.artPath;
        thumbObserver.observe(thumb);
      }
      const group = el("section", { class: "album-group" });
      const head = el(
        "button",
        { class: "album-head", "aria-expanded": "true" },
        thumb,
        el("div", {}, el("div", { class: "album-name", text: album.name }), el("div", { class: "album-artist", text: album.artist })),
        el("span", { class: "album-count", text: `${album.items.length} ${album.items.length === 1 ? "track" : "tracks"}` })
      );
      head.addEventListener("click", () => {
        const collapsed = group.classList.toggle("collapsed");
        head.setAttribute("aria-expanded", String(!collapsed));
      });
      const list = el("div", { class: "album-tracks", role: "list" });
      matches.forEach((i) => list.append(row(i, album.items.indexOf(i) + 1)));
      group.append(head, list);
      frag.append(group);
    }
    listEl.append(frag);
    if (!tracks.length) return;
    if (!shown) setStatus(q ? `No tracks match “${query.trim()}”.` : "This album is empty.");
    else setStatus(`${tracks.length} tracks in ${albums.length} ${albums.length === 1 ? "folder" : "folders"}`);
  }

  function row(i, number) {
    const t = tracks[i];
    const b = el(
      "button",
      { class: "track" + (i === current ? " active" : ""), role: "listitem", "data-index": i },
      el("span", { class: "track-no", text: String(number) }),
      el("span", { class: "eq", "aria-hidden": "true" }, el("i"), el("i"), el("i")),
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
        getArt(e.target.dataset.art).then((uri) => uri && (e.target.src = uri));
      }
    },
    { root: listEl, rootMargin: "200px" }
  );

  function setAlbumFilter(key) {
    const apply = () => {
      albumFilter = key;
      render();
      listEl.scrollTop = 0;
    };
    if (document.startViewTransition) document.startViewTransition(apply);
    else apply();
  }

  searchEl.addEventListener("input", () => {
    query = searchEl.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(render, 90);
  });
  document.getElementById("album-filter-clear").addEventListener("click", () => setAlbumFilter(null));

  async function load(path) {
    setStatus(mobile ? "Reading your music…" : `Scanning ${path}…`);
    root = path;
    try {
      tracks = await invoke("scan_folder", { path });
    } catch (err) {
      setStatus(`Couldn't scan ${path}: ${err}`);
      return false;
    }
    prefs.lastFolder = path;
    current = -1;
    albumFilter = null;
    index();
    render();
    wheel.setAlbums(albums);
    if (!tracks.length) {
      setStatus(
        mobile
          ? "No music yet. Tap Add music, or open the Files app and copy albums to On My iPhone, Ethereal."
          : `No playable files in ${path}. Choose a folder with FLAC, MP3, M4A, WAV or OGG files.`
      );
    }
    onReload?.();
    return true;
  }

  /** Phones: picks up files added since, here or in the Files app. */
  async function rescan() {
    if (!root) return;
    let found;
    try {
      found = await invoke("scan_folder", { path: root });
    } catch {
      return;
    }
    if (found.length === tracks.length && found.every((t) => pathToIndex.has(t.path))) return;
    await load(root);
  }

  async function importFiles() {
    try {
      const n = await invoke("import_files");
      if (n) toast(`Added ${n} ${n === 1 ? "track" : "tracks"}`);
      if (n) await rescan();
    } catch (err) {
      toast(`Couldn't add music: ${err}`);
    }
  }

  async function chooseFolder() {
    let folder;
    try {
      folder = await invoke("pick_folder");
    } catch (err) {
      toast(`Folder picker failed: ${err}`);
      return;
    }
    if (folder) await load(folder);
  }
  const addBtn = document.getElementById("choose-folder");
  if (mobile) addBtn.querySelector("span").textContent = "Add music";
  addBtn.addEventListener("click", mobile ? importFiles : chooseFolder);

  async function autoload() {
    if (prefs.lastFolder && (await load(prefs.lastFolder)) && tracks.length) return;
    try {
      const dir = await invoke("default_music_dir");
      if (dir) await load(dir);
      else setStatus("No music folder found. Choose one to get started.");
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
    rescan,
    chooseFolder,
    setCurrent,
    neighbor,
    albumOf,
    tick: () => wheel.tick(),
    get tracks() {
      return tracks;
    },
    indexOf: (path) => pathToIndex.get(path) ?? -1,
    activeRow: () => listEl.querySelector(".track.active"),
    focusSearch: () => searchEl.focus(),
  };
}
