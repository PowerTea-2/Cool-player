// The wave that runs round the window's edge.
//
// One closed line follows the whole boundary, a rectangle whose corners are
// eased round, and waves travel along it: over the top, down the right, back
// along the foot and up the left. Places on it are numbered by the way walked
// from the top left corner, so there is no seam where the walk ends and no
// start at a corner. The line only ever leans in or out a little from where
// it lies; nothing leaves it for the picture.
//
// It is always there and always moving. The music decides how:
//
//   body     long shallow waves, the line at rest. The lows swell them into
//            larger peaks, held sound keeps them fuller, and a beat that is
//            being followed lifts them as it falls
//   fine     shorter ones laid over it by the mids
//   shimmer  small quick ones from the highs, in patches that wander round
//   runs     a blow sends a group of waves each way round from one place, and
//            they die out as they go
//
// This file is the motion alone, the same for every theme but for its temper
// (motion.js). It knows nothing of how the line looks: each theme draws it
// from these numbers in its own way, Dot in stageShaders.js and the others in
// their scenes. Lengths are CSS px. Nothing here allocates once made.

import { inTime } from "../signals.js";

/** Places the line is worked out at, evenly along it. */
export const EDGE_POINTS = 1024;
export const MAX_RUNS = 6;
const N = EDGE_POINTS;
const TAU = Math.PI * 2;
const GOLDEN = 0.61803399;

// Trains of waves: length, share of the layer's height, speed in px a second.
// Longer ones run faster, as on water, so the shape keeps changing as it
// goes instead of sliding along like a pattern.
const BODY = [[660, 1, 128], [430, 0.85, 103], [285, 0.55, 84], [196, 0.3, 69]];
const FINE = [[142, 1, 176], [97, 0.75, 145]];
const SHIMMER = [[58, 1, 310], [41, 0.7, 260]];
const HIGH = 6; // height of the body at rest, of a window 800 px high
const RUN = { fast: 980, long: 118, wide: 105, secs: 1.7 };
const FROM = 0.4; // a blow this strong is worth a run; steady kicks settle below it

// ------------------------------------------------------------------ the path

// One corner, from the straight before it to the straight after. It bends
// as it is entered and unbends as it is left, so the line's direction and its
// bend are both free of jumps: a circle's arc would start its bend at once,
// and a wave crossing that point would show a kink. Worked out once for a
// curve one unit long that turns from right to down.
const STEPS = 256;
const cornerX = new Float64Array(STEPS + 1);
const cornerY = new Float64Array(STEPS + 1);
/** How far the corner has turned, 0..a quarter, `t` 0..1 of the way through. */
const turned = (t) => (Math.PI / 2) * (t - Math.sin(TAU * t) / TAU);
for (let i = 0; i < STEPS; i++) {
  const a = turned((i + 0.5) / STEPS);
  cornerX[i + 1] = cornerX[i] + Math.cos(a) / STEPS;
  cornerY[i + 1] = cornerY[i] + Math.sin(a) / STEPS;
}
/** Room a corner of length 1 takes along each side. */
const ROOM = cornerX[STEPS];

const between = (table, t) => {
  const f = t * STEPS;
  const i = Math.min(STEPS - 1, f | 0);
  return table[i] + (table[i + 1] - table[i]) * (f - i);
};

/**
 * The line at rest, `inset` px inside a w x h window, into `out`: x, y and
 * the direction inward for every place. Returns its length.
 * @param round how far from a corner its bend begins
 */
export function tracePath(w, h, inset, round, out) {
  const r = Math.max(1, Math.min(round, w / 2 - inset, h / 2 - inset));
  const bend = r / ROOM;
  const across = w - 2 * (inset + r);
  const down = h - 2 * (inset + r);
  const length = 2 * (across + down) + 4 * bend;
  // Each side in turn: where it starts, which way it runs, and its length;
  // the corner after it turns a quarter to the right.
  const sides = [
    [inset + r, inset, 1, 0, across],
    [w - inset, inset + r, 0, 1, down],
    [w - inset - r, h - inset, -1, 0, across],
    [inset, h - inset - r, 0, -1, down],
  ];
  let side = 0;
  let from = 0;
  for (let i = 0; i < N; i++) {
    const at = (i / N) * length;
    while (side < 3 && at - from >= sides[side][4] + bend) from += sides[side++][4] + bend;
    const [x, y, dx, dy, straight] = sides[side];
    const d = at - from;
    let ahead = d; // along the side
    let aside = 0; // and off it, toward the inside
    let a = 0;
    if (d > straight) {
      const t = Math.min(1, (d - straight) / bend);
      ahead = straight + between(cornerX, t) * bend;
      aside = between(cornerY, t) * bend;
      a = turned(t);
    }
    const o = i * 4;
    // Inward is a quarter to the right of the way it runs.
    out[o] = x + dx * ahead - dy * aside;
    out[o + 1] = y + dy * ahead + dx * aside;
    const c = Math.cos(a);
    const s = Math.sin(a);
    out[o + 2] = -(dy * c + dx * s);
    out[o + 3] = dx * c - dy * s;
  }
  return length;
}

