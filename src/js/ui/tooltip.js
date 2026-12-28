// One glass tooltip for the whole window. Any element with data-tip gets
// it on hover and on keyboard focus; data-keys adds key caps. A node with
// rich content registers a builder through setTip().

import { el } from "./format.js";
import { reducedMotion } from "./motion.js";

const builders = new WeakMap();
const DELAY = 420; // first tip; moving on to the next one is quicker
const WARM_MS = 500;

/** Content for `node`'s tooltip, built when it's shown; null shows none. */
export function setTip(node, build) {
  builders.set(node, build);
  node.dataset.tip ??= "";
}

export function initTooltips() {
  const tip = el("div", { id: "tooltip", role: "tooltip" });
  document.body.append(tip);
  let owner = null;
  let timer = 0;
  let hiddenAt = -1e9;

  function fill(node) {
    const built = builders.get(node)?.();
    if (built) {
      tip.classList.add("rich");
      tip.replaceChildren(built);
      return true;
    }
    if (!node.dataset.tip) return false;
    tip.classList.remove("rich");
    const keys = (node.dataset.keys || "").split(" ").filter(Boolean);
    tip.replaceChildren(el("span", { text: node.dataset.tip }), ...keys.map((k) => el("kbd", { text: k })));
    return true;
  }

  function place(node) {
    const r = node.getBoundingClientRect();
    const w = tip.offsetWidth;
    const h = tip.offsetHeight;
    const below = r.top < h + 20;
    const x = Math.max(8, Math.min(window.innerWidth - w - 8, r.left + r.width / 2 - w / 2));
    tip.style.left = `${Math.round(x)}px`;
    tip.style.top = `${Math.round(below ? r.bottom + 10 : r.top - h - 10)}px`;
    tip.classList.toggle("below", below);
    // The scale grows out of the element, not the tip's own middle.
    tip.style.setProperty("--from", `${Math.round(r.left + r.width / 2 - x)}px`);
  }

  /** From one thing to the next it goes across and changes shape on the way. */
  function flow(from) {
    if (reducedMotion() || !tip.animate) return;
    const x = tip.offsetLeft;
    const y = tip.offsetTop;
    const w = tip.offsetWidth;
    const h = tip.offsetHeight;
    const still = { overflow: "hidden", whiteSpace: "nowrap" };
    tip.animate([{ ...still, transform: `translate(${from.left - x}px, ${from.top - y}px)`, width: `${from.width}px`, height: `${from.height}px` }, { ...still, transform: "none", width: `${w}px`, height: `${h}px` }], { duration: 380, easing: "cubic-bezier(0.3, 1.24, 0.5, 1)" });
  }

  function show(node, delay) {
    clearTimeout(timer);
    owner = node;
    timer = setTimeout(() => {
      if (owner !== node || !node.isConnected) return;
      const from = tip.classList.contains("show") ? tip.getBoundingClientRect() : null;
      if (!fill(node)) return tip.classList.remove("show");
      place(node);
      tip.classList.add("show");
      if (from) flow(from);
      node.setAttribute("aria-describedby", "tooltip");
    }, delay);
  }

  function hide() {
    clearTimeout(timer);
    if (!owner) return;
    owner.removeAttribute("aria-describedby");
    owner = null;
    if (tip.classList.contains("show")) hiddenAt = performance.now();
    tip.classList.remove("show");
  }

  document.addEventListener("pointerover", (e) => {
    if (e.pointerType === "touch") return;
    const n = e.target.closest?.("[data-tip]");
    if (n === owner) return;
    // Straight on to the next one: it moves there instead of closing.
    if (n && tip.classList.contains("show")) {
      owner?.removeAttribute("aria-describedby");
      show(n, 40);
      return;
    }
    hide();
    if (n) show(n, performance.now() - hiddenAt < WARM_MS ? 60 : DELAY);
  });
  document.addEventListener("focusin", (e) => {
    const n = e.target.closest?.("[data-tip]");
    if (n && e.target.matches(":focus-visible")) show(n, 120);
  });
  document.addEventListener("focusout", hide);
  document.addEventListener("pointerdown", hide);
  document.addEventListener("keydown", (e) => e.key !== "Tab" && hide());
  document.documentElement.addEventListener("mouseleave", hide);
  window.addEventListener("blur", hide);
}
