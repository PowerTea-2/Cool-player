// The hand on the stage: where the pointer is, what it presses, and the ring
// round the cover, which turns the track the way a DJ turns a record. Drag it
// clockwise and the music runs ahead, faster the faster the hand; drag it
// back and it plays backward; hold it and it stops. Let go and it carries on
// from there.
//
// The ring works the same in every theme. What a hand does anywhere else is
// the theme's own: gl/hand.js carries `touch` to the shaders.

import { audio, onFrame } from "./audioState.js";
import { invoke } from "./bridge.js";
import { isPhone } from "./phone.js";
import { prefs } from "./prefs.js";
import { fmtTime } from "./ui/format.js";

const TAU = Math.PI * 2;
// The ring's band, in half-sizes of the cover: from its corners to the lace.
const RING_IN = 1.2;
const RING_OUT = 2;
const DRAG = 26; // px a pressed pointer moves between the taps it leaves

export const touch = {
  x: 0,
  y: 0,
  movedAt: -1e9,
  inside: false,
  down: false, // pressed, and not on the ring
  taps: [], // [x, y, strength] since the last frame; whoever draws them takes them
  // The ring under a hand.
  held: false,
  over: false, // the pointer is on it
  turned: 0, // radians since the last frame, clockwise
  speed: 0, // turns a second
  rate: 1, // what the track is told to run at
};

/** Speed of the track for a hand going round `v` times a second. */
export function rateFor(v) {
  const a = Math.abs(v);
  const s = Math.min(1, Math.max(0, (a - 0.02) / 0.13));
  const grip = s * s * (3 - 2 * s);
  return grip * (v > 0 ? 1 + 3.5 * a : -(0.6 + 3.5 * a));
}

/** @param pick renderer.pick: a window point to the stage's own px at a depth */
export function initTouch(canvas, tip, { pick, stage }) {
  if (isPhone) return;
  let angle = 0;
  let from = null; // the pointer that is down
  let quiet = false; // the click ending this press was a drag
  let sent = null;
  let sentAt = 0;
  let last = [0, 0];

  const place = (e) => {
    const p = pick(e.clientX, e.clientY, 0);
    return p && [(p[0] - stage.cx) / stage.half, (p[1] - stage.cy) / stage.half];
  };
  const onRing = (q) => {
    if (!q || !(audio.duration > 0)) return false;
    const r = Math.hypot(q[0], q[1]);
    return r > RING_IN && r < RING_OUT;
  };
  const send = (rate) => {
    sent = rate;
    sentAt = performance.now();
    invoke("jog", { rate }).catch(() => {});
  };
  function letGo() {
    from = null;
    touch.down = false;
    if (!touch.held) return;
    touch.held = false;
    touch.over = false;
    canvas.style.cursor = "";
    tip.classList.remove("show");
    send(null);
  }

  canvas.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || from !== null) return;
    from = e.pointerId;
    quiet = false;
    last = [e.clientX, e.clientY];
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      // gone already
    }
    const q = place(e);
    // The camera may have swung since the pointer moved: what it showed holds.
    if (q && (touch.over || onRing(q))) {
      touch.held = true;
      touch.speed = audio.playing ? 1 / 3 : 0;
      touch.turned = 0;
      angle = Math.atan2(q[0], -q[1]);
      quiet = true;
      prefs.ringKnown = true;
      canvas.style.cursor = "grabbing";
      send(0);
    } else {
      touch.down = true;
      touch.movedAt = performance.now();
      touch.taps.push([e.clientX, e.clientY, 1]);
    }
  });
  canvas.addEventListener("pointermove", (e) => {
    if (from !== null && !(e.buttons & 1)) letGo(); // it came up where nobody saw
    touch.x = e.clientX;
    touch.y = e.clientY;
    touch.inside = true;
    touch.movedAt = performance.now();
    const q = place(e);
    if (touch.held) {
      if (!q) return;
      const now = Math.atan2(q[0], -q[1]);
      let d = now - angle;
      d -= Math.round(d / TAU) * TAU;
      angle = now;
      touch.turned += d;
      return;
    }
    touch.over = from === null && onRing(q);
    if (touch.down && Math.hypot(e.clientX - last[0], e.clientY - last[1]) > DRAG) {
      last = [e.clientX, e.clientY];
      quiet = true;
      touch.taps.push([e.clientX, e.clientY, 0.3]);
    }
  });
  canvas.addEventListener("pointerleave", () => {
    touch.inside = touch.over = false;
  });
  for (const e of ["pointerup", "pointercancel"]) canvas.addEventListener(e, letGo);
  window.addEventListener("blur", letGo);
  // The end of a drag isn't a click on a lyric line.
  canvas.addEventListener("click", (e) => quiet && e.stopImmediatePropagation());

  let shown = "";
  onFrame((dt) => {
    if (touch.taps.length > 16) touch.taps.length = 0; // nobody is drawing
    if (touch.held) {
      const v = touch.turned / TAU / Math.max(dt, 1e-3);
      touch.speed += (v - touch.speed) * (1 - Math.exp(-dt / 0.035));
      touch.rate = rateFor(touch.speed);
      // Said again now and then: the engine lets go of a hand gone silent.
      if (Math.abs(touch.rate - sent) > 0.02 || performance.now() - sentAt > 150) send(touch.rate);
    }
    const hint = touch.over && !prefs.ringKnown;
    tip.classList.toggle("show", touch.held || hint);
    if (!touch.held && !hint) return;
    const text = touch.held ? `${fmtTime(audio.position)}   ${touch.rate < -0.05 ? "−" : ""}${Math.abs(touch.rate).toFixed(1)}×` : "Drag round to spin the track";
    if (text !== shown) tip.textContent = shown = text;
    tip.style.transform = `translate(${Math.round(touch.x)}px, ${Math.round(touch.y - 34)}px) translateX(-50%)`;
  });
}