// ------------------------------------------------------------------ the wave

const ease = (x, target, rate, dt) => x + (target - x) * (1 - Math.exp(-rate * dt));

/**
 * @param temper the theme's own (motion.js):
 *   gains  how readily the lows, mids and highs move it
 *   pace   how fast it all runs
 *   body   height of the waves at rest, 1 being 6 px
 *   lift   how far a followed beat lifts them
 *   run    how strong the runs are
 *   ripple how many waves a run has in it: 1 a few, near 0 a single hump
 *   lies   how far in from the window's edge the line lies, px
 */
export function createEdgeWave({ gains = [1, 1, 1], pace = 1, body = 1, lift = 1, run = 1, ripple = 1, lies = 10 } = {}) {
  const path = new Float32Array(N * 4);
  const wave = new Float32Array(N * 4);
  const trains = [...BODY, ...FINE, ...SHIMMER].map(([long, share, fast]) => ({ long, share, fast, k: 1, phase: Math.random() * TAU }));
  const runs = Array.from({ length: MAX_RUNS }, () => ({ on: false, at: 0, way: 1, gone: 0, age: 0, s: 0, phase: 0 }));
  // For shaders that need the runs themselves: how far along the line, how
  // strong, which way, how wide.
  const flat = new Float32Array(MAX_RUNS * 4);
  let w = 0;
  let h = 0;
  let length = 1;
  let unit = 1;
  let inset = lies;
  let version = 0;
  let place = 0.62;
  let wander = 0;
  // How the music has the line just now, 0 and up.
  const feel = { low: 0, lifted: 0, hold: 0, mid: 0, high: 0, blow: 0 };
  let lowTo = 0;
  let level = 0;
  let sinceRun = 1;

  function resize(nw, nh) {
    if (nw === w && nh === h) return;
    w = nw;
    h = nh;
    unit = Math.min(1.7, Math.max(0.7, Math.min(w, h) / 800));
    inset = lies * unit;
    length = tracePath(w, h, inset, 96 * unit, path);
    // A whole number of waves goes round, or they wouldn't meet at the end.
    for (const t of trains) t.k = Math.max(1, Math.round(length / (t.long * unit)));
    version++;
  }

  function start(strength) {
    // The engine may give one blow in two parts, the second the rest of it.
    if (sinceRun < 0.12) {
      for (const r of runs) if (r.on && r.age <= sinceRun) r.s = Math.max(r.s, strength);
      return;
    }
    sinceRun = 0;
    // Steps of the golden ratio spread the places without a pattern.
    place = (place + GOLDEN) % 1;
    for (const way of [1, -1]) {
      let r = runs[0];
      let least = Infinity;
      for (const o of runs) {
        const left = o.on ? o.s * (1 - o.age / RUN.secs) : -1;
        if (left < least) {
          least = left;
          r = o;
        }
      }
      r.on = true;
      r.at = place;
      r.way = way;
      r.gone = 0;
      r.age = 0;
      r.s = strength;
    }
  }

  /** How strong a run is by its age: up at once, then dying away. */
  const strengthOf = (r) => r.s * Math.min(1, r.age / 0.07) * (1 - r.age / RUN.secs) ** 1.4;
  const widthOf = (r) => RUN.wide * unit * (0.75 + 0.75 * (r.age / RUN.secs));

  /** Adds one train of waves to a column of `wave`, and its slope to the next. */
  function add(train, high, rate, dt, low, into) {
    train.phase = (train.phase + ((train.fast * pace * rate * unit * dt) / length) * train.k * TAU) % TAU;
    if (high < 1e-3) return;
    // Turned on a little from place to place, rather than asking for a sine each time.
    const step = (TAU * train.k) / N;
    const cs = Math.cos(step);
    const sn = Math.sin(step);
    const steep = high * ((TAU * train.k) / length);
    let s = -Math.sin(train.phase);
    let c = Math.cos(train.phase);
    for (let i = 0, o = into; i < N; i++, o += 4) {
      wave[o] += s * high;
      wave[o + 1] += c * steep;
      const was = s;
      s = s * cs + c * sn;
      c = c * cs - was * sn;
    }
  }

  const self = {
    /** For every place: x, y and the way inward, for the line at rest. Changes with `version`. */
    path,
    /** For every place: how far in the line leans, its slope, how lively it is there, how much of a run is there. */
    wave,
    runs: flat,
    feel,
    get version() {
      return version;
    },
    get length() {
      return length;
    },
    /** How far in from the window's edge the line lies. */
    get inset() {
      return inset;
    },
    /** Scales px to the window's size. */
    get unit() {
      return unit;
    },
    /** How plainly it is to be drawn, 0..1.4: 0 while it's switched off. */
    get level() {
      return level;
    },
    /**
     * @param g the user's response per band
     * @param amount the Edge waves setting, 0 (off) to 2
     */
    step(dt, audio, g, nw, nh, amount) {
      level = amount > 0 ? Math.min(1.4, amount ** 0.6) : 0;
      if (!level) {
        for (const r of runs) r.on = false;
        return;
      }
      resize(nw, nh);
      const beat = inTime(audio);
      const [kick, mid, hat] = audio.hitPulse;

      // The lows' swell comes up within a frame or three and takes half a
      // second to settle, so it is a swell and not a jump.
      lowTo = Math.max(lowTo * Math.exp(-dt / 0.42), Math.min(1.2, (audio.hitEvents[0] + 0.5 * audio.bigHitEvent) * g.low * gains[0]));
      feel.low = ease(feel.low, lowTo, 26, dt);
      feel.lifted = ease(feel.lifted, audio.beatPulse * beat * lift * g.I, 24, dt);
      feel.hold = ease(feel.hold, Math.min(1.3, (audio.swell * 1.1 + audio.energy * 0.3) * g.I), 3, dt);
      feel.mid = ease(feel.mid, Math.min(1.3, (audio.bands[1] * 0.75 + audio.change * 0.5 + mid * 0.5) * g.mid * gains[1]), 7, dt);
      feel.high = ease(feel.high, Math.min(1.3, (audio.bands[2] * 0.7 + hat * 0.8) * g.high * gains[2]), 11, dt);
      feel.blow = Math.max(feel.blow * Math.exp(-dt / 0.5), Math.min(1, audio.bigHit * g.I));
      sinceRun += dt;
      if (audio.bigHit >= FROM && audio.bigHitEvent > 0) start(Math.min(1.2, audio.bigHit * g.I * run));
      for (const r of runs) {
        if (!r.on) continue;
        r.age += dt;
        r.gone += dt * RUN.fast * unit * (0.6 + 0.4 * pace);
        if (r.age >= RUN.secs) r.on = false;
      }

      // A swell and a beat that fall together are one, not two.
      const up = Math.max(2.3 * feel.low, 1.5 * feel.lifted);
      const size = unit * amount;
      const bodyHigh = (HIGH * body * size * (0.8 + 0.95 * feel.hold + up)) / 1.9;
      const quick = 0.7 + 0.55 * feel.hold + 0.35 * audio.change;
      wave.fill(0);
      let t = 0;
      for (; t < BODY.length; t++) add(trains[t], bodyHigh * trains[t].share, quick, dt, 0, 0);
      const fineHigh = 2.5 * size * feel.mid;
      for (; t < BODY.length + FINE.length; t++) add(trains[t], fineHigh * trains[t].share, quick, dt, 0, 0);
      // The shimmer is laid down apart first, then let through in patches.
      wander = (wander + dt * 0.045 * pace) % 1;
      for (; t < trains.length; t++) add(trains[t], 1.7 * size * feel.high * trains[t].share, 1, dt, 0, 2);
      const patches = 3;
      const ps = (TAU * patches) / N;
      const deep = inset - 2 * unit; // it may lean out as far as the window's edge
      const most = 27 * unit * (0.55 + 0.45 * Math.min(2, amount));
      for (let i = 0, o = 0; i < N; i++, o += 4) {
        const p = 0.5 + 0.5 * Math.sin(i * ps - wander * TAU * patches);
        const here = p * p;
        wave[o] += wave[o + 2] * here;
        wave[o + 1] += wave[o + 3] * here;
        wave[o + 2] = here * feel.high;
        wave[o + 3] = 0;
      }
      for (let j = 0; j < MAX_RUNS; j++) {
        const r = runs[j];
        const s = r.on ? strengthOf(r) : 0;
        const wide = widthOf(r);
        const at = (((r.at * length + r.way * r.gone) % length) + length) % length;
        flat[j * 4] = at;
        flat[j * 4 + 1] = s * level;
        flat[j * 4 + 2] = r.way;
        flat[j * 4 + 3] = wide;
        if (s < 0.01) continue;
        const high = 13 * size * s;
        const k = (TAU / (RUN.long * unit)) * ripple;
        const reach = Math.ceil(((wide * 2.6) / length) * N);
        const mid = Math.round((at / length) * N);
        for (let i = -reach; i <= reach; i++) {
          const o = (((mid + i) % N) + N) % N;
          let d = (o / N) * length - at;
          d -= Math.round(d / length) * length;
          const e = Math.exp(-(d / wide) * (d / wide));
          // A crest in front, smaller ones after it.
          const x = d * r.way * k;
          wave[o * 4] += high * e * Math.cos(x);
          wave[o * 4 + 1] -= high * e * (Math.sin(x) * k * r.way + ((2 * d) / (wide * wide)) * Math.cos(x));
          wave[o * 4 + 3] = Math.min(1.2, wave[o * 4 + 3] + s * e);
        }
      }
      // Never far from where it lies, however much comes together.
      for (let o = 0; o < N * 4; o += 4) {
        const x = wave[o] / (wave[o] > 0 ? most : deep);
        const less = 1 / Math.sqrt(1 + x * x);
        wave[o] *= less;
        wave[o + 1] *= less * less * less;
        wave[o + 2] = Math.min(1, wave[o + 2] + wave[o + 3]);
      }
    },
  };
  return self;
}

