// Library: folder scan, album grouping, play order, the drawer's list and
// album wheel. Only the rows near the ones on screen exist: the rest of the
// list is held open by empty blocks of the right height (see `block`), so a
// collection of any size opens and scrolls like a small one.

import { invoke } from "../bridge.js";
import { isPhone } from "../phone.js";
import { prefs } from "../prefs.js";
import { el, fmtTime } from "./format.js";
import { createWheel } from "./wheel.js";
import { audio } from "../audioState.js";
import { grow, reducedMotion } from "./motion.js";

const artCache = new Map(); // size and path -> Promise<dataUri|null>
const ART_KEPT = isPhone ? 160 : 600;

/**
 * The cover in a track's file. `size` is the least it needs to measure; the
 * engine scales it down to about that, or sends it as stored for 0.
 */
export function getArt(path, size = isPhone ? 512 : 0) {
  if (!path) return Promise.resolve(null);
  const key = `${size}:${path}`;
  const kept = artCache.get(key) ?? invoke("get_album_art", { path, size }).catch(() => null);
  // Back in at the end: the first ones out are those not asked for lately.
  artCache.delete(key);
  artCache.set(key, kept);
  if (artCache.size > ART_KEPT) artCache.delete(artCache.keys().next().value);
  return kept;
}

const cut = (p) => Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
const dirOf = (p) => p.slice(0, Math.max(0, cut(p)));
const baseName = (p) => p.slice(cut(p) + 1);
// Made once: setting one up costs far more than comparing with it.
const byName = new Intl.Collator();
const byNumber = new Intl.Collator(undefined, { numeric: true });

