// The interface's motion vocabulary, shared so every control moves alike:
//
//   lighting   surfaces catch a soft light where the pointer is
//   press      a ring leaves a button the moment it's pushed
//   glider     one marker slides between the options of a group
//   roller     digits turn over like a counter
//   reveal     blocks rise into place the first time they scroll into view
//
// Durations and curves live in styles/finish.css. Everything here is
// feedback on something real; with reduced motion the end states simply
// apply.

const query = window.matchMedia?.("(prefers-reduced-motion: reduce)");
export const reducedMotion = () => query?.matches ?? false;

// -------------------------------------------------------------- lighting
const LIT = ".dock-face, .drawer, .plate, .path-node, .readout, .verdict, .theme-card, .swatch, .ghost-btn, .format-readout, .track, .album-head, .device, .nav-item, .pacing-notes";
// A press ring suits things that act; rows and cards only light up.
const PRESS = ".icon-btn, .play-btn, .win-btn, .ghost-btn, .format-readout";

export function initSurfaces() {
  let event = null;
  let scheduled = false;
  const apply = () => {
    scheduled = false;
    // The pointer can be over a plate inside a sheet: light each of them.
    for (let n = event.target.closest?.(LIT); n; n = n.parentElement?.closest(LIT)) {
      const r = n.getBoundingClientRect();
      n.style.setProperty("--mx", `${Math.round(event.clientX - r.left)}px`);
      n.style.setProperty("--my", `${Math.round(event.clientY - r.top)}px`);
    }
  };
  window.addEventListener(
    "pointermove",
    (e) => {
      event = e;
      if (scheduled) return;
      scheduled = true;
      requestAnimationFrame(apply);
    },
    { passive: true }
  );
  // On click rather than pointerdown, so the keyboard gets one too.
  document.addEventListener("click", (e) => {
    const b = e.target.closest?.(PRESS);
    if (b) ring(b);
  });
}

/** A ring that leaves the element's edge and fades. */
export function ring(node) {
  if (reducedMotion() || !node.animate) return;
  const s = document.createElement("span");
  s.className = "press-ring";
  s.setAttribute("aria-hidden", "true");
  node.append(s);
  const done = () => s.remove();
  s.animate(
    [
      { transform: "scale(1)", opacity: 0.75 },
      { transform: node.offsetWidth > 60 ? "scale(1.12, 1.5)" : "scale(1.75)", opacity: 0 },
    ],
    { duration: 620, easing: "cubic-bezier(0.16, 0.9, 0.3, 1)" }
  ).finished.then(done, done);
}

/** Replays a CSS animation class on a node. */
export function replay(node, cls) {
  node.classList.remove(cls);
  void node.offsetWidth; // restart
  node.classList.add(cls);
}

// ---------------------------------------------------------------- glider
/**
 * Adds one marker to `container` that slides to whichever child matches
 * `active`. Call the returned function when that changes; resizes are
 * followed on their own.
 */
export function createGlider(container, active) {
  const mark = document.createElement("span");
  mark.className = "glider";
  mark.setAttribute("aria-hidden", "true");
  container.classList.add("has-glider");
  container.prepend(mark);
  let shown = false;
  const place = () => {
    const n = container.querySelector(active);
    if (!n || !n.offsetWidth) {
      mark.style.opacity = "0";
      shown = false;
      return;
    }
    // Appearing somewhere is not a move: jump there first.
    mark.style.transition = shown ? "" : "none";
    mark.style.width = `${n.offsetWidth}px`;
    mark.style.height = `${n.offsetHeight}px`;
    mark.style.transform = `translate(${n.offsetLeft}px, ${n.offsetTop}px)`;
    mark.style.opacity = "1";
    if (!shown) void mark.offsetWidth;
    shown = true;
  };
  const ro = new ResizeObserver(place);
  ro.observe(container);
  return place;
}

// ---------------------------------------------------------------- roller
/**
 * Turns `node` into a counter: digits roll to their next value, anything
 * else is set as it is. Assistive tech reads a plain copy of the text.
 */
export function createRoller(node) {
  node.classList.add("roller");
  const plain = document.createElement("span");
  plain.className = "visually-hidden";
  let cells = [];
  let last = null;
  const isDigit = (c) => c >= "0" && c <= "9";

  function cell(c) {
    const n = document.createElement("span");
    n.setAttribute("aria-hidden", "true");
    if (isDigit(c)) {
      n.className = "roll-digit";
      const strip = document.createElement("span");
      strip.textContent = "0123456789".split("").join("\n");
      n.append(strip);
      return { n, digit: true, strip };
    }
    n.className = "roll-char";
    return { n, digit: false };
  }

  return function set(text) {
    if (text === last) return;
    last = text;
    plain.textContent = text;
    const chars = [...text];
    const fits = chars.length === cells.length && chars.every((c, i) => isDigit(c) === cells[i].digit);
    if (!fits) {
      cells = chars.map(cell);
      node.replaceChildren(plain, ...cells.map((c) => c.n));
    }
    chars.forEach((c, i) => {
      const it = cells[i];
      if (it.c === c) return;
      it.c = c;
      if (it.digit) it.strip.style.transform = `translateY(${-10 * Number(c)}%)`;
      else it.n.textContent = c;
    });
  };
}

// ---------------------------------------------------------------- reveal
/** Marks each child `.seen` as it first scrolls into view under `root`. */
export function createReveal(root) {
  const io = new IntersectionObserver(
    (entries) => {
      let k = 0;
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        io.unobserve(e.target);
        e.target.style.setProperty("--i", String(k++));
        e.target.classList.add("seen");
      }
    },
    { root, rootMargin: "0px 0px -4% 0px" }
  );
  return (node) => {
    node.classList.add("reveal");
    io.observe(node);
  };
}

/** Leaves the old text, brings in the new one. `cls` names the pair. */
export function swapText(node, apply) {
  clearTimeout(node._swap);
  if (reducedMotion()) {
    apply();
    return;
  }
  node.classList.remove("text-in");
  node.classList.add("text-out");
  node._swap = setTimeout(() => {
    apply();
    node.classList.remove("text-out");
    replay(node, "text-in");
  }, 170);
}