/**
 * For a theme whose line is made of lights: a matrix along the whole edge,
 * `rows` deep, on a grid that fits the window. Four numbers a light: x, y, the
 * place on the line it is nearest to, and how far in from there, px.
 */
export function layLights(w, h, pitch, rows, path) {
  const across = Math.max(2 * rows, Math.round(w / pitch));
  const down = Math.max(2 * rows, Math.round(h / pitch));
  const out = new Float32Array(8 * rows * (across + down - 2 * rows));
  let n = 0;
  for (let j = 0; j < down; j++) {
    for (let i = 0; i < across; i++) {
      if (Math.min(i, across - 1 - i, j, down - 1 - j) >= rows) continue;
      const x = ((i + 0.5) * w) / across;
      const y = ((j + 0.5) * h) / down;
      let best = 0;
      let least = Infinity;
      const look = (from, to, by) => {
        for (let k = from; k <= to; k += by) {
          const o = ((k + N) % N) * 4;
          const d = (path[o] - x) ** 2 + (path[o + 1] - y) ** 2;
          if (d < least) {
            least = d;
            best = (k + N) % N;
          }
        }
      };
      look(0, N - 1, 16);
      look(best - 15, best + 15, 1);
      const o = best * 4;
      out[n++] = x;
      out[n++] = y;
      out[n++] = best;
      out[n++] = (x - path[o]) * path[o + 2] + (y - path[o + 1]) * path[o + 3];
    }
  }
  return out;
}

