// Ambient starfield driven by per-band movement, brightness, and scale.
// Stars live in frequency thirds (bass bottom, mids middle, treble top), but
// hits are judged against each band's own recent motion so high percussion
// can visibly ripple the field instead of being drowned out by bass.

const NUM_STARS = 300;
const DISPLACEMENT_SCALE = 14;
const BRIGHTNESS_KICK = 1.7;
const SCALE_KICK = 1.3;
const RARE_STREAK_CHANCE_PER_HIT = 0.08;
const MAX_CANVAS_DPR = 2;

function spring(value, velocity, target, dt, stiffness = 48, damping = 10) {
  const force = (target - value) * stiffness - velocity * damping;
  velocity += force * dt;
  value += velocity * dt;
  return [value, velocity];
}

export function initStarfield(getBands, getBigHit) {
  const canvas = document.createElement("canvas");
  canvas.id = "starfield";
  canvas.style.position = "fixed";
  canvas.style.inset = "0";
  canvas.style.zIndex = "2";
  canvas.style.pointerEvents = "none";
  document.body.insertBefore(canvas, document.getElementById("scrim")?.nextSibling ?? null);

  const ctx = canvas.getContext("2d", { alpha: true, desynchronized: true });
  const stars = [];
  let trendEnergy = 0;
  let previous = { bass: 0, mid: 0, treble: 0 };
  let lastHitSeen = 0;
  let streaks = [];
  let last = performance.now();

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, MAX_CANVAS_DPR);
    canvas.width = Math.floor(window.innerWidth * dpr);
    canvas.height = Math.floor(window.innerHeight * dpr);
    canvas.style.width = `${window.innerWidth}px`;
    canvas.style.height = `${window.innerHeight}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    stars.length = 0;
    for (let i = 0; i < NUM_STARS; i += 1) stars.push(spawnStar());
  }
  window.addEventListener("resize", resize);

  function spawnStar() {
    const band = Math.floor(Math.random() * 3);
    const thirdHeight = window.innerHeight / 3;
    const bandTop = (2 - band) * thirdHeight;
    const baseX = Math.random() * window.innerWidth;
    const baseY = bandTop + Math.random() * thirdHeight;
    return {
      baseX, baseY, x: baseX, y: baseY, vx: 0, vy: 0,
      band,
      idlePhase: Math.random() * Math.PI * 2,
      brightness: { value: 0, velocity: 0 },
      scale: { value: 1, velocity: 0 },
      size: 0.6 + Math.random() * 1.3,
    };
  }
  resize();

  function onBandHit(star, strength) {
    const angle = star.idlePhase;
    star.x += Math.cos(angle) * strength * DISPLACEMENT_SCALE;
    star.y += Math.sin(angle) * strength * DISPLACEMENT_SCALE;
    star.brightness.velocity += strength * BRIGHTNESS_KICK;
    star.scale.velocity += strength * SCALE_KICK;
  }

  function frame(now) {
    const dt = Math.min(0.033, (now - last) / 1000 || 0.016);
    last = now;
    const bands = getBands ? getBands() : { bass: 0, mid: 0, treble: 0 };
    const bass = bands.bass || 0;
    const mid = bands.mid || 0;
    const treble = bands.treble || 0;
    const bassHit = Math.max(0, bass - previous.bass);
    const midHit = Math.max(0, mid - previous.mid);
    const trebleHit = Math.max(0, treble - previous.treble);
    const rms = (bass + mid + treble) / 3;
    trendEnergy += (rms - trendEnergy) * (1 - Math.exp(-dt / 6));

    ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
    ctx.globalCompositeOperation = "lighter";

    for (const star of stars) {
      const bandEnergy = star.band === 0 ? bass : star.band === 1 ? mid : treble;
      const hit = star.band === 0 ? bassHit : star.band === 1 ? midHit : trebleHit;
      if (hit > 0.16) onBandHit(star, hit);
      star.idlePhase += (0.18 + trendEnergy * 0.9) * dt;
      star.baseX += Math.cos(star.idlePhase) * (0.15 + trendEnergy * 0.45) * dt;
      star.baseY += Math.sin(star.idlePhase * 0.73) * (0.12 + trendEnergy * 0.35) * dt;
      [star.x, star.vx] = spring(star.x, star.vx, star.baseX, dt);
      [star.y, star.vy] = spring(star.y, star.vy, star.baseY, dt);
      [star.brightness.value, star.brightness.velocity] = spring(star.brightness.value, star.brightness.velocity, trendEnergy * 0.38 + bandEnergy * 0.22, dt, 36, 9);
      [star.scale.value, star.scale.velocity] = spring(star.scale.value, star.scale.velocity, 1, dt, 55, 9);

      const brightness = Math.max(0, Math.min(1, star.brightness.value));
      if (brightness > 0.015) {
        const radius = star.size * Math.max(0.35, star.scale.value);
        ctx.fillStyle = `hsla(205, 42%, 92%, ${(brightness * 0.72).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(star.x, star.y, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalCompositeOperation = "source-over";

    const bigHit = getBigHit ? getBigHit() : 0;
    if (bigHit > 0.9 && lastHitSeen <= 0.9 && Math.random() < RARE_STREAK_CHANCE_PER_HIT) {
      const star = stars[Math.floor(Math.random() * stars.length)];
      streaks.push({ x: star.x, y: star.y, angle: Math.random() * Math.PI * 2, life: 1 });
    }
    lastHitSeen = bigHit;

    streaks = streaks.filter((s) => s.life > 0);
    for (const s of streaks) {
      const len = 80 * s.life;
      ctx.strokeStyle = `hsla(205, 70%, 96%, ${(s.life * 0.45).toFixed(3)})`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(s.x, s.y);
      ctx.lineTo(s.x + Math.cos(s.angle) * len, s.y + Math.sin(s.angle) * len);
      ctx.stroke();
      s.life -= dt * 2.4;
    }

    previous.bass = bass;
    previous.mid = mid;
    previous.treble = treble;
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}
