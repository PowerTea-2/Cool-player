// Whether this is the phone app, and how much of the screen its bars
// cover. index.html decides it before the first paint (data-platform), so
// the desktop layout never flashes up on a phone.
//
// The phone has one theme (Dot), its own stage layout (layout.js) and no
// window, volume, output or keyboard controls.

export const mobile = document.documentElement.dataset.platform === "ios";

/** Space the title bar, the dock and the notch take, in CSS px per edge. */
export const covered = { top: 44, bottom: 112, left: 0, right: 0 };

/** Measured on a resize or a rotation, never per frame: it forces layout. */
function measure() {
  const root = getComputedStyle(document.documentElement);
  const inset = (side) => parseFloat(root.getPropertyValue(`--safe-${side}`)) || 0;
  covered.top = document.getElementById("titlebar").offsetHeight;
  // Its offset, not its rectangle: hidden controls are moved by a transform.
  covered.bottom = window.innerHeight - document.getElementById("dock").offsetTop;
  covered.left = inset("left");
  covered.right = inset("right");
}

if (mobile) {
  const observer = new ResizeObserver(measure);
  observer.observe(document.getElementById("dock"));
  observer.observe(document.getElementById("titlebar"));
  window.addEventListener("resize", measure);
  measure();
}
