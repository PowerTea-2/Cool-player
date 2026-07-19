// Edge effects — doc §29: thin streaks from the screen edge that snap
// inward toward the album art on a beat ("clawing toward the middle, like
// a car speeding up"), paired with a vignette pulse (edges briefly darken,
// snap back). Both reinforce the same inward-converging read as the rest
// of this design (album art pumping forward, streaks pulling in) — nothing
// here flies outward.
//
// Streak reach/opacity is driven by a continuously-tracked, smoothed bass
// envelope (its own attack/release, same pattern as pulse.js/particles.js)
// rather than solely gating on the discrete big-hit pulse. The big-hit
// pulse still layers an extra kick on top for real peaks, but there's
// always a baseline reacting to the ongoing beat range — this is what
// fixes streaks reading as a "1-frame" flash: previously they only existed
// for the ~150ms of bigHit's own fast decay after a threshold crossing,
// with nothing in between hits. Now they ease in and out continuously.
//
// Radial blur-along-length is approximated cheaply: several parallel
// strokes along the same angle at decreasing opacity/length, rather than
// true per-pixel radial sampling — good enough for the "reads as speed,
// not a shape animation" goal at a fraction of the cost.

const NUM_STREAKS = 16;
const STOP_RADIUS = 260; // streaks halt here, just outside the oil ring, rather than overlapping the album art
const TRAIL_COPIES = 4;

const BASS_SMOOTH_ATTACK = 0.3; // fast-ish rise so streaks still feel reactive
const BASS_SMOOTH_RELEASE = 0.045; // slow fall — this is the "go in smooth" part
const JITTER_RISE_THRESHOLD = 0.35; // re-jitter angles on a clear rise past this level
const JITTER_LATCH_LOW = 0.15;

export function initEdgeEffects(getBands, getBigHit) {
  const canvas = document.createElement("canvas");
  canvas.id = "edge-streaks";
  canvas.style.position = "fixed";
  canvas.style.inset = "0";
  canvas.style.zIndex = "4"; // above fireflies(3)/starfield(2), below UI(5)
  canvas.style.pointerEvents = "none";
  document.body.appendChild(canvas);

  const scrim = document.getElementById("scrim");
  const ctx = canvas.getContext("2d");

  function resize() {
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
  }
  window.addEventListener("resize", resize);
  resize();

  const streaks = Array.from({ length: NUM_STREAKS }, (_, i) => spawnStreak(i));

  function spawnStreak(i) {
    const baseAngle = (i / NUM_STREAKS) * Math.PI * 2;
    return jitterStreak(baseAngle);
  }

  function jitterStreak(baseAngle) {
    const jitterFrac = 0.1 + Math.random() * 0.05; // ±10-15%
    return {
      baseAngle,
      angle: baseAngle + (Math.random() - 0.5) * 2 * jitterFrac,
      lengthMul: 1 + (Math.random() - 0.5) * 2 * jitterFrac,
    };
  }

  let smoothedBass = 0;
  let latched = false;

  function frame() {
    const cx = window.innerWidth / 2;
    const cy = window.innerHeight / 2;
    const maxReach = Math.hypot(cx, cy);

    const rawBass = getBands ? getBands().bass : 0;
    const bigHit = getBigHit ? getBigHit() : 0;
    const rate = rawBass > smoothedBass ? BASS_SMOOTH_ATTACK : BASS_SMOOTH_RELEASE;
    smoothedBass += (rawBass - smoothedBass) * rate;

    // Combined drive: continuous smoothed-bass baseline plus an extra kick
    // from real peaks on top — same tiering idea as albumImpact.js/particles.js.
    const drive = Math.min(1, smoothedBass * 0.8 + bigHit * 0.6);

    if (smoothedBass > JITTER_RISE_THRESHOLD && !latched) {
      for (const s of streaks) {
        const rejittered = jitterStreak(s.baseAngle);
        s.angle = rejittered.angle;
        s.lengthMul = rejittered.lengthMul;
      }
      latched = true;
    } else if (smoothedBass < JITTER_LATCH_LOW) {
      latched = false;
    }

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    if (drive > 0.015) {
      for (const s of streaks) {
        const dx = Math.cos(s.angle);
        const dy = Math.sin(s.angle);
        const outerR = maxReach;
        const innerR = STOP_RADIUS + (outerR - STOP_RADIUS) * (1 - drive) * s.lengthMul;

        const ox = cx + dx * outerR;
        const oy = cy + dy * outerR;

        for (let c = 0; c < TRAIL_COPIES; c++) {
          const t = c / TRAIL_COPIES;
          const copyInnerR = innerR + (outerR - innerR) * t * 0.5;
          const ix = cx + dx * copyInnerR;
          const iy = cy + dy * copyInnerR;
          const alpha = drive * (1 - t) * 0.35;

          ctx.strokeStyle = `hsla(210, 60%, 85%, ${alpha.toFixed(3)})`;
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(ox, oy);
          ctx.lineTo(ix, iy);
          ctx.stroke();
        }
      }
    }

    if (scrim) {
      const edgeAlpha = 0.55 + drive * 0.35;
      scrim.style.background = `radial-gradient(ellipse at center, rgba(0, 0, 0, 0.1) 0%, rgba(0, 0, 0, ${edgeAlpha.toFixed(2)}) 100%)`;
    }

    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}
