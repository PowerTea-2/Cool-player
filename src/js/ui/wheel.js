// Album wheel: a 3D cover strip with drag momentum and a magnetic snap.
// Only the covers near the middle exist, however many albums there are; the
// frame loop only writes transforms while something is moving.

import { el } from "./format.js";
import { replay } from "./motion.js";

const SPACING = 78;
const FRICTION = 0.92;
const SNAP_EASE = 0.18;
const STOP_VELOCITY = 0.01;
const SEEN = 4.5; // covers either side of the middle
const KEPT = 12; // and how far off one may drift before it's let go

export function createWheel(container, { onSelect, onCenter, loadArt }) {
  let albums = [];
  const items = new Map(); // album index -> { node, loaded }
  let center = 0;
  let velocity = 0;
  let mode = "idle"; // idle | drag | inertia | snap
  let snapTarget = 0;
  let history = [];
  let dragStartX = 0;
  let dragStartCenter = 0;
  let moved = false;
  let lastCentered = -1;
  const name = el("span", { class: "wheel-name" });
  const place = el("span", { class: "wheel-place" });
  const caption = el("div", { class: "wheel-caption" }, name, place);
  container.append(caption);

  function setAlbums(list) {
    albums = list;
    for (const it of items.values()) it.node.remove();
    items.clear();
    lastCentered = -1;
    center = Math.min(center, Math.max(0, albums.length - 1));
    mode = "snap";
    snapTarget = Math.round(center);
    layout();
  }

  function item(i) {
    let it = items.get(i);
    if (it) return it;
    const album = albums[i];
    const node = el("button", { class: "wheel-item", "aria-label": album.name, tabindex: "-1" });
    node.append(el("div", { class: "no-art", text: album.name }));
    node.addEventListener("click", () => {
      if (moved) return;
      if (Math.round(center) === i) onSelect?.(album);
      else scrollTo(i);
    });
    container.insertBefore(node, caption);
    it = { node, loaded: false };
    items.set(i, it);
    return it;
  }

  function scrollTo(i) {
    snapTarget = clamp(i);
    mode = "snap";
  }

  function clamp(i) {
    return Math.max(0, Math.min(albums.length - 1, i));
  }

  function layout() {
    const c = Math.round(center);
    for (const [i, it] of items) {
      const a = Math.abs(i - center);
      if (a > KEPT) {
        it.node.remove();
        items.delete(i);
      } else if (a > SEEN) it.node.style.visibility = "hidden";
    }
    const last = Math.min(albums.length - 1, Math.floor(center + SEEN));
    for (let i = Math.max(0, Math.ceil(center - SEEN)); i <= last; i++) {
      const it = item(i);
      const o = i - center;
      const a = Math.abs(o);
      it.node.style.visibility = "visible";
      const x = Math.sign(o) * (a < 1 ? a * SPACING : SPACING + (a - 1) * SPACING * 0.62);
      const ry = Math.max(-58, Math.min(58, -o * 40));
      const z = -a * 70;
      const s = a < 1 ? 1.12 - a * 0.12 : 1;
      it.node.style.transform = `translateX(${x}px) translateZ(${z}px) rotateY(${ry}deg) scale(${s})`;
      it.node.style.opacity = String(Math.max(0, 1 - a * 0.2));
      // Covers turn away from the light as they leave the middle.
      it.node.style.setProperty("--shade", Math.min(0.72, a * 0.3).toFixed(2));
      it.node.classList.toggle("center", a < 0.5);
      it.node.style.zIndex = String(100 - Math.round(a * 10));
      if (!it.loaded && a < 3.5) {
        it.loaded = true;
        loadArt(albums[i]).then((uri) => {
          if (!uri || !it.node.isConnected) return;
          it.node.replaceChildren(el("img", { src: uri, alt: "" }));
        });
      }
    }
    if (c !== lastCentered && albums[c]) {
      lastCentered = c;
      name.textContent = albums[c].name;
      place.textContent = `${c + 1} / ${albums.length}`;
      replay(name, "text-in");
      onCenter?.(albums[c]);
    }
  }

  container.addEventListener("pointerdown", (e) => {
    if (!albums.length) return;
    container.setPointerCapture(e.pointerId);
    mode = "drag";
    moved = false;
    dragStartX = e.clientX;
    dragStartCenter = center;
    history = [{ x: e.clientX, t: performance.now() }];
  });
  container.addEventListener("pointermove", (e) => {
    if (mode !== "drag") return;
    const dx = e.clientX - dragStartX;
    if (Math.abs(dx) > 4) moved = true;
    center = clamp(dragStartCenter - dx / SPACING);
    history.push({ x: e.clientX, t: performance.now() });
    if (history.length > 6) history.shift();
    layout();
  });
  const release = () => {
    if (mode !== "drag") return;
    const a = history[0];
    const b = history[history.length - 1];
    velocity = b && a && b.t > a.t ? (-(b.x - a.x) / (b.t - a.t)) * 16.7 / SPACING : 0;
    mode = Math.abs(velocity) > STOP_VELOCITY ? "inertia" : "snap";
    snapTarget = Math.round(center);
    setTimeout(() => (moved = false), 0);
  };
  container.addEventListener("pointerup", release);
  container.addEventListener("pointercancel", release);
  container.addEventListener(
    "wheel",
    (e) => {
      if (!albums.length) return;
      e.preventDefault();
      const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      snapTarget = clamp(Math.round(snapTarget) + Math.sign(d));
      mode = "snap";
    },
    { passive: false }
  );

  function tick() {
    if (!albums.length) return;
    if (mode === "inertia") {
      center = clamp(center + velocity);
      velocity *= FRICTION;
      if (Math.abs(velocity) < STOP_VELOCITY || center <= 0 || center >= albums.length - 1) {
        snapTarget = Math.round(center);
        mode = "snap";
      }
      layout();
    } else if (mode === "snap") {
      // From far off, the last stretch is all anyone sees; covers flying past
      // would each be made and read from disk.
      if (Math.abs(snapTarget - center) > KEPT * 2) center = snapTarget - Math.sign(snapTarget - center) * KEPT;
      center += (snapTarget - center) * SNAP_EASE;
      if (Math.abs(snapTarget - center) < 0.002) {
        center = snapTarget;
        mode = "idle";
      }
      layout();
    }
  }

  return { setAlbums, tick, scrollTo, get albums() { return albums; } };
}
