// Search: finds music in online catalogues and shows where it is. What it
// gives is a link, to open in the browser or to copy; it brings nothing into
// the library.

import { invoke } from "../../bridge.js";
import { isPhone } from "../../phone.js";
import { el, fmtTime } from "../format.js";
import { createGlider, grow, shrink } from "../motion.js";

const SCOPES = [["songs", "Songs"], ["albums", "Albums"], ["artists", "Artists"]];
const KINDS = { song: "Song", video: "Video", album: "Album", artist: "Artist", recording: "Recording", playlist: "Playlist", channel: "Channel" };
const PAUSE_MS = 650; // after the last key, before anyone is asked
const FIRST = 5; // results per source before "Show all"

const icon = (id) => {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const u = document.createElementNS("http://www.w3.org/2000/svg", "use");
  u.setAttribute("href", `#${id}`);
  s.append(u);
  return s;
};

export function createSearch(room, { toast }) {
  const input = el("input", { type: "search", placeholder: "Song, artist or album", autocomplete: "off", spellcheck: "false", "aria-label": "Search online catalogues" });
  const field = el("label", { class: "search" }, icon("i-search"), input);
  const scopes = el("div", { class: "segmented", role: "radiogroup", "aria-label": "What to look for" });
  const results = el("div", { class: "discover-scroll", "aria-live": "polite", "aria-busy": "false" });
  room.append(field, el("div", { class: "discover-bar" }, scopes), results);

  let scope = "songs";
  let sources = null;
  let asked = ""; // what the results on screen answer
  let turn = 0; // answers to an earlier question are dropped
  let timer = 0;

  for (const [id, name] of SCOPES) {
    const b = el("button", { role: "radio", "aria-checked": String(id === scope), text: name });
    b.addEventListener("click", () => {
      if (scope === id) return;
      scope = id;
      for (const o of scopes.querySelectorAll("button")) o.setAttribute("aria-checked", String(o === b));
      glide();
      go();
    });
    scopes.append(b);
  }
  const glide = createGlider(scopes, 'button[aria-checked="true"]');

  input.addEventListener("input", () => {
    clearTimeout(timer);
    if (input.value.trim().length < 2) {
      if (!input.value.trim()) welcome();
      return;
    }
    timer = setTimeout(go, PAUSE_MS);
  });
  input.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    clearTimeout(timer);
    go();
    if (isPhone) input.blur(); // puts the keyboard away
  });

  function message(title, text, action, onAction) {
    const b = action ? el("button", { class: "ghost-btn", text: action, onclick: onAction }) : null;
    results.replaceChildren(el("div", { class: "empty" }, el("div", { class: "empty-disc", "aria-hidden": "true" }), el("strong", { text: title }), el("p", { text }), b));
  }
  function welcome() {
    turn++;
    asked = "";
    results.setAttribute("aria-busy", "false");
    message("Find music online", "Looks in public catalogues and archives, and gives you the link. What you type is sent to them.");
  }

  async function go() {
    const words = input.value.trim().replace(/\s+/g, " ");
    if (!words || asked === `${scope}\n${words}`) return;
    asked = `${scope}\n${words}`;
    const mine = ++turn;
    try {
      sources ??= await invoke("search_sources");
    } catch (err) {
      asked = "";
      return message("Search couldn't start", String(err), "Try again", go);
    }
    if (mine !== turn) return;
    results.setAttribute("aria-busy", "true");
    results.scrollTop = 0;
    const blocks = sources.map((s) => sourceBlock(s, scope, words, () => mine === turn));
    results.replaceChildren(...blocks.map((b) => b.node));
    const counts = await Promise.all(blocks.map((b) => b.ask()));
    if (mine !== turn) return;
    results.setAttribute("aria-busy", "false");
    if (counts.every((n) => n === 0)) message("Nothing found", `No source has anything for “${words}”. Try fewer words, or another spelling.`);
  }

  /** One source's part of the results, filled in whenever it answers. */
  function sourceBlock(source, forScope, words, current) {
    const count = el("span", { class: "source-count" });
    const body = el("div", { class: "source-body" });
    const node = el("section", { class: "source", "aria-label": source.name }, el("header", { class: "source-head" }, el("h3", { text: source.name }), el("span", { class: "source-nature", text: source.nature }), count), body);

    /** How many it found; null when it didn't answer. */
    async function ask() {
      body.replaceChildren(el("div", { class: "skeleton", "aria-hidden": "true" }, ...[0, 1, 2].map((i) => el("div", { class: "skeleton-row head", style: `--i:${i}` }, el("i"), el("b"), el("em")))));
      let hits;
      try {
        hits = await invoke("search_music", { source: source.id, scope: forScope, query: words });
      } catch (err) {
        if (current()) {
          const again = err?.retry === false ? null : el("button", { class: "ghost-btn small", text: "Try again", onclick: ask });
          body.replaceChildren(el("div", { class: "source-note" }, el("span", { text: err?.message ?? String(err) }), again));
        }
        return null;
      }
      if (!current()) return null;
      count.textContent = hits.length ? String(hits.length) : "";
      if (!hits.length) body.replaceChildren(el("div", { class: "source-note", text: "Nothing here." }));
      else {
        const rows = (list) => list.map((h) => row(h, source));
        body.replaceChildren(...rows(hits.slice(0, FIRST)));
        if (hits.length > FIRST) {
          const more = el("button", { class: "ghost-btn small source-more", text: `Show all ${hits.length}` });
          more.addEventListener("click", () => {
            const rest = rows(hits.slice(FIRST));
            more.replaceWith(...rest);
            rest[0].querySelector("button").focus({ preventScroll: true });
          });
          body.append(more);
        }
      }
      return hits.length;
    }
    return { node, ask };
  }

  function art(hit) {
    const frame = el("span", { class: `hit-art${hit.kind === "artist" ? " round" : ""}`, "aria-hidden": "true" });
    if (hit.artwork) {
      const img = el("img", { src: hit.artwork, alt: "", loading: "lazy", decoding: "async", referrerpolicy: "no-referrer" });
      img.addEventListener("error", () => img.remove());
      frame.append(img);
    }
    return frame;
  }
  const tag = (t) => el("span", { class: `hit-tag${t.stated ? "" : " read"}`, title: t.stated ? "Stated by the source" : "Read from the title", text: t.label });

  function row(hit, source) {
    const by = [hit.artist ?? hit.uploader, hit.album !== hit.title ? hit.album : null, hit.year].filter(Boolean).join(" · ") || hit.note || KINDS[hit.kind];
    const head = el(
      "button",
      { class: "hit-row", "aria-expanded": "false" },
      art(hit),
      el("span", { class: "hit-text" },
        el("span", { class: "hit-title" }, el("span", { class: "hit-name", text: hit.title }), ...hit.tags.map(tag)),
        el("span", { class: "hit-by", text: by })),
      el("span", { class: "track-dur", text: hit.duration_secs ? fmtTime(hit.duration_secs) : "" }),
      el("span", { class: "chevron", "aria-hidden": "true" })
    );
    const node = el("article", { class: "hit" }, head);
    let more = null;
    head.addEventListener("click", () => {
      const open = node.classList.toggle("open");
      head.setAttribute("aria-expanded", String(open));
      if (open) {
        node.append((more ??= details(hit, source)));
        grow(more);
      } else shrink(more);
    });
    return node;
  }

  /** Everything the source said, and what can be done with it. */
  function details(hit, source) {
    const facts = [
      ["Kind", KINDS[hit.kind]],
      ["Artist", hit.artist],
      ["Uploaded by", hit.uploader],
      ["Album", hit.album],
      ["Released", hit.year],
      ["Length", hit.duration_secs && fmtTime(hit.duration_secs)],
      ["Version", hit.tags.map((t) => (t.stated ? t.label : `${t.label} (from the title)`)).join(", ")],
      ["Details", hit.note],
    ].filter(([, v]) => v);
    const names = [hit.artist, hit.title].filter(Boolean).join(" - ");
    const copy = (text, done) => invoke("copy_text", { text }).then(() => toast(done), (err) => toast(`Couldn't copy: ${err}`));
    return el(
      "div",
      { class: "hit-more" },
      el("dl", {}, ...facts.flatMap(([k, v]) => [el("dt", { text: k }), el("dd", { text: v })])),
      el("p", { class: "hit-url", text: hit.url }),
      el("div", { class: "hit-actions" },
        el("button", { class: "ghost-btn small solid", text: `Open in ${source.name}`, onclick: () => invoke("open_link", { url: hit.url }).catch((err) => toast(`Couldn't open the browser: ${err}`)) }),
        el("button", { class: "ghost-btn small", text: "Copy link", onclick: () => copy(hit.url, "Link copied") }),
        el("button", { class: "ghost-btn small", text: hit.artist ? "Copy artist and title" : "Copy title", onclick: () => copy(names, `Copied “${names}”`) }))
    );
  }

  welcome();
  return { focus: () => input.focus() };
}
