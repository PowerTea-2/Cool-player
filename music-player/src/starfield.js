// Ambient starfield background — doc §30: fills quiet passages with subtle
// life instead of nothing happening until a beat lands, so loud moments
// have something to build from. This is the direct dynamic-range
// application of §27's core principle, for the background layer
// specifically.
//
// Two timescales per star, not one — this is what makes it read as an
// actual "buildup" rather than just flickering with the instant signal:
//   - fast: the star's own frequency band, read every frame (instant glint)
//   - slow: a 5-15s rolling average of overall loudness, raising the whole
//     field's baseline brightness/density as a track's energy trends up
//
// Frequency-to-vertical-third mapping (bass bottom, mids middle, highs
// top) mirrors the standard spectrogram/waterfall convention.
//
// Rendered behind the fireflies/oil-ring/edge-streaks layers — near-white/
// pale blue only, deliberately not the foreground accent palette, so it
// reads as background rather than competing with them for attention.

const NUM_STARS = 260;
const TREND_DECAY = 0.995; // ~5-15s rolling average of loudness, per frame at ~60fps
const RARE_STREAK_CHANCE_PER_HIT = 0.12; // genuinely rare — an easter egg, not a mechanic

export function initStarfield(getBands, getBigHit) {
  const canvas = document.createElement("canvas");
  canvas.id = "starfield";
  canvas.style.position = "fixed";
  canvas.style.inset = "0";
  canvas.style.zIndex = "2"; // behind fireflies(3)/edge-streaks(4), above the scrim(1)/art(0)
  canvas.style.pointerEvents = "none";
  document.body.insertBefore(canvas, document.getElementById("scrim")?.nextSibling ?? null);

  const ctx = canvas.getContext("2d");

  function resize() {
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
  }
  window.addEventListener("resize", resize);
  resize();

  const stars = Array.from({ length: NUM_STARS }, spawnStar);
  let trendEnergy = 0;
  let lastHitSeen = 0;
  let streaks = [];

  function spawnStar() {
    const band = Math.floor(Math.random() * 3); // 0=bass(bottom) 1=mid(middle) 2=treble(top)
    const thirdHeight = window.innerHeight / 3;
    const bandTop = (2 - band) * thirdHeight; // band 0 -> bottom third, band 2 -> top third
    return {
      x: Math.random() * window.innerWidth,
      y: bandTop + Math.random() * thirdHeight,
      band,
      brightness: 0,
      size: 0.6 + Math.random() * 1.2,
    };
  }

  function frame() {
    const { bass, mid, treble } = getBands();
    const bandEnergies = [bass, mid, treble];
    const rms = (bass + mid + treble) / 3;
    trendEnergy = trendEnergy * TREND_DECAY + rms * (1 - TREND_DECAY);

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    for (const star of stars) {
      const bandEnergy = bandEnergies[star.band];
      const target = Math.min(1, bandEnergy * 0.7 + trendEnergy * 0.3);
      const rate = target > star.brightness ? 8 : 1.5;
      // dt approximated at a steady ~16ms/frame rather than measured — a
      // simplification against the doc's `update_star(..., dt)` signature,
      // fine here since this only affects attack/decay feel, not correctness.
      star.brightness += (target - star.brightness) * rate * 0.016;

      if (star.brightness > 0.02) {
        ctx.fillStyle = `hsla(200, 40%, 92%, ${star.brightness.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(star.x, star.y, star.size, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Rare streak easter egg: on a fresh big-hit rising edge, small chance
    // one star gets a brief streak across the field.
    const bigHit = getBigHit ? getBigHit() : 0;
    if (bigHit > 0.9 && lastHitSeen <= 0.9 && Math.random() < RARE_STREAK_CHANCE_PER_HIT) {
      const star = stars[Math.floor(Math.random() * stars.length)];
      streaks.push({ x: star.x, y: star.y, angle: Math.random() * Math.PI * 2, life: 1 });
    }
    lastHitSeen = bigHit;

    streaks = streaks.filter((s) => s.life > 0);
    for (const s of streaks) {
      const len = 60 * s.life;
      ctx.strokeStyle = `hsla(200, 60%, 95%, ${(s.life * 0.5).toFixed(3)})`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(s.x, s.y);
      ctx.lineTo(s.x + Math.cos(s.angle) * len, s.y + Math.sin(s.angle) * len);
      ctx.stroke();
      s.life -= 0.05;
    }

    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}
