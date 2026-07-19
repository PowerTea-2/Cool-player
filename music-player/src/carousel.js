// Album carousel — doc §31. Implemented as a 2D approximation (translateY
// curve + scale/blur/grayscale falloff by distance from center) rather
// than true CSS 3D perspective: this renders inside the ~300px-wide
// library panel, and real 3D perspective transforms are much harder to
// get looking right (clipping, distortion) without being able to see the
// result — this is the safer, still-faithful-to-the-brief choice. "Curve
// into a slight arc" is delivered via the translateY term below rather
// than genuine depth.
//
// Real momentum: drag 1:1 tracks the pointer, release computes velocity
// from a short position/time history, then an inertia phase decays that
// velocity by a friction factor each frame until a magnetic snap-ease
// takes over and settles on the nearest whole index — never a discrete
// jump between items.
//
// Item DOM nodes are created exactly once per call to setAlbums(); the
// per-frame loop only ever updates their transform/filter/opacity, never
// touches innerHTML or recreates nodes — the same class of fix just
// applied to the track list (main.js's updateActiveRow), applied here
// from the start rather than repeating that mistake in new code.

const SPACING = 78; // px between adjacent album centers at rest
const CURVE_PX = 22; // vertical rise per unit distance from center — the "arc"
const SCALE_FALLOFF = 0.16; // per unit distance
const MIN_SCALE = 0.55;
const BLUR_PER_UNIT = 1.6; // px
const GRAYSCALE_PER_UNIT = 0.35; // fraction, 0-1
const OPACITY_FALLOFF = 0.22;
const MIN_OPACITY = 0.25;
const VISIBLE_RANGE = 4.5; // items further than this (in index units) are hidden entirely

const FRICTION = 0.93; // per-frame velocity decay during inertia
const INERTIA_STOP = 0.001; // index-units/frame below which inertia ends and snapping begins
const SNAP_EASE = 0.18;
const SNAP_DONE_EPSILON = 0.002;
const DRAG_CLICK_THRESHOLD = 6; // px — a pointer session moving less than this still counts as a click, not a drag

export function initCarousel(container, onSelectAlbum) {
  let albums = [];
  let items = []; // {el, img} per album, index-aligned with `albums`
  let centerIndex = 0;
  let velocity = 0;
  let mode = "idle"; // idle | dragging | inertia | snapping
  let snapTarget = 0;

  let dragStartX = 0;
  let dragStartCenter = 0;
  let dragMaxMove = 0;
  let history = []; // recent {x, t} samples, for velocity-on-release

  function setAlbums(newAlbums) {
    albums = newAlbums;
    container.innerHTML = "";
    items = albums.map((album, index) => {
      const el = document.createElement("div");
      el.className = "carousel-item";
      const img = document.createElement("img");
      img.src = album.artDataUri || "";
      img.alt = album.name;
      el.appendChild(img);
      el.addEventListener("click", () => {
        if (dragMaxMove > DRAG_CLICK_THRESHOLD) return; // that was a drag, not a tap
        snapTarget = index;
        mode = "snapping";
        onSelectAlbum(album);
      });
      container.appendChild(el);
      return { el, img };
    });
    centerIndex = Math.max(0, Math.min(centerIndex, albums.length - 1));
    layout(); // paint the resting position immediately, don't wait for the next rAF tick
  }

  function layout() {
    for (let i = 0; i < items.length; i++) {
      const distance = i - centerIndex;
      const absDist = Math.abs(distance);
      const { el } = items[i];

      if (absDist > VISIBLE_RANGE) {
        el.style.display = "none";
        continue;
      }
      el.style.display = "";

      const x = distance * SPACING;
      const y = Math.min(absDist, 3) * Math.min(absDist, 3) * (CURVE_PX / 9); // gentle quadratic rise
      const scale = Math.max(MIN_SCALE, 1 - absDist * SCALE_FALLOFF);
      const blur = absDist * BLUR_PER_UNIT;
      const grayscale = Math.min(1, absDist * GRAYSCALE_PER_UNIT);
      const opacity = Math.max(MIN_OPACITY, 1 - absDist * OPACITY_FALLOFF);
      const z = Math.round(100 - absDist); // keeps center-ward items visually on top where they overlap

      el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) scale(${scale.toFixed(3)})`;
      el.style.filter = `blur(${blur.toFixed(2)}px) grayscale(${grayscale.toFixed(2)})`;
      el.style.opacity = opacity.toFixed(2);
      el.style.zIndex = String(z);
    }
  }

  function onPointerDown(e) {
    mode = "dragging";
    velocity = 0;
    dragStartX = e.clientX;
    dragStartCenter = centerIndex;
    dragMaxMove = 0;
    history = [{ x: e.clientX, t: performance.now() }];
    container.setPointerCapture(e.pointerId);
  }

  function onPointerMove(e) {
    if (mode !== "dragging") return;
    const delta = e.clientX - dragStartX;
    dragMaxMove = Math.max(dragMaxMove, Math.abs(delta));
    centerIndex = clampIndex(dragStartCenter - delta / SPACING);

    history.push({ x: e.clientX, t: performance.now() });
    if (history.length > 6) history.shift();

    layout();
  }

  function onPointerUp() {
    if (mode !== "dragging") return;

    if (history.length >= 2) {
      const first = history[0];
      const last = history[history.length - 1];
      const dt = last.t - first.t;
      if (dt > 0) {
        const dxPerMs = (last.x - first.x) / dt;
        // index-units per frame, assuming ~16.7ms/frame (60Hz) — matches
        // the rest of this app's frame-based (not dt-scaled) easing style.
        velocity = -(dxPerMs * 16.7) / SPACING;
      }
    }

    mode = Math.abs(velocity) > INERTIA_STOP ? "inertia" : "snapping";
    snapTarget = Math.round(centerIndex);
  }

  function clampIndex(i) {
    if (albums.length === 0) return 0;
    return Math.max(0, Math.min(i, albums.length - 1));
  }

  container.addEventListener("pointerdown", onPointerDown);
  container.addEventListener("pointermove", onPointerMove);
  container.addEventListener("pointerup", onPointerUp);
  container.addEventListener("pointercancel", onPointerUp);

  function frame() {
    if (mode === "inertia") {
      centerIndex = clampIndex(centerIndex + velocity);
      velocity *= FRICTION;
      if (Math.abs(velocity) <= INERTIA_STOP || centerIndex <= 0 || centerIndex >= albums.length - 1) {
        snapTarget = Math.round(centerIndex);
        mode = "snapping";
      }
      layout();
    } else if (mode === "snapping") {
      centerIndex += (snapTarget - centerIndex) * SNAP_EASE;
      if (Math.abs(snapTarget - centerIndex) < SNAP_DONE_EPSILON) {
        centerIndex = snapTarget;
        mode = "idle";
      }
      layout();
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  return { setAlbums };
}
