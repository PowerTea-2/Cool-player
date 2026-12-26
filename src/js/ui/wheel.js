// Album wheel: a 3D cover strip with drag momentum and a magnetic snap.
// Items are created once per data change; the frame loop only writes
// transforms while something is moving.

import { el } from "./format.js";
import { replay } from "./motion.js";

const SPACING = 78;
const FRICTION = 0.92;
const SNAP_EASE = 0.18;
const STOP_VELOCITY = 0.01;

export function createWheel(container, { onSelect, onCenter, loadArt }) {
  let albums = [];
  let items = [];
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
    for (const it of items) it.node.remove();
    items = albums.map((album, i) => {
      const node = el("button", { class: "wheel-item", "aria-label": album.name, tabindex: "-1" });
      node.append(el("div", { class: "no-art", text: album.name }));
      node.addEventListener("click", () => {
        if (moved) return;
        if (Math.round(center) === i) onSelect?.(album);
        else scrollTo(i);
      });
      container.insertBefore(node, caption);
      return { node, loaded: false, album };
    });
    center = Math.min(center, Math.max(0, albums.length - 1));
    mode = "snap";
    snapTarget = Math.round(center);
    layout();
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
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const o = i - center;
      const a = Math.abs(o);
      if (a > 4.5) {
        it.node.style.visibility = "hidden";
        continue;
      }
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
        loadArt(it.album).then((uri) => {
          if (!uri) return;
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
    if (mode === "inertia") {
      center = clamp(center + velocity);
      velocity *= FRICTION;
      if (Math.abs(velocity) < STOP_VELOCITY || center <= 0 || center >= albums.length - 1) {
        snapTarget = Math.round(center);
        mode = "snap";
      }
      layout();
    } else if (mode === "snap") {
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
