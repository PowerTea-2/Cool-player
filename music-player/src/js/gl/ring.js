// Bar placement on a squircle (superellipse, n = 4.6 — must match SQN in
// shaders.js). Bars are spaced evenly by arc length, lows at the bottom,
// sweeping up both sides as mirror images and meeting at the top.

const N = 4.6;
const SAMPLES = 4096;

function point(theta) {
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  const x = Math.sign(c) * Math.pow(Math.abs(c), 2 / N);
  const y = Math.sign(s) * Math.pow(Math.abs(s), 2 / N);
  return [x, y];
}

function normal(x, y) {
  const gx = Math.sign(x) * Math.pow(Math.abs(x), N - 1);
  const gy = Math.sign(y) * Math.pow(Math.abs(y), N - 1);
  const l = Math.hypot(gx, gy) || 1;
  return [gx / l, gy / l];
}

/**
 * @param {number} total bar count (even). Returns { count, half, statics }
 * where statics holds per instance: baseX, baseY, normalX, normalY, t.
 */
export function buildRing(total) {
  const half = Math.max(8, Math.round(total / 2));
  // Arc-length table for the half sweep from bottom (theta = pi/2, y-down)
  // clockwise to top (theta = 3pi/2).
  const pts = [];
  const cum = [0];
  for (let i = 0; i <= SAMPLES; i++) {
    const th = Math.PI / 2 + (i / SAMPLES) * Math.PI;
    pts.push(point(th));
    if (i > 0) {
      const [ax, ay] = pts[i - 1];
      const [bx, by] = pts[i];
      cum.push(cum[i - 1] + Math.hypot(bx - ax, by - ay));
    }
  }
  const len = cum[SAMPLES];
  const statics = new Float32Array(half * 2 * 5);
  let j = 0;
  for (let side = 0; side < 2; side++) {
    let k = 0;
    for (let i = 0; i < half; i++) {
      const target = ((i + 0.5) / half) * len;
      while (k < SAMPLES && cum[k + 1] < target) k++;
      const f = (target - cum[k]) / Math.max(1e-9, cum[k + 1] - cum[k]);
      let x = pts[k][0] + (pts[k + 1][0] - pts[k][0]) * f;
      const y = pts[k][1] + (pts[k + 1][1] - pts[k][1]) * f;
      if (side === 1) x = -x; // mirror
      const [nx, ny] = normal(x, y);
      statics.set([x, y, nx, ny, i / (half - 1)], j * 5);
      j++;
    }
  }
  return { count: half * 2, half, statics };
}
