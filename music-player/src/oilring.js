// Iridescent "oil slick" ring around the album art — a dark, organically
// wobbling blob body with a rotating iridescent rim, like the sheen at the
// thin edge of oil on water (or the classic "oil in a speaker cone" visual
// toy). Blob size itself never changes; treble drives how far the outline
// wobbles/protrudes beyond that fixed base size (small/fast/sharp, its
// role per doc §27) and also drives the rim's brightness *and* rotation
// speed — a shimmer that speeds up on highs reads as "fast/sharp" the way
// a purely brighter-but-same-speed rim wouldn't. (Wobble was originally
// bass-driven; moved to treble per feedback that everything read as
// bass-reactive.)
//
// Rim is constrained to 3 hues (magenta/cyan/gold) rather than a full
// rainbow sweep — doc §27: "constrain the palette to 2-3 hues for
// anything additively blended... a wide rainbow sums toward muddy
// gray-brown instead." This supersedes the full-rainbow version from
// before that guidance existed.
//
// Self-contained: creates its own canvas and inserts it into #stage
// (behind #art-sharp, above #art-blur — same stacking context, DOM order
// controls it), so no index.html/style.css changes were needed for this.

const POINTS = 64;
const BASE_RADIUS = 210; // bigger than the 320px/2 album-art half-width, so it peeks out around the edges
const LOBES = [2, 3, 5]; // multiple summed wobble frequencies for an organic, non-circular outline
const SMOOTHING = 0.15;
const RIM_HUES = [320, 190, 45]; // magenta, cyan, gold — 3-hue constraint instead of a full rainbow sweep

export function initOilRing(getBands, getBigHit) {
  const stage = document.getElementById("stage");
  const artBlur = document.getElementById("art-blur");
  if (!stage) return;

  const canvas = document.createElement("canvas");
  canvas.id = "oil-ring";
  canvas.style.position = "absolute";
  canvas.style.top = "50%";
  canvas.style.left = "50%";
  canvas.style.transform = "translate(-50%, -50%)";
  canvas.style.pointerEvents = "none";

  // Insert right after art-blur so it paints behind art-sharp (the sharp
  // foreground art) but above the blurred background.
  if (artBlur && artBlur.nextSibling) {
    stage.insertBefore(canvas, artBlur.nextSibling);
  } else {
    stage.appendChild(canvas);
  }

  const size = (BASE_RADIUS + 40) * 2;
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  const cx = size / 2;
  const cy = size / 2;
  const supportsConic = typeof ctx.createConicGradient === "function";

  let smoothedTreble = 0;
  let rotation = 0;
  let lastT = null;

  function frame(t) {
    const { treble } = getBands();
    const bigHit = getBigHit ? getBigHit() : 0;
    smoothedTreble += (treble - smoothedTreble) * SMOOTHING;

    ctx.clearRect(0, 0, size, size);

    // Wobbly blob outline: base circle plus a few summed sine lobes.
    // Wobble amplitude ("tentacles") grows with treble — small/fast/sharp
    // per doc §27 — with a brief extra kick on a real peak, gated to
    // bigHit so it stays a punctuation mark, not a constant jitter. Blob
    // base size (BASE_RADIUS) never changes — only how far the outline
    // reaches beyond it.
    const points = [];
    const wobbleAmp = 6 + smoothedTreble * 22 + bigHit * 14;
    for (let i = 0; i < POINTS; i++) {
      const angle = (i / POINTS) * Math.PI * 2;
      let r = BASE_RADIUS;
      for (const lobe of LOBES) {
        r += Math.sin(angle * lobe + t * 0.0002 * lobe + lobe * 1.7) * wobbleAmp;
      }
      points.push([cx + Math.cos(angle) * r, cy + Math.sin(angle) * r]);
    }

    // Smooth closed loop through the points: each original point is used
    // as a quadratic control point, with midpoints as the actual curve
    // path — standard technique for a smooth blob outline with no sharp
    // corners at the sample points.
    ctx.beginPath();
    const last = points[POINTS - 1];
    ctx.moveTo((points[0][0] + last[0]) / 2, (points[0][1] + last[1]) / 2);
    for (let i = 0; i < POINTS; i++) {
      const next = points[(i + 1) % POINTS];
      const midX = (points[i][0] + next[0]) / 2;
      const midY = (points[i][1] + next[1]) / 2;
      ctx.quadraticCurveTo(points[i][0], points[i][1], midX, midY);
    }
    ctx.closePath();

    // Dark, oily fill — near-black with a faint depth gradient rather than
    // flat black.
    const fillGrad = ctx.createRadialGradient(cx, cy, BASE_RADIUS * 0.2, cx, cy, BASE_RADIUS * 1.05);
    fillGrad.addColorStop(0, "rgba(18, 14, 22, 0.92)");
    fillGrad.addColorStop(0.7, "rgba(8, 6, 10, 0.95)");
    fillGrad.addColorStop(1, "rgba(0, 0, 0, 0.97)");
    ctx.fillStyle = fillGrad;
    ctx.fill();

    // Iridescent rim: a rotating 3-hue conic gradient stroked along the
    // same wobbly outline. Treble drives both brightness *and* rotation
    // speed — a shimmer that noticeably speeds up on highs, not just one
    // that gets brighter at a fixed speed.
    if (supportsConic) {
      const dt = lastT === null ? 0 : t - lastT;
      lastT = t;
      rotation += (0.0003 + smoothedTreble * 0.0025) * dt;

      const rim = ctx.createConicGradient(rotation, cx, cy);
      const alpha = 0.25 + smoothedTreble * 0.45 + bigHit * 0.3;
      const stopsPerHue = 3;
      const totalStops = RIM_HUES.length * stopsPerHue;
      for (let i = 0; i <= totalStops; i++) {
        const hue = RIM_HUES[Math.floor(i / stopsPerHue) % RIM_HUES.length];
        rim.addColorStop(i / totalStops, `hsla(${hue}, 85%, 62%, ${alpha})`);
      }
      ctx.strokeStyle = rim;
      ctx.lineWidth = 2 + smoothedTreble * 5 + bigHit * 4;
      ctx.stroke();
    }

    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}
