// What the pointer does to the stage, for the shaders: where it is, how hard
// it presses, the rings its clicks send out and the path it has drawn. Like
// edges.js it says nothing of how that looks. Dot lights cells, Lacquer's
// keys go down, Chrome's metal is pulled out toward it, light bends round it
// in TON 618, and in Phosphor it is a magnet held to the tube.

import { Z } from "./composition.js";
import { prefs } from "../prefs.js";
import { touch } from "../touch.js";

const TAPS = 6;
const PATH = 12;
const PLANES = ["field", "eq", "cover"];

/** @param pick a window point to rest-screen px at a depth, or null */
export function createHand(pick) {
  // Each plane has its own idea of where the pointer is, as the camera sees
  // it; "screen" is the window itself.
  const at = { field: [0, 0], eq: [0, 0], cover: [0, 0], screen: [0, 0] };
  const taps = Array.from({ length: TAPS }, () => ({ s: 0 }));
  const path = Array.from({ length: PATH }, () => ({ x: 0, y: 0, s: 0, press: 0 }));
  const flat = { taps: new Float32Array(TAPS * 4), path: new Float32Array(PATH * 4) };
  const seen = new Float32Array(TAPS * 4);
  let next = 0;
  let step = 0;
  let here = 0;
  let press = 0;
  let half = 1;
  let struck = 0;

  return {
    at,
    get here() {
      return here;
    },
    get press() {
      return press;
    },
    /** Strength of a click that came this frame, else 0. */
    get struck() {
      return struck;
    },
    step(dt, size) {
      half = size;
      const on = prefs.touch && touch.inside && !touch.held && (touch.down || performance.now() - touch.movedAt < 2500);
      here += ((on ? 1 : 0) - here) * (1 - Math.exp(-dt * (on ? 9 : 3)));
      press += ((on && touch.down ? 1 : 0) - press) * (1 - Math.exp(-dt * 12));
      for (const k of PLANES) {
        const p = pick(touch.x, touch.y, Z[k]);
        if (p) at[k] = p;
      }
      at.screen[0] = touch.x;
      at.screen[1] = touch.y;

      struck = 0;
      for (const [x, y, s] of touch.taps) {
        const p = prefs.touch && pick(x, y, Z.field);
        if (!p) continue;
        struck = Math.max(struck, s);
        Object.assign(taps[next], { x: p[0], y: p[1], sx: x, sy: y, r: 0, s });
        next = (next + 1) % TAPS;
      }
      touch.taps.length = 0;
      for (let i = 0; i < TAPS; i++) {
        const t = taps[i];
        if (t.s > 0) {
          t.r += (3.4 * half + t.r * 0.5) * dt;
          t.s *= Math.exp(-dt * 2.4);
          if (t.s < 0.01) t.s = 0;
        }
        flat.taps[i * 4] = t.x ?? 0;
        flat.taps[i * 4 + 1] = t.y ?? 0;
        seen[i * 4] = t.sx ?? 0;
        seen[i * 4 + 1] = t.sy ?? 0;
        flat.taps[i * 4 + 2] = seen[i * 4 + 2] = t.r ?? 0;
        flat.taps[i * 4 + 3] = seen[i * 4 + 3] = t.s;
      }

      const [x, y] = at.field;
      const was = path[step];
      if (here > 0.2 && Math.hypot(x - was.x, y - was.y) > half * 0.13) {
        step = (step + 1) % PATH;
        Object.assign(path[step], { x, y, s: here * (0.55 + 0.45 * press), press });
      }
      for (let i = 0; i < PATH; i++) {
        const p = path[i];
        p.s *= Math.exp(-dt * 1.7);
        flat.path[i * 4] = p.x;
        flat.path[i * 4 + 1] = p.y;
        flat.path[i * 4 + 2] = p.s < 0.01 ? 0 : p.s;
        flat.path[i * 4 + 3] = p.press;
      }
    },
    /** Hands it to a program that has HAND in it, as seen on a plane. */
    set(gl, p, plane = "field") {
      if (!p.u.uHand) return;
      gl.uniform4f(p.u.uHand, at[plane][0], at[plane][1], here, press);
      gl.uniform1f(p.u.uReach, half);
      if (p.u.uTaps) gl.uniform4fv(p.u.uTaps, plane === "screen" ? seen : flat.taps);
      if (p.u.uPath) gl.uniform4fv(p.u.uPath, flat.path);
    },
  };
}

/** In GLSL. p is in rest-screen CSS px, y down; sizes in half-sizes of the cover. */
export const HAND = `
uniform vec4 uHand;            // x, y; whether it's there; how hard it presses
uniform float uReach;          // a half-size of the cover, px
uniform vec4 uTaps[${TAPS}];   // a click's x, y; how far its ring has come; its strength
uniform vec4 uPath[${PATH}];   // where it has been: x, y; what's left of it; whether pressed
// 1 at the pointer, falling to nothing around it.
float byHand(vec2 p, float size) {
  vec2 d = (p - uHand.xy) / (size * uReach);
  return uHand.z * exp(-dot(d, d));
}
// The clicks' rings. x: height, yz: slope.
vec3 tapWaves(vec2 p) {
  vec3 sum = vec3(0.);
  for (int i = 0; i < ${TAPS}; i++) {
    vec4 t = uTaps[i];
    if (t.w <= 0.) continue;
    vec2 d = p - t.xy;
    float r = length(d) + 1e-3;
    float x = (r - t.z) / (uReach * .24);
    if (x > 2.6 || x < -5.) continue;
    float a = t.w * (x > 0. ? exp(-x * x) : exp(-x * x * .25));
    sum += a * vec3(cos(x * 2.6), -sin(x * 2.6) * d / r);
  }
  return sum;
}
// What the pointer has drawn. x: how much is left here, y: of it, pressed.
vec2 drawn(vec2 p, float size) {
  vec2 sum = vec2(0.);
  for (int i = 0; i < ${PATH}; i++) {
    vec4 t = uPath[i];
    if (t.z <= 0.) continue;
    vec2 d = (p - t.xy) / (size * uReach);
    float v = t.z * exp(-dot(d, d));
    sum = max(sum, vec2(v, v * t.w));
  }
  return sum;
}
`;
