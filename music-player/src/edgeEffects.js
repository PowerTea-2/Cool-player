// Square “Trap Nation” bar visualizer — replaces the old inward edge
// streaks. Bar height follows continuous bass/mid/treble magnitude, while a
// separate glow flash is kicked by per-band onsets from the backend's
// whitened spectral-flux detector. The perimeter is mirrored low-to-high in
// both directions so the shape reads as intentional and balanced.

const HALF_BAR_COUNT = 28;
const BAR_COUNT = HALF_BAR_COUNT * 2;
const CORNER_RADIUS = 42;
const ART_RING_GAP = 54;
const ATTACK = 22;
const DECAY = 7;
const FLASH_DECAY = 6;
const PALETTE = [150, 38, 48]; // green -> amber -> red warmth as energy builds
const MAX_CANVAS_DPR = 2;

function springStep(state, target, dt, stiffness = 180, damping = 24) {
  const force = (target - state.value) * stiffness - state.velocity * damping;
  state.velocity += force * dt;
  state.value += state.velocity * dt;
}

function smoothSpatial(values) {
  const copy = values.slice();
  for (let i = 0; i < values.length; i += 1) {
    values[i] = copy[i] * 0.6 + copy[(i + values.length - 1) % values.length] * 0.2 + copy[(i + 1) % values.length] * 0.2;
  }
}

function roundedAlbumPerimeterPoint(t, cx, cy, size) {
  const radius = Math.min(CORNER_RADIUS, size / 2 - 1);
  const straight = size - radius * 2;
  const quarterArc = Math.PI * radius / 2;
  const perimeterLength = straight * 4 + quarterArc * 4;
  let distance = (t % 1) * perimeterLength;

  const line = (length, point) => {
    if (distance <= length) return point(distance / length);
    distance -= length;
    return null;
  };
  const arc = (centerX, centerY, startAngle) => {
    if (distance > quarterArc) {
      distance -= quarterArc;
      return null;
    }
    const angle = startAngle + (distance / quarterArc) * Math.PI / 2;
    return {
      x: centerX + Math.cos(angle) * radius,
      y: centerY + Math.sin(angle) * radius,
      nx: Math.cos(angle),
      ny: Math.sin(angle),
    };
  };

  return line(straight, (u) => ({ x: cx - straight / 2 + u * straight, y: cy - size / 2, nx: 0, ny: -1 }))
    ?? arc(cx + straight / 2, cy - straight / 2, -Math.PI / 2)
    ?? line(straight, (u) => ({ x: cx + size / 2, y: cy - straight / 2 + u * straight, nx: 1, ny: 0 }))
    ?? arc(cx + straight / 2, cy + straight / 2, 0)
    ?? line(straight, (u) => ({ x: cx + straight / 2 - u * straight, y: cy + size / 2, nx: 0, ny: 1 }))
    ?? arc(cx - straight / 2, cy + straight / 2, Math.PI / 2)
    ?? line(straight, (u) => ({ x: cx - size / 2, y: cy + straight / 2 - u * straight, nx: -1, ny: 0 }))
    ?? arc(cx - straight / 2, cy - straight / 2, Math.PI);
}

