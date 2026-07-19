// Wisp fireflies that pool near the bottom of the screen and bounce upward
// on mid-range energy (like a soft particle visualizer), glowing brighter
// on treble/high energy. Bass drives a separate effect (see pulse.js) —
// splitting the spectrum this way is what lets bounce and glow react to
// different parts of the music instead of both just tracking one blended
// "amplitude" — doc §27's "give each frequency range its own visual job."
//
// Two smoothing layers fix the earlier "twitchy" look:
//   1. Shared smoothed mid/treble values ease toward the raw polled value
//      each frame (get_bands only updates every ~33ms over IPC; snapping
//      to it directly every render frame is what caused the jitter).
//   2. Each particle's own bounce height is an envelope follower (fast
//      attack, slow release) around the smoothed mid value, not a direct
//      1:1 mapping — gives a natural jump-and-settle rather than a twitch.
//
// Hue is drawn from the same 3-hue set as the oil ring (magenta/cyan/gold)
// rather than a continuous spread — doc §27's palette constraint, applied
// consistently across the whole screen rather than just the ring, so nothing
// reads as an unconstrained rainbow sitting next to a disciplined one.
//
// This canvas sits transparently over the album art, so the classic
// "leave a translucent rect instead of clearing" trail trick would slowly
// paint the whole layer opaque-black over time instead of fading — hence
// the small per-particle trail array below instead of that shortcut.

const COUNT = 60;
const TRAIL_LENGTH = 4;
const SMOOTHING = 0.15; // higher = snappier, lower = smoother
const BOUNCE_ATTACK = 0.35; // how fast a particle jumps up on mid-range energy
const BOUNCE_RELEASE = 0.06; // how slowly it settles back down
const MAX_BOUNCE = 90; // px, at full mid energy and multiplier 1.0
const HUES = [320, 190, 45]; // magenta, cyan, gold — matches oilring.js's RIM_HUES

export function initFireflies(getBands, getBigHit) {
  const canvas = document.getElementById("fireflies");
  const ctx = canvas.getContext("2d");

  function resize() {
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
  }
  window.addEventListener("resize", resize);
  resize();

  const flies = Array.from({ length: COUNT }, spawn);
  let smoothedMid = 0;
  let smoothedTreble = 0;

  function spawn() {
    return {
      baseX: Math.random() * window.innerWidth,
      baseY: window.innerHeight - 10 - Math.random() * 50, // pooled near the bottom
      wobblePhase: Math.random() * Math.PI * 2,
      wobbleSpeed: 0.2 + Math.random() * 0.3,
      size: 0.6 + Math.random() * 0.8, // tiny core — a wisp, not a blob
      hue: HUES[Math.floor(Math.random() * HUES.length)],
      bounceMultiplier: 0.6 + Math.random() * 0.8, // organic, not perfectly synced
      driftX: (Math.random() - 0.5) * 0.08,
      height: 0, // current bounce offset, eased toward target each frame
      trail: [],
    };
  }

  function frame(t) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const { mid, treble } = getBands();
    const bigHit = getBigHit ? getBigHit() : 0;
    smoothedMid += (mid - smoothedMid) * SMOOTHING;
    smoothedTreble += (treble - smoothedTreble) * SMOOTHING;

    for (const fly of flies) {
      const target = smoothedMid * fly.bounceMultiplier * MAX_BOUNCE;
      const rate = target > fly.height ? BOUNCE_ATTACK : BOUNCE_RELEASE;
      fly.height += (target - fly.height) * rate;

      const wobble = Math.sin(t * 0.001 * fly.wobbleSpeed + fly.wobblePhase) * 6;
      fly.baseX += fly.driftX;
      if (fly.baseX > window.innerWidth + 20) fly.baseX = -20;
      if (fly.baseX < -20) fly.baseX = window.innerWidth + 20;

      const x = fly.baseX + wobble;
      const y = fly.baseY - fly.height;

      fly.trail.push({ x, y });
      if (fly.trail.length > TRAIL_LENGTH) fly.trail.shift();

      // Treble drives brightness — size barely moves, keeping these read
      // as tiny sparkles rather than pulsing orbs. A real peak (bigHit)
      // adds a brief extra kick on top, same signal the oil ring and
      // album art react to, so a big moment reads across the whole screen
      // together rather than each layer noticing it independently.
      const brightness = 0.3 + smoothedTreble * 0.6 + bigHit * 0.3;
      const coreSize = fly.size * (1 + smoothedTreble * 0.5 + bigHit * 0.3);

      fly.trail.forEach((point, i) => {
        const isHead = i === fly.trail.length - 1;
        const trailT = (i + 1) / fly.trail.length; // 0 (oldest) -> 1 (current)
        const radius = coreSize * (0.4 + trailT * 0.6);

        if (isHead) {
          // Only the current position gets the soft glow gradient — one
          // gradient per fly per frame, keeps this cheap.
          const alpha = brightness * 0.9;
          const glowRadius = radius * 5;
          const grad = ctx.createRadialGradient(x, y, 0, x, y, glowRadius);
          grad.addColorStop(0, `hsla(${fly.hue}, 90%, 85%, ${alpha})`);
          grad.addColorStop(0.4, `hsla(${fly.hue}, 90%, 75%, ${alpha * 0.4})`);
          grad.addColorStop(1, `hsla(${fly.hue}, 90%, 75%, 0)`);
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(x, y, glowRadius, 0, Math.PI * 2);
          ctx.fill();
        } else {
          // Trailing points are cheap flat-alpha dots, no gradient — this
          // is what gives the little flight-tail without tanking perf.
          const alpha = brightness * trailT * 0.35;
          ctx.fillStyle = `hsla(${fly.hue}, 90%, 80%, ${alpha})`;
          ctx.beginPath();
          ctx.arc(point.x, point.y, radius, 0, Math.PI * 2);
          ctx.fill();
        }
      });
    }

    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}