// Rows in a block. An album up to this long is one block; a longer one, such
// as a folder of loose downloads, is split into several.
const BLOCK = 40;
const NEAR = "900px 0px"; // how far off screen rows are made ready
const COVERS_AT_ONCE = 3;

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
  // By track index: its album, its number there, its place in the order, and
  // the text a search looks through (made by the first search).
  let albumAt = new Int32Array(0);
  let numberAt = new Int32Array(0);
  let orderAt = new Int32Array(0);
  let haystack = null;
  const folded = new Set(); // keys of the albums folded away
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
    const names = tracks.map((t) => baseName(t.path));
    tracks.forEach((t, i) => {
      // A phone's music is often one folder of downloads, so there the
      // album's name tells records apart as well.
      const key = isPhone ? `${dirOf(t.path)}\n${t.album}` : dirOf(t.path);
      const group = groups.get(key);
      if (group) group.push(i);
      else groups.set(key, [i]);
    });
    albums = Array.from(groups, ([key, items]) => {
      items.sort((a, b) => byNumber.compare(names[a], names[b]));
      const first = tracks[items[0]];
      const tagged = first.album && first.album !== "Unknown Album";
      const artists = new Map();
      for (const i of items) artists.set(tracks[i].artist, (artists.get(tracks[i].artist) || 0) + 1);
      let artist = first.artist;
      for (const [name, n] of artists) if (n > artists.get(artist)) artist = name;
      const withArt = items.find((i) => tracks[i].has_art);
      return {
        key,
        name: tagged ? first.album : baseName(dirOf(first.path)) || "Loose tracks",
        artist,
        items,
        artPath: withArt !== undefined ? tracks[withArt].path : null,
      };
    });
    albums.sort((a, b) => byName.compare(a.artist, b.artist) || byName.compare(a.name, b.name));
    order = albums.flatMap((a) => a.items);
    albumAt = new Int32Array(tracks.length);
    numberAt = new Int32Array(tracks.length);
    orderAt = new Int32Array(tracks.length);
    albums.forEach((a, n) => a.items.forEach((i, k) => ((albumAt[i] = n), (numberAt[i] = k + 1))));
    order.forEach((i, k) => (orderAt[i] = k));
    pathToIndex = new Map(tracks.map((t, i) => [t.path, i]));
    haystack = null;
    onOrder(order.map((i) => tracks[i].path));
  }

  /** What the list shows when it has no rows, with the way out of it. */
  function empty(title, text, action, onAction) {
    const b = action ? el("button", { class: "ghost-btn", text: action }) : null;
    b?.addEventListener("click", onAction);
    clearList();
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
    clearList();
    listEl.replaceChildren(el("div", { class: "skeleton", "aria-hidden": "true" }, ...rows));
  }

  // -------------------------------------------------------------- blocks
  // What the list is made of. A block is a node that holds its rows only
  // while it's near the screen, and its height always.
  let blocks = new Map(); // node -> { items, build, full }
  let head = isPhone ? 68 : 56; // heights, px: an album's heading
  let line = isPhone ? 56 : 44; // and a row; both measured once there are some

  const nearby = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        const b = blocks.get(e.target);
        if (!b) continue;
        if (e.isIntersecting) fillBlock(e.target, b);
        else if (b.full) {
          // A block with the keyboard's focus in it stays.
          if (e.target.contains(document.activeElement)) continue;
          b.full = false;
          e.target.style.height = `${e.boundingClientRect.height}px`;
          if (activeNode && e.target.contains(activeNode)) activeNode = null;
          e.target.replaceChildren();
        }
      }
    },
    { root: listEl, rootMargin: NEAR }
  );

  function block(node, items, height, build) {
    node.style.height = `${height}px`;
    blocks.set(node, { items, build, full: false });
    return node;
  }
  function fillBlock(node, b) {
    if (b.full) return;
    b.full = true;
    node.append(...b.build());
    node.style.height = "";
  }
  function clearList() {
    nearby.disconnect();
    thumbObserver.disconnect();
    covers.length = 0;
    blocks = new Map();
    activeNode = null;
  }

  function heading(album) {
    const thumb = el("span", { class: "album-thumb" });
    if (album.artPath) {
      thumb.dataset.art = album.artPath;
      thumbObserver.observe(thumb);
    }
    return el(
      "button",
      { class: "album-head", "aria-expanded": String(!folded.has(album.key)) },
      thumb,
      el("div", { style: "min-width:0" }, el("div", { class: "album-name", text: album.name }), el("div", { class: "album-artist", text: album.artist })),
      el("span", { class: "album-count", text: `${album.items.length} ${album.items.length === 1 ? "track" : "tracks"}` }),
      el("span", { class: "chevron", "aria-hidden": "true" })
    );
  }

  function group(album, matches) {
    const shut = folded.has(album.key);
    const node = el("section", { class: `album-group${shut ? " collapsed" : ""}` });
    node.dataset.album = album.key;
    const fold = (...children) => {
      const list = el("div", { class: "album-tracks", role: "list" }, ...children);
      list.inert = folded.has(album.key); // folded rows leave the tab order as well as the screen
      return el("div", { class: "album-fold" }, list);
    };
    if (matches.length <= BLOCK) return block(node, matches, head + (shut ? 0 : matches.length * line), () => [heading(album), fold(...matches.map(row))]);
    const parts = [];
    for (let k = 0; k < matches.length; k += BLOCK) {
      const part = matches.slice(k, k + BLOCK);
      parts.push(block(el("div", { role: "presentation" }), part, part.length * line, () => part.map(row)));
    }
    node.append(heading(album), fold(...parts));
    return node;
  }

  function render() {
    clearList();
    listEl.replaceChildren();
    listEl.classList.toggle("searching", Boolean(query.trim()));
    const appears = filterEl.hidden && albumFilter;
    filterEl.hidden = !albumFilter;
    if (appears) grow(filterEl);
    if (albumFilter) filterName.textContent = albums.find((a) => a.key === albumFilter)?.name ?? "";

    const q = query.trim().toLowerCase();
    if (q) haystack ??= tracks.map((t) => `${t.title} ${t.artist} ${t.album}`.toLowerCase());
    const frag = document.createDocumentFragment();
    let shown = 0;
    for (const album of albums) {
      if (albumFilter && album.key !== albumFilter) continue;
      const matches = q ? album.items.filter((i) => haystack[i].includes(q)) : album.items;
      if (!matches.length) continue;
      shown += matches.length;
      frag.append(group(album, matches));
    }
    listEl.append(frag);
    // The first screenful at once; the observer sees to the rest.
    let room = window.innerHeight;
    for (const [node, b] of blocks) {
      if (room > 0) fillBlock(node, b);
      room -= head + b.items.length * line;
      nearby.observe(node);
    }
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

  /** Learns how tall headings and rows are, for the blocks still empty. */
  function measure() {
    const r = listEl.querySelector(".track")?.offsetHeight;
    const h = listEl.querySelector(".album-head")?.offsetHeight;
    if (!r || !h || (r === line && h === head)) return;
    for (const [node, b] of blocks) {
      if (b.full) continue;
      const own = node.dataset.album !== undefined;
      const rows = own && folded.has(node.dataset.album) ? 0 : b.items.length;
      node.style.height = `${(own ? h : 0) + rows * r}px`;
    }
    line = r;
    head = h;
  }

  let activeNode = null; // the current track's row, while it exists
  function row(i) {
    const t = tracks[i];
    const b = el(
      "button",
      { class: "track" + (i === current ? " active" : ""), role: "listitem", "data-index": i },
      el("span", { class: "track-no", text: String(numberAt[i]) }),
      el("span", { class: "eq", "aria-hidden": "true" }, el("i"), el("i"), el("i")),
      el("span", { class: "track-go", "aria-hidden": "true" }),
      el("div", { style: "min-width:0" }, el("div", { class: "track-name", text: t.title }), el("div", { class: "track-by", text: t.artist })),
      el("span", { class: "track-dur", text: fmtTime(t.duration_secs) })
    );
    if (i === current) {
      activeNode = b;
      b.style.setProperty("--progress", shownProgress || "0");
    }
    return b;
  }

  listEl.addEventListener("click", (e) => {
    const track = e.target.closest(".track");
    if (track) return onPlay(Number(track.dataset.index));
    const heading = e.target.closest(".album-head");
    if (!heading) return;
    const section = heading.parentElement;
    const shut = section.classList.toggle("collapsed");
    if (shut) folded.add(section.dataset.album);
    else folded.delete(section.dataset.album);
    heading.setAttribute("aria-expanded", String(!shut));
    section.querySelector(".album-tracks").inert = shut;
  });

  // Covers are read from the files a few at a time, the latest asked for
  // first, and not at all for rows a fling has already carried away.
  const covers = [];
  let reading = 0;
  function nextCover() {
    while (reading < COVERS_AT_ONCE && covers.length) {
      const thumb = covers.pop();
      if (!thumb.isConnected) continue;
      reading++;
      getArt(thumb.dataset.art, 128)
        .then((uri) => uri && thumb.isConnected && thumb.replaceChildren(el("img", { src: uri, alt: "", decoding: "async" })))
        .finally(() => {
          reading--;
          nextCover();
        });
    }
  }
  const thumbObserver = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        thumbObserver.unobserve(e.target);
        covers.push(e.target);
      }
      nextCover();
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
    folded.clear();
    index();
    render();
    wheel.setAlbums(albums);
  }

  /** Reads the folder again and leaves everything else as it was. */
  async function refresh() {
    const path = prefs.lastFolder;
    if (isPhone || !path) return;
    const list = await invoke("scan_folder", { path }).catch(() => null);
    if (!list || path !== prefs.lastFolder) return;
    const playing = tracks[current]?.path;
    const top = listEl.scrollTop;
    tracks = list;
    index();
    if (!albums.some((a) => a.key === albumFilter)) albumFilter = null;
    current = pathToIndex.get(playing) ?? -1;
    render();
    listEl.scrollTop = top;
    wheel.setAlbums(albums);
    if (current >= 0) wheel.scrollTo(albumAt[current]);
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
    activeNode?.classList.remove("active");
    current = i;
    activeNode = listEl.querySelector(`.track[data-index="${i}"]`);
    activeNode?.classList.add("active");
    if (albums.length) wheel.scrollTo(albumAt[i]);
  }

  /** Scrolls the list to the current track, making its row first if need be. */
  function showCurrent() {
    measure();
    if (current < 0) return;
    if (!activeNode) {
      for (const [node, b] of blocks) {
        if (!b.items.includes(current)) continue;
        fillBlock(node, b);
        break;
      }
    }
    activeNode?.scrollIntoView({ block: "center" });
  }

  /** Moves the wheel, and draws the active row's progress line. */
  let shownProgress = "";
  const drawer = document.getElementById("library");
  function tick() {
    // Out of sight, nothing here needs to move.
    if (!drawer.classList.contains("open")) return;
    wheel.tick();
    const p = audio.duration ? (audio.position / audio.duration).toFixed(3) : "0";
    if (p === shownProgress) return;
    shownProgress = p;
    activeNode?.style.setProperty("--progress", p);
  }

  /** The active row's little meter follows the sound. */
  function bars() {
    activeNode?.querySelectorAll(".eq i").forEach((b, i) => b.style.setProperty("--h", audio.playing ? audio.bands[i].toFixed(2) : "0.15"));
  }

  /** Track index `step` positions away from `i` in album play order. */
  function neighbor(i, step) {
    if (!order.length) return -1;
    if (i < 0) return order[0];
    const next = orderAt[i] + step;
    if (next < 0 || next >= order.length) return step > 0 ? -1 : order[0];
    return order[next];
  }

  return {
    load,
    autoload,
    refresh,
    chooseFolder,
    setCurrent,
    neighbor,
    albumOf: (i) => albums[albumAt[i]],
    tick,
    bars,
    showCurrent,
    get current() {
      return current;
    },
    get tracks() {
      return tracks;
    },
    indexOf: (path) => pathToIndex.get(path) ?? -1,
    focusSearch: () => searchEl.focus(),
  };
}