export function initEdgeEffects(getBands, getBigHit) {
  const canvas = document.createElement("canvas");
  canvas.id = "square-bars";
  canvas.style.position = "fixed";
  canvas.style.inset = "0";
  canvas.style.zIndex = "4";
  canvas.style.pointerEvents = "none";
  canvas.style.transform = "translateZ(0)";
  canvas.style.willChange = "transform";
  document.body.appendChild(canvas);

  const scrim = document.getElementById("scrim");
  const ctx = canvas.getContext("2d", { alpha: true, desynchronized: true });
  const bars = Array.from({ length: BAR_COUNT }, () => ({ height: { value: 0, velocity: 0 }, flash: 0 }));
  const targets = new Float32Array(BAR_COUNT);
  const bandForBar = new Uint8Array(BAR_COUNT);
  const perimeter = Array.from({ length: BAR_COUNT }, () => ({ x: 0, y: 0, nx: 0, ny: 0 }));
  let previous = { bass: 0, mid: 0, treble: 0 };
  let temperament = 0;
  let last = performance.now();

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, MAX_CANVAS_DPR);
    canvas.width = Math.floor(window.innerWidth * dpr);
    canvas.height = Math.floor(window.innerHeight * dpr);
    canvas.style.width = `${window.innerWidth}px`;
    canvas.style.height = `${window.innerHeight}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    rebuildPerimeter();
  }
  window.addEventListener("resize", resize);
  resize();

  function bandForIndex(i) {
    const halfIndex = i < HALF_BAR_COUNT ? i : BAR_COUNT - 1 - i;
    const p = halfIndex / Math.max(1, HALF_BAR_COUNT - 1);
    if (p < 0.34) return 0;
    if (p < 0.72) return 1;
    return 2;
  }

  function rebuildPerimeter() {
    const art = document.getElementById("art-sharp");
    const artSize = art?.getBoundingClientRect().width || 320;
    const size = Math.min(Math.min(window.innerWidth, window.innerHeight) - 48, artSize + ART_RING_GAP * 2);
    const cx = window.innerWidth / 2;
    const cy = window.innerHeight / 2;
    for (let i = 0; i < BAR_COUNT; i += 1) {
      bandForBar[i] = bandForIndex(i);
      Object.assign(perimeter[i], roundedAlbumPerimeterPoint(i / BAR_COUNT, cx, cy, size));
    }
  }

  function frame(now) {
    const dt = Math.min(0.033, (now - last) / 1000 || 0.016);
    last = now;
    const bands = getBands ? getBands() : { bass: 0, mid: 0, treble: 0 };
    const bass = bands.bass || 0;
    const mid = bands.mid || 0;
    const treble = bands.treble || 0;
    const bigHit = getBigHit ? getBigHit() : 0;
    const trend = Math.min(1, (bass + mid + treble) / 3);
    const spectralBalance = Math.max(0, treble - bass) * 0.5 + trend * 0.5;
    temperament += ((trend * 0.55 + bigHit * 0.3 + spectralBalance * 0.15) - temperament) * (1 - Math.exp(-dt / 1.8));

    for (let i = 0; i < BAR_COUNT; i += 1) {
      const band = bandForBar[i];
      const value = band === 0 ? bass : band === 1 ? mid : treble;
      const prev = band === 0 ? previous.bass : band === 1 ? previous.mid : previous.treble;
      const halfIndex = i < HALF_BAR_COUNT ? i : BAR_COUNT - 1 - i;
      const local = 0.72 + 0.28 * Math.sin(halfIndex * 0.95);
      const onset = Math.max(0, value - prev);
      if (onset > 0.18) bars[i].flash = Math.min(1, bars[i].flash + onset * 2.4);
      targets[i] = Math.min(1, value * local);
    }
    smoothSpatial(targets);

    ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
    for (let i = 0; i < BAR_COUNT; i += 1) {
      const target = targets[i];
      const rate = target > bars[i].height.value ? ATTACK : DECAY;
      springStep(bars[i].height, target, dt, rate * 12, rate * 2.2);
      bars[i].flash *= Math.exp(-FLASH_DECAY * dt);

      const p = perimeter[i];
      const len = 8 + Math.max(0, bars[i].height.value) * 86;
      const flash = bars[i].flash;
      const hue = PALETTE[0] + (PALETTE[2] - PALETTE[0]) * temperament + (PALETTE[1] - PALETTE[0]) * (i / BAR_COUNT) * 0.4;
      const alpha = 0.28 + target * 0.38 + flash * 0.34;
      ctx.strokeStyle = `hsla(${hue.toFixed(1)}, 92%, ${58 + flash * 24}%, ${alpha.toFixed(3)})`;
      ctx.shadowColor = `hsla(${hue.toFixed(1)}, 95%, 62%, ${(0.35 + flash * 0.45).toFixed(3)})`;
      ctx.shadowBlur = 10 + flash * 24 + temperament * 8;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(p.x + p.nx * len, p.y + p.ny * len);
      ctx.stroke();
    }

    if (scrim) {
      const edgeAlpha = 0.5 + temperament * 0.22;
      scrim.style.background = `radial-gradient(ellipse at center, rgba(0, 0, 0, 0.08) 0%, rgba(0, 0, 0, ${edgeAlpha.toFixed(2)}) 100%)`;
    }
    previous.bass = bass;
    previous.mid = mid;
    previous.treble = treble;
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}
