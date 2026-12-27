// Waves that enter at the window's edge and run in toward the cover.
//
// This file says when one starts, where, how strong it is and how far it has
// come; it knows nothing of how one looks. Every theme draws them in its own
// way from the same numbers: lit rows of LEDs, light sliding over lacquer,
// swells in metal, bent light, or strokes of a beam.
//
// All of it is in rest-screen CSS px (see stageShaders.js), so the waves
// start on the canvas' real boundary at any size or shape. Nothing here
// allocates once made.

export const MAX_EDGES = 8;
const GOLDEN = 0.61803399;

// What the lows, mids and highs send in: seconds to arrive, thickness of the
// front, how wide it is where it starts (both in half-sizes of the cover).
const KINDS = [
  { secs: 1.5, thick: 0.34, wide: 2.6 },
  { secs: 1.2, thick: 0.2, wide: 1.5 },
  { secs: 0.85, thick: 0.11, wide: 0.8 },
];

/** Where a point `u` (0..1) along a w x h window's boundary is, into `out`. */
export function onBoundary(u, w, h, out) {
  let d = (u - Math.floor(u)) * 2 * (w + h);
  if (d < w) return (out[0] = d), (out[1] = 0), out;
  d -= w;
  if (d < h) return (out[0] = w), (out[1] = d), out;
  d -= h;
  if (d < w) return (out[0] = w - d), (out[1] = h), out;
  return (out[0] = 0), (out[1] = h - (d - w)), out;
}

/**
 * @param tune the theme's own temper (motion.js):
 *   gains  how readily the lows, mids and highs start one
 *   pace   how fast they run
 *   swell  gentle waves a sustained sound sends in, per second at full level
 */
export function createEdgeWaves({ gains = [1, 1, 1], pace = 1, swell = 0 } = {}) {
  const waves = Array.from({ length: MAX_EDGES }, () => ({ on: false, kind: 0, x: 0, y: 0, dx: 0, dy: 0, far: 1, age: 0, secs: 1, s: 0 }));
  // For the shaders: x, y of the start, how far it has come, its strength;
  // then its direction, the front's thickness and its width now.
  const at = new Float32Array(MAX_EDGES * 4);
  const way = new Float32Array(MAX_EDGES * 4);
  const point = [0, 0];
  let turn = 0.13;
  let breath = 0;
  let hatRest = 0;
  let count = 0;

  function start(kind, strength, st, half) {
    if (strength < 0.03) return;
    // A free place, or that of the wave with the least left to show.
    let w = waves[0];
    let least = Infinity;
    for (const o of waves) {
      const left = o.on ? o.s * (1 - o.age / o.secs) : -1;
      if (left < least) {
        least = left;
        w = o;
      }
    }
    // Steps of the golden ratio spread the starts without a pattern.
    turn = (turn + GOLDEN) % 1;
    onBoundary(turn, st.w, st.h, point);
    const dx = st.cx - point[0];
    const dy = st.cy - point[1];
    const d = Math.max(1, Math.hypot(dx, dy));
    w.on = true;
    w.kind = kind;
    w.x = point[0];
    w.y = point[1];
    w.dx = dx / d;
    w.dy = dy / d;
    w.far = Math.max(half * 0.5, d - half * 1.45); // it dies before the cover's ring
    w.age = 0;
    w.secs = KINDS[kind].secs / pace;
    w.s = Math.min(1.2, strength);
  }

  return {
    at,
    way,
    get count() {
      return count;
    },
    /** @param g the user's response per band, `amount` the Edge waves setting (0 off) */
    step(dt, audio, st, half, g, amount) {
      if (amount > 0) {
        const [kick, mid, hat] = audio.hitEvents;
        if (kick > 0.05) {
          const n = audio.bigHitEvent > 0 ? 3 : kick > 0.4 ? 2 : 1;
          for (let i = 0; i < n; i++) start(0, (0.35 + 0.65 * kick) * gains[0] * g.low * (1 - 0.18 * i), st, half);
        }
        if (mid > 0.05) start(1, (0.25 + 0.6 * mid) * gains[1] * g.mid, st, half);
        hatRest -= dt;
        if (hat > 0.05 && hatRest <= 0) {
          hatRest = 0.16;
          start(2, (0.2 + 0.55 * hat) * gains[2] * g.high, st, half);
        }
        // A held sound breathes: no hit marks it, but its level is there.
        breath += dt * swell * audio.bands[1] * g.mid;
        if (breath >= 1) {
          breath = 0;
          start(1, (0.3 + 0.4 * audio.bands[1]) * gains[1] * g.mid, st, half);
        }
      }
      count = 0;
      for (const w of waves) {
        if (!w.on) continue;
        w.age += dt;
        const p = w.age / w.secs;
        if (p >= 1 || !(amount > 0)) {
          w.on = false;
          continue;
        }
        const k = KINDS[w.kind];
        const o = count++ * 4;
        at[o] = w.x;
        at[o + 1] = w.y;
        at[o + 2] = w.far * p * (1.25 - 0.25 * p); // quick off the edge, slower as it nears
        at[o + 3] = w.s * amount * Math.min(1, p * 14) * (1 - p) ** 1.1;
        way[o] = w.dx;
        way[o + 1] = w.dy;
        way[o + 2] = k.thick * half;
        way[o + 3] = k.wide * half * (1 - 0.55 * p); // it gathers toward the cover
      }
    },
    /** Hands the waves to a program that has EDGES in it. */
    set(gl, p) {
      if (!p.u.uEdgeCount) return;
      gl.uniform1f(p.u.uEdgeCount, count);
      gl.uniform4fv(p.u.uEdges, at);
      gl.uniform4fv(p.u.uEdgeWay, way);
    },
  };
}

/** The waves in GLSL. p is in rest-screen CSS px, y down. */
export const EDGES = `
uniform vec4 uEdges[${MAX_EDGES}];   // start x, y; distance run; strength
uniform vec4 uEdgeWay[${MAX_EDGES}]; // direction; thickness of the front; its width
uniform float uEdgeCount;
// The surface as the waves leave it. x: its height, a crest and the smaller
// ones behind it; y: how much of a front is here, 0 and up; zw: its slope.
vec4 edgeWaves(vec2 p) {
  vec4 sum = vec4(0.);
  for (int i = 0; i < ${MAX_EDGES}; i++) {
    if (float(i) >= uEdgeCount) break;
    vec4 e = uEdges[i], w = uEdgeWay[i];
    vec2 d = p - e.xy;
    float s = length(d) + 1e-3;
    float x = (s - e.z) / w.z;
    if (x > 2.6 || x < -5.) continue;
    float side = dot(d, vec2(-w.y, w.x)) / w.w;
    // Steep ahead, trailing off behind.
    float body = x > 0. ? exp(-x * x) : exp(-x * x * .22);
    float a = e.w * body * exp(-side * side);
    float ph = x * 2.6;
    sum.x += a * cos(ph);
    sum.y += e.w * exp(-x * x) * exp(-side * side);
    sum.zw -= a * sin(ph) * d / s;
  }
  return sum;
}
`;