// ------------------------------------------------------------------- shaders

/** The line for a shader; a place on it goes by its number. */
export const EDGE = `
uniform sampler2D uEdgeTex;   // row 0: x, y and the way inward at rest; row 1: the wave
uniform float uEdgeLong;      // once round, px
uniform float uEdgeLies;      // how far in from the window's edge the line lies, px
uniform float uEdgeUnit;      // px to one of a window 800 high
uniform float uEdgeLevel;     // how plainly it is drawn, 1 as set by default
uniform vec4 uEdgeFeel;       // swell of the lows and the beat; held sound; highs; the last blow
uniform vec4 uEdgeRuns[${MAX_RUNS}]; // how far along each is; its strength; which way; its width
const int PLACES = ${N};
vec4 edgeRest(int i) { return texelFetch(uEdgeTex, ivec2((i + PLACES) % PLACES, 0), 0); }
vec4 edgeWave(int i) { return texelFetch(uEdgeTex, ivec2((i + PLACES) % PLACES, 1), 0); }
`;

/** What shaders read the line from. */
export function createEdgeTexture(gl, edge) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, N, 2, 0, gl.RGBA, gl.FLOAT, null);
  for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.NEAREST);
  for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
  let version = -1;
  return {
    /** Hands it the line as it is now. */
    update() {
      gl.bindTexture(gl.TEXTURE_2D, tex);
      if (version !== edge.version) {
        version = edge.version;
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, N, 1, gl.RGBA, gl.FLOAT, edge.path);
      }
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 1, N, 1, gl.RGBA, gl.FLOAT, edge.wave);
    },
    /** Gives it to a program that has EDGE in it. It takes texture unit 3. */
    set(p) {
      const f = edge.feel;
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.activeTexture(gl.TEXTURE0);
      gl.uniform1i(p.u.uEdgeTex, 3);
      gl.uniform1f(p.u.uEdgeLong, edge.length);
      gl.uniform1f(p.u.uEdgeLies, edge.inset);
      gl.uniform1f(p.u.uEdgeUnit, edge.unit);
      gl.uniform1f(p.u.uEdgeLevel, edge.level);
      gl.uniform4f(p.u.uEdgeFeel, Math.max(f.low, f.lifted), f.hold, f.high, f.blow);
      gl.uniform4fv(p.u.uEdgeRuns, edge.runs);
    },
  };
}
