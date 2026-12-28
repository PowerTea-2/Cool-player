// Discover: the panel that holds Search and Import side by side. They share
// this frame and nothing else. Each is made on its own, so one that can't
// work leaves the other as it was, and nothing passes between them.

import { prefs, onPrefChange } from "../../prefs.js";
import { el } from "../format.js";
import { createGlider } from "../motion.js";
import { createSearch } from "./search.js";
import { createImport } from "./import.js";

const PARTS = [
  ["search", "Search", createSearch],
  ["import", "Import", createImport],
];

export function createDiscover({ toast, onImported, onProgress }) {
  const panel = document.getElementById("discover");
  const tabs = document.getElementById("discover-tabs");
  const made = new Map();

  const buttons = PARTS.map(([id, name]) => {
    const b = el("button", { role: "radio", "data-part": id, "aria-controls": `discover-${id}`, text: name });
    b.addEventListener("click", () => show(id));
    tabs.append(b);
    return b;
  });
  const glide = createGlider(tabs, 'button[aria-checked="true"]');
  // Each theme gives the names a different width.
  onPrefChange((k) => k === "theme" && requestAnimationFrame(glide));

  let part = null;
  function show(id) {
    part = id;
    for (const b of buttons) b.setAttribute("aria-checked", String(b.dataset.part === id));
    for (const [key, , create] of PARTS) {
      const room = document.getElementById(`discover-${key}`);
      room.hidden = key !== id;
      if (key === id && !made.has(key)) made.set(key, create(room, { toast, onImported, onProgress, folder: () => prefs.lastFolder }));
    }
    glide();
  }

  return {
    get open() {
      return panel.classList.contains("open");
    },
    toggle(on) {
      panel.classList.toggle("open", on);
      panel.setAttribute("aria-hidden", String(!on));
      if (on && !part) show("search");
    },
    focus: () => made.get(part)?.focus(),
  };
}
