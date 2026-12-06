// WebGL2 visualizer: one canvas, every effect on the GPU.
//
// Each band owns a part of the stage and a color, and acts on the others:
//
//   LOWS  (30-150 Hz)   the corona around the cover, the liquid floor
//                       below it, and a pressure wave on every kick that
//                       ripples the floor, shoves the ribbons and dust, and
//                       refracts the whole frame.
//   MIDS  (150-2.5 kHz) silk ribbons across the cover's height, shaped by
//                       the mid spectrum; snares pluck waves along them and
//                       shake sparks loose into the sky. The lyrics glow
//                       with the mids, where the voice lives.
//   HIGHS (2.5-16 kHz)  glitter dust in the sky; hats set off glints. The
//                       highs also fizz on the corona and glint off the
//                       sung words, and the floor mirrors them.
//
// The spectrum ring ties them together, each stretch in its band's color,
// standing on the corona so the lows lift it.
//
// Frame: background -> ribbons -> rays/wave rings -> glitter -> corona ->
// ring -> cover -> lyrics -> sparks, into an offscreen target, then one
// composite pass (camera punch, refraction, chromatic split, the mirror
// floor, mip-chain bloom, vignette, grain).

import * as S from "./shaders.js";
import { buildRing } from "./ring.js";
import { createLyricsLayer } from "./lyrics.js";
import { audio } from "../audioState.js";
import { prefs } from "../prefs.js";
import { resolvePalette } from "../palette.js";

const MAX_SPARKS = 1400;
const MAX_WAVES = 6;
const MAX_PLUCKS = 6;
const SPRITE_STRIDE = 7; // pos2 vel2 size bright hue
const RIBBONS = 5;
const RIBBON_SEGMENTS = 220;
// Glitter keeps the same density at any window size: MOTES_PER_MPX per
// million CSS pixels, up to MAX_MOTES.
const MAX_MOTES = 3600;
const MOTES_PER_MPX = 1800;
const RIBBON_OFFSETS = [-0.66, -0.27, 0.06, 0.37, 0.7]; // must match RIBBON_VS

// Damped spring — overshoot-and-settle instead of a mechanical lerp.
// Semi-implicit Euler in <=4ms substeps so stiff springs stay stable when
// frames are slow (hidden window, heavy GPU load).
function spring(s, target, k, c, dt) {
  const steps = Math.ceil(dt / 0.004);
  const h = dt / steps;
  for (let i = 0; i < steps; i++) {
    s.v += ((target - s.x) * k - s.v * c) * h;
    s.x += s.v * h;
  }
  if (!Number.isFinite(s.x) || !Number.isFinite(s.v)) {
    s.x = target;
    s.v = 0;
  }
}

export function createVisualizer(canvas) {
  const gl = canvas.getContext("webgl2", {
    antialias: false,
    alpha: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: false,
    powerPreference: "high-performance",
  });
  const stats = {
    ok: Boolean(gl),
    fps: 0,
    frameMs: 0,
    gpu: "unavailable",
    scale: 1,
    targetFps: 0,
    width: 0,
    height: 0,
    sceneFormat: "",
    sprites: 0,
    motes: 0,
    bars: 0,
    waves: 0,
    lyricQuads: 0,
    drawCalls: 0,
    contextLost: false,
  };
  if (!gl) {
    canvas.classList.add("no-gl");
    return { stats, setArt() {}, frame() {}, lyricAt: () => null };
  }

  const dbg = gl.getExtension("WEBGL_debug_renderer_info");
  stats.gpu = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
  let halfFloat = Boolean(gl.getExtension("EXT_color_buffer_float"));

  // ---------------------------------------------------------------- GL setup
  function compile(type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      throw new Error(gl.getShaderInfoLog(sh) + "\n" + src.split("\n").map((l, i) => `${i + 1}: ${l}`).join("\n"));
    }
    return sh;
  }
  function program(vs, fs) {
    const p = gl.createProgram();
    gl.attachShader(p, compile(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const u = {};
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) {
      const info = gl.getActiveUniform(p, i);
      u[info.name.replace("[0]", "")] = gl.getUniformLocation(p, info.name);
    }
    return { p, u };
  }

  const progs = {
    bg: program(S.FULLSCREEN_VS, S.BACKGROUND_FS),
    sprite: program(S.SPRITE_VS, S.SPRITE_FS),
    mote: program(S.MOTE_VS, S.MOTE_FS),
    corona: program(S.RECT_VS, S.CORONA_FS),
    ribbon: program(S.RIBBON_VS, S.RIBBON_FS),
    bar: program(S.BAR_VS, S.BAR_FS),
    fx: program(S.FULLSCREEN_VS, S.FX_FS),
    art: program(S.FULLSCREEN_VS, S.ART_FS),
    lyric: program(S.LYRIC_VS, S.LYRIC_FS),
    comp: program(S.FULLSCREEN_VS, S.COMPOSITE_FS),
  };

  const emptyVao = gl.createVertexArray();
  const corners = new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]);

  function cornerBuffer() {
    const b = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, corners, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  }

  // Sparks: one dynamic instance buffer.
  const spriteData = new Float32Array(MAX_SPARKS * SPRITE_STRIDE);
  const spriteVao = gl.createVertexArray();
  gl.bindVertexArray(spriteVao);
  cornerBuffer();
  const spriteBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, spriteBuf);
  gl.bufferData(gl.ARRAY_BUFFER, spriteData.byteLength, gl.DYNAMIC_DRAW);
  const sb = SPRITE_STRIDE * 4;
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 2, gl.FLOAT, false, sb, 0);
  gl.vertexAttribDivisor(1, 1);
  gl.enableVertexAttribArray(2);
  gl.vertexAttribPointer(2, 2, gl.FLOAT, false, sb, 8);
  gl.vertexAttribDivisor(2, 1);
  gl.enableVertexAttribArray(3);
  gl.vertexAttribPointer(3, 3, gl.FLOAT, false, sb, 16);
  gl.vertexAttribDivisor(3, 1);

  // Glitter: corners only; every mote is computed in the vertex shader.
  const moteVao = gl.createVertexArray();
  gl.bindVertexArray(moteVao);
  cornerBuffer();

  // Ribbons: one static strip (along, side), instanced per ribbon.
  const ribbonVao = gl.createVertexArray();
  gl.bindVertexArray(ribbonVao);
  {
    const v = new Float32Array((RIBBON_SEGMENTS + 1) * 4);
    for (let i = 0; i <= RIBBON_SEGMENTS; i++) v.set([i / RIBBON_SEGMENTS, -1, i / RIBBON_SEGMENTS, 1], i * 4);
    const b = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, v, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  }

  // Bars: static geometry buffer + dynamic height/peak/flash buffer.
  const barVao = gl.createVertexArray();
  const barStatic = gl.createBuffer();
  const barDynamic = gl.createBuffer();
  let ring = null;
  let barDyn = new Float32Array(0);
  const bars = {};

  function rebuildBars(total) {
    ring = buildRing(total);
    barDyn = new Float32Array(ring.count * 3);
    gl.bindVertexArray(barVao);
    cornerBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, barStatic);
    gl.bufferData(gl.ARRAY_BUFFER, ring.statics, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 20, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 20, 16);
    gl.vertexAttribDivisor(2, 1);
    gl.bindBuffer(gl.ARRAY_BUFFER, barDynamic);
    gl.bufferData(gl.ARRAY_BUFFER, barDyn.byteLength, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 3, gl.FLOAT, false, 12, 0);
    gl.vertexAttribDivisor(3, 1);
    bars.height = new Float32Array(ring.half);
    bars.peak = new Float32Array(ring.half);
    bars.peakHold = new Float32Array(ring.half);
    bars.peakVel = new Float32Array(ring.half);
    bars.flash = new Float32Array(ring.half);
    bars.tmp = new Float32Array(ring.half);
    stats.bars = ring.count;
  }
  rebuildBars(prefs.barCount);

  // Textures: cover (current + previous for crossfade) and scene target.
  function makeTex() {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([40, 42, 46, 255]));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }
  let artTex = makeTex();
  let prevTex = makeTex();
  let hasArt = 0;
  let hadArt = 0;
  const artMix = { x: 1, v: 0 };
  let artToken = 0;

  const sceneTex = gl.createTexture();
  const sceneFbo = gl.createFramebuffer();
  let W = 0;
  let H = 0;

  // ------------------------------------------------- adaptive resolution
  // "Auto" render scale trades resolution for frame rate: it steps down
  // when frames miss the display's pace and creeps back up when there's
  // headroom. A step up that immediately fails sets a ceiling for a while,
  // so it doesn't oscillate around the GPU's limit.
  let autoScale = 1;
  let lowWindows = 0;
  let highWindows = 0;
  let ceiling = 1;
  let ceilingUntil = 0;
  let lastStepUp = -1e9;

  function targetFps() {
    return audio.displayHz ? audio.displayHz / Math.max(1, prefs.frameDivisor | 0) : 0;
  }

  function adaptScale(fps, now) {
    if (prefs.renderScale !== "auto") {
      autoScale = 1;
      return;
    }
    const target = targetFps();
    if (!target || document.hidden) return;
    if (now > ceilingUntil) ceiling = 1;
    if (fps < target * 0.9) {
      highWindows = 0;
      if (++lowWindows >= 2) {
        lowWindows = 0;
        if (now - lastStepUp < 4000) {
          ceiling = autoScale - 0.05;
          ceilingUntil = now + 60000;
        }
        autoScale = Math.max(0.5, Math.round((autoScale - 0.1) * 100) / 100);
      }
    } else if (fps > target * 0.97) {
      lowWindows = 0;
      if (++highWindows >= 8 && autoScale < ceiling) {
        highWindows = 0;
        autoScale = Math.min(ceiling, Math.round((autoScale + 0.05) * 100) / 100);
        lastStepUp = now;
      }
    } else {
      lowWindows = highWindows = 0;
    }
  }

  function resize() {
    const scale = prefs.renderScale === "auto" ? autoScale : Math.max(0.5, Math.min(1, Number(prefs.renderScale) || 1));
    stats.scale = scale;
    stats.targetFps = targetFps();
    const dpr = Math.min(window.devicePixelRatio || 1, 2) * scale;
    const w = Math.max(2, Math.round(canvas.clientWidth * dpr));
    const h = Math.max(2, Math.round(canvas.clientHeight * dpr));
    if (w === W && h === H) return;
    W = canvas.width = w;
    H = canvas.height = h;
    gl.bindTexture(gl.TEXTURE_2D, sceneTex);
    const internal = halfFloat ? gl.RGBA16F : gl.RGBA8;
    const type = halfFloat ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE;
    const levels = Math.floor(Math.log2(Math.max(w, h))) + 1;
    // Full mip chain: bloom reads the mips.
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, gl.RGBA, type, null);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, sceneFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, sceneTex, 0);
    const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (!complete && halfFloat) {
      halfFloat = false; // driver can't render to RGBA16F — retry with RGBA8
      W = H = 0;
      return resize();
    }
    stats.width = w;
    stats.height = h;
    stats.sceneFormat = `${halfFloat ? "RGBA16F" : "RGBA8"}, ${levels} mip levels`;
  }

  // ----------------------------------------------------------- simulation
  const sparks = [];
  for (let i = 0; i < MAX_SPARKS; i++) sparks.push({ life: 0 });
  let sparkCursor = 0;
  function emitSpark(x, y, vx, vy, life, size, hue, bright = 1) {
    const s = sparks[sparkCursor];
    sparkCursor = (sparkCursor + 1) % MAX_SPARKS;
    s.x = x;
    s.y = y;
    s.vx = vx;
    s.vy = vy;
    s.life = s.max = life;
    s.size = size;
    s.hue = hue;
    s.bright = bright;
  }

  const lyricLayer = createLyricsLayer(gl, { prog: progs.lyric, vao: emptyVao, emitSpark });

  const waves = []; // lows: one per kick
  const plucks = []; // mids: one per snare/mid hit
  const lowSpec = new Float32Array(16);
  const midSpec = new Float32Array(32);
  const pump = { x: 0, v: 0 }; // corona swell on kicks
  const artScale = { x: 1, v: 0 };
  const tilt = { x: { x: 0, v: 0 }, y: { x: 0, v: 0 } };
  const pointer = { x: 0, y: 0 };
  window.addEventListener("pointermove", (e) => {
    pointer.x = (e.clientX / window.innerWidth) * 2 - 1;
    pointer.y = (e.clientY / window.innerHeight) * 2 - 1;
  });
  let lastMeteor = 0;
  let time = 0;
  let flow = 0; // glitter drift clock (speeds up with the highs)
  let glint = 0;
  let glintSeed = 0;
  let fpsAcc = 0;
  let fpsFrames = 0;

  const waveUniform = new Float32Array(MAX_WAVES * 4);
  const pluckUniform = new Float32Array(MAX_PLUCKS * 4);
  const palUniform = new Float32Array(9);

  /** CPU copy of a ribbon's slow centerline (RIBBON_VS without the spectrum terms). */
  function ribbonY(i, dx, half, cy) {
    const s = (i % 2) * 2 - 1;
    const u = dx / half;
    const ph = time * (0.22 + 0.07 * i) * s + i * 1.9;
    return cy + half * (RIBBON_OFFSETS[i] + 0.2 * Math.sin(u * (0.42 + 0.05 * i) + ph) + 0.26 * Math.sin(u * 0.17 - ph * 0.7 + i));
  }

  function simulate(dt, geo, g) {
    const { cx, cy, half, dpr } = geo;
    const kick = audio.hitEvents[0];
    const mid = audio.hitEvents[1];
    const hat = audio.hitEvents[2];

    // Cover: bass swell + peak pump + tempo breath.
    const target = 1 + (0.03 * audio.bands[0] * g.low + 0.07 * audio.bigHit * g.I + 0.012 * audio.ambientPulse * g.I) * (prefs.cameraPunch ? 1 : 0.4);
    spring(artScale, target, 340, 15, dt);
    const tx = prefs.parallax ? pointer.x : 0;
    const ty = prefs.parallax ? pointer.y : 0;
    spring(tilt.x, tx, 60, 11, dt);
    spring(tilt.y, ty, 60, 11, dt);

    // LOWS: corona pump and a pressure wave per kick.
    if (kick > 0.05) pump.v += kick * 1.6 * g.low;
    spring(pump, 0, 260, 13, dt);
    if (kick > 0.05 && prefs.shockwaves) {
      waves.push({ r: 0, s: Math.min(1.3, kick * 0.9 + audio.bigHitEvent * 0.7) * g.low, age: 0 });
      if (waves.length > MAX_WAVES) waves.shift();
    }
    for (const w of waves) {
      w.r += (380 + w.r * 1.3) * dpr * dt;
      w.s *= Math.exp(-dt * 2.2);
      w.age += dt;
    }
    while (waves.length && waves[0].s < 0.01) waves.shift();

    // MIDS: a pluck runs along the ribbons for each mid hit.
    if (mid > 0.05) {
      plucks.push({ age: 0, s: Math.min(1.2, mid * 1.4) * g.mid });
      if (plucks.length > MAX_PLUCKS) plucks.shift();
    }
    for (const p of plucks) p.age += dt;
    while (plucks.length && plucks[0].age > 3.5) plucks.shift();

    // HIGHS: hats pick fresh motes to glint; the dust drifts faster with air.
    if (hat > 0.04) {
      glintSeed = (glintSeed + 1) % 4093;
      glint = Math.min(1, hat * 1.8) * g.high;
    }
    glint *= Math.exp(-dt * 5);
    flow += dt * (0.25 + 1.5 * audio.bands[2] * g.high);

    // Band slices of the spectrum, smoothed: fast attack, slower release.
    for (let i = 0; i < 16; i++) {
      const v = audio.spectrum[i];
      lowSpec[i] += (v - lowSpec[i]) * (1 - Math.exp(-(v > lowSpec[i] ? 30 : 6) * dt));
    }
    for (let i = 0; i < 32; i++) {
      const v = audio.spectrum[16 + i];
      midSpec[i] += (v - midSpec[i]) * (1 - Math.exp(-(v > midSpec[i] ? 18 : 4) * dt));
    }

    // Spectrum ring: log-spaced bands -> bars, spatial + temporal smoothing,
    // falling peak caps, onset flashes.
    const n = ring.half;
    const maxLen = half * (0.42 + 0.5 * Math.min(1.5, g.I));
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1);
      const f = t * 63;
      const lo = Math.floor(f);
      const hi = Math.min(63, lo + 1);
      let v = audio.spectrum[lo] + (audio.spectrum[hi] - audio.spectrum[lo]) * (f - lo);
      v *= 0.85 + 0.3 * t; // tilt: highs carry less energy in real music
      bars.tmp[i] = Math.pow(v, 1.5);
    }
    for (let i = 0; i < n; i++) {
      const a = bars.tmp[Math.max(0, i - 1)];
      const b = bars.tmp[Math.min(n - 1, i + 1)];
      const target = (bars.tmp[i] * 0.6 + a * 0.2 + b * 0.2) * maxLen;
      const rate = target > bars.height[i] ? 32 : 8;
      bars.height[i] += (target - bars.height[i]) * (1 - Math.exp(-rate * dt));
      if (bars.height[i] >= bars.peak[i]) {
        bars.peak[i] = bars.height[i];
        bars.peakHold[i] = 0.28;
        bars.peakVel[i] = 0;
      } else if ((bars.peakHold[i] -= dt) < 0) {
        bars.peakVel[i] += 900 * dpr * dt;
        bars.peak[i] = Math.max(bars.height[i], bars.peak[i] - bars.peakVel[i] * dt);
      }
      const onset = audio.onsetPulse[Math.min(7, Math.floor((i / (n - 1)) * 8))];
      bars.flash[i] = Math.max(bars.flash[i] * Math.exp(-dt * 9), onset);
    }
    for (let side = 0; side < 2; side++) {
      for (let i = 0; i < n; i++) {
        const o = (side * n + i) * 3;
        barDyn[o] = bars.height[i];
        barDyn[o + 1] = bars.peak[i];
        barDyn[o + 2] = bars.flash[i];
      }
    }

    if (prefs.sparks) {
      // Peaks burst off the ring, each spark in its bar's band color.
      const ringR = half * artScale.x;
      if (audio.bigHitEvent > 0) {
        const count = Math.round(110 * Math.min(1.5, g.I) * audio.bigHitEvent);
        for (let k = 0; k < count; k++) {
          const j = Math.floor(Math.random() * ring.count);
          const bi = j % n;
          const bx = ring.statics[j * 5];
          const by = ring.statics[j * 5 + 1];
          const nx = ring.statics[j * 5 + 2];
          const ny = ring.statics[j * 5 + 3];
          const out = half * 0.1 + bars.height[bi];
          const sp = (260 + Math.random() * 720) * dpr;
          const jit = (Math.random() - 0.5) * 0.5;
          emitSpark(cx + bx * ringR + nx * out, cy + by * ringR + ny * out, (nx - ny * jit) * sp, (ny + nx * jit) * sp, 0.5 + Math.random() * 0.9, (1.8 + Math.random() * 2.8) * dpr, ring.statics[j * 5 + 4] * 2, 1.4);
        }
      }
      // Mid hits shake sparks off the ribbons, up into the highs' sky.
      if (mid > 0.05 && prefs.ribbons) {
        const count = Math.round(26 * Math.min(1.4, mid * 1.6) * g.mid);
        for (let k = 0; k < count; k++) {
          const i = (Math.random() * RIBBONS) | 0;
          const side = Math.random() < 0.5 ? -1 : 1;
          const dx = side * (half * 1.4 + Math.random() * (W * 0.5 - half * 1.4));
          emitSpark(cx + dx, ribbonY(i, dx, half, cy), (Math.random() - 0.5) * 90 * dpr, -(90 + Math.random() * 220) * dpr, 0.6 + Math.random() * 0.8, (1.2 + Math.random() * 1.6) * dpr, 1.3 + Math.random() * 0.7, 1.1);
        }
      }
      // Rare meteor: an easter egg, not a mechanic.
      if (audio.bigHitEvent > 0.8 && time - lastMeteor > 9 && Math.random() < 0.25) {
        lastMeteor = time;
        const fromLeft = Math.random() < 0.5;
        emitSpark(fromLeft ? -40 : W + 40, H * (0.05 + Math.random() * 0.25), (fromLeft ? 1 : -1) * 1700 * dpr, 320 * dpr, 1.2, 2.4 * dpr, 2, 1.6);
      }
    }
    for (const s of sparks) {
      if (s.life <= 0) continue;
      s.life -= dt;
      const drag = Math.exp(-dt * 2.4);
      s.vx *= drag;
      s.vy = s.vy * drag + 30 * dpr * dt;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
    }
  }

  function writeSprites() {
    let k = 0;
    for (const s of sparks) {
      if (s.life <= 0) continue;
      const o = k * SPRITE_STRIDE;
      const life = s.life / s.max;
      spriteData[o] = s.x;
      spriteData[o + 1] = s.y;
      spriteData[o + 2] = s.vx * 0.035;
      spriteData[o + 3] = s.vy * 0.035;
      spriteData[o + 4] = s.size;
      spriteData[o + 5] = Math.pow(life, 1.4) * s.bright * 1.6;
      spriteData[o + 6] = s.hue;
      k++;
    }
    return k;
  }

  // ---------------------------------------------------------------- art
  async function setArt(dataUri) {
    const token = ++artToken;
    let img = null;
    if (dataUri) {
      img = new Image();
      img.src = dataUri;
      try {
        await img.decode();
      } catch {
        img = null;
      }
    }
    if (token !== artToken) return; // superseded by a newer track
    // Previous cover becomes the crossfade source.
    [prevTex, artTex] = [artTex, prevTex];
    hadArt = hasArt;
    if (img) {
      // Normalize to a 512px square (center crop) so mip levels are predictable.
      const c = document.createElement("canvas");
      c.width = c.height = 512;
      const g = c.getContext("2d");
      const s = Math.min(img.naturalWidth, img.naturalHeight);
      g.drawImage(img, (img.naturalWidth - s) / 2, (img.naturalHeight - s) / 2, s, s, 0, 0, 512, 512);
      gl.bindTexture(gl.TEXTURE_2D, artTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      hasArt = 1;
    } else {
      hasArt = 0;
    }
    artMix.x = 0;
    artMix.v = 0;
  }

  // --------------------------------------------------------------- render
  function fullscreen() {
    gl.bindVertexArray(emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    stats.drawCalls++;
  }
  function rect(prog, x0, y0, x1, y1) {
    gl.uniform4f(prog.u.uRect, x0, y0, x1, y1);
    gl.bindVertexArray(emptyVao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    stats.drawCalls++;
  }

  let lost = false;
  canvas.addEventListener("webglcontextlost", (e) => {
    e.preventDefault();
    lost = true;
    stats.contextLost = true;
  });
  canvas.addEventListener("webglcontextrestored", () => location.reload());

  /** @param stage layout from layout.js, in CSS px */
  function frame(dt, stage) {
    if (lost) return;
    const t0 = performance.now();
    resize();
    if (prefs.barCount !== stats.bars) rebuildBars(prefs.barCount);
    time += dt;
    stats.drawCalls = 0;

    const I = prefs.intensity;
    const g = { I, low: I * prefs.lowGain, mid: I * prefs.midGain, high: I * prefs.highGain };
    const dpr = W / Math.max(1, canvas.clientWidth);
    const cx = stage.cx * dpr;
    const cy = stage.cy * dpr;
    const baseHalf = stage.half * dpr;
    const geo = { cx, cy, half: baseHalf, dpr };
    simulate(dt, geo, g);
    const half = baseHalf * artScale.x;
    spring(artMix, 1, 30, 11, dt);
    if (artMix.x > 1) artMix.x = 1;
    const pal = resolvePalette(prefs.palette, audio.temperament);
    // Band order for the shaders: lows, mids, highs.
    palUniform.set(pal[1], 0);
    palUniform.set(pal[0], 3);
    palUniform.set(pal[2], 6);

    const bass = audio.bands[0];
    const highs = Math.min(1.3, (audio.bands[2] * 0.7 + audio.hitPulse[2] * 0.6) * g.high);
    const coronaThick = prefs.corona ? (0.07 + 0.2 * bass) * Math.min(1.4, g.low) : 0;
    const ringGap = prefs.corona ? (coronaThick * 0.95 + pump.x * 0.06 + 0.05) * half : half * 0.08;

    waveUniform.fill(0);
    waves.forEach((w, i) => waveUniform.set([w.r, w.s * 0.9, 0, 0], i * 4));
    const floorY = stage.floorY * dpr;
    pluckUniform.fill(0);
    plucks.forEach((p, i) => pluckUniform.set([p.age, p.s, 0, 0], i * 4));
    stats.waves = waves.length;

    gl.bindFramebuffer(gl.FRAMEBUFFER, sceneFbo);
    gl.viewport(0, 0, W, H);
    gl.disable(gl.BLEND);

    // Background and nebula.
    let p = progs.bg;
    gl.useProgram(p.p);
    gl.uniform2f(p.u.uRes, W, H);
    gl.uniform1f(p.u.uTime, time);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, artTex);
    gl.uniform1i(p.u.uArt, 0);
    gl.uniform1f(p.u.uHasArt, hasArt && prefs.backdrop ? 1 : 0);
    gl.uniform1f(p.u.uBackdrop, artMix.x);
    gl.uniform3fv(p.u.uPal, palUniform);
    gl.uniform1f(p.u.uBass, bass * g.low);
    gl.uniform1f(p.u.uEnergy, audio.energy * I);
    gl.uniform1f(p.u.uTemper, audio.temperament);
    gl.uniform1f(p.u.uBig, audio.bigHit * I);
    gl.uniform1f(p.u.uPulse, audio.ambientPulse);
    gl.uniform1f(p.u.uNebula, Math.min(1.5, I));
    gl.uniform2f(p.u.uCenter, cx, cy);
    gl.uniform1f(p.u.uHalf, half);
    gl.uniform1f(p.u.uFloorY, floorY);
    fullscreen();

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    const lyricRect = stage.lyrics && stage.mix > 0.01 ? stage.lyrics : null;

    // MIDS: ribbons, behind everything that stands on the stage.
    if (prefs.ribbons) {
      p = progs.ribbon;
      gl.useProgram(p.p);
      gl.uniform2f(p.u.uRes, W, H);
      gl.uniform2f(p.u.uCenter, cx, cy);
      gl.uniform1f(p.u.uHalf, baseHalf);
      gl.uniform1f(p.u.uTime, time);
      gl.uniform1f(p.u.uMid, audio.bands[1] * g.mid);
      gl.uniform1f(p.u.uDpr, dpr);
      gl.uniform1fv(p.u.uMids, midSpec);
      gl.uniform4fv(p.u.uPlucks, pluckUniform);
      gl.uniform4fv(p.u.uWaves, waveUniform);
      gl.uniform1f(p.u.uWaveCount, waves.length);
      gl.uniform3fv(p.u.uPal, palUniform);
      gl.uniform1f(p.u.uGain, Math.min(1.6, 0.3 + 0.7 * g.mid));
      if (lyricRect) {
        const a = stage.mix;
        gl.uniform4f(p.u.uAvoid, lyricRect.x * dpr, lyricRect.y * dpr, (lyricRect.x + lyricRect.w * a) * dpr, (lyricRect.y + lyricRect.h) * dpr);
      } else {
        gl.uniform4f(p.u.uAvoid, -1e5, -1e5, -1e5, -1e5);
      }
      gl.bindVertexArray(ribbonVao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, (RIBBON_SEGMENTS + 1) * 2, RIBBONS);
      stats.drawCalls++;
    }

    // Rays (mids/highs) and the lows' wave rings.
    if (prefs.rays || waves.length) {
      p = progs.fx;
      gl.useProgram(p.p);
      gl.uniform2f(p.u.uRes, W, H);
      gl.uniform2f(p.u.uCenter, cx, cy);
      gl.uniform1f(p.u.uHalf, half);
      gl.uniform1f(p.u.uTime, time);
      gl.uniform1f(p.u.uRays, prefs.rays ? (0.02 + 0.1 * audio.bands[1] * g.mid + 0.2 * audio.bigHit * I) : 0);
      gl.uniform4fv(p.u.uWaves, waveUniform);
      gl.uniform1f(p.u.uWaveCount, waves.length);
      gl.uniform3fv(p.u.uPal, palUniform);
      fullscreen();
    }

    // HIGHS: glitter.
    stats.motes = 0;
    if (prefs.glitter) {
      p = progs.mote;
      gl.useProgram(p.p);
      gl.uniform2f(p.u.uRes, W, H);
      gl.uniform2f(p.u.uCenter, cx, cy);
      gl.uniform1f(p.u.uHalf, half);
      gl.uniform1f(p.u.uTime, time);
      gl.uniform1f(p.u.uFlow, flow);
      gl.uniform1f(p.u.uDpr, dpr);
      gl.uniform1f(p.u.uHigh, highs);
      gl.uniform1f(p.u.uGlint, glint);
      gl.uniform1f(p.u.uGlintSeed, glintSeed);
      gl.uniform4fv(p.u.uWaves, waveUniform);
      gl.uniform1f(p.u.uWaveCount, waves.length);
      gl.uniform3fv(p.u.uPal, palUniform);
      gl.bindVertexArray(moteVao);
      const motes = Math.min(MAX_MOTES, Math.round(((stage.w * stage.h) / 1e6) * MOTES_PER_MPX));
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, motes);
      stats.motes = motes;
      stats.drawCalls++;
    }

    // LOWS: corona.
    if (prefs.corona) {
      p = progs.corona;
      gl.useProgram(p.p);
      gl.uniform2f(p.u.uRes, W, H);
      gl.uniform2f(p.u.uCenter, cx, cy);
      gl.uniform1f(p.u.uHalf, half);
      gl.uniform1f(p.u.uTime, time);
      gl.uniform1f(p.u.uThick, coronaThick);
      gl.uniform1f(p.u.uPump, pump.x * 0.06);
      gl.uniform1f(p.u.uFlash, Math.min(1.5, audio.hitPulse[0] * g.low));
      gl.uniform1f(p.u.uHigh, highs);
      gl.uniform1f(p.u.uGain, Math.min(1.5, 0.45 + 0.55 * g.low));
      gl.uniform1fv(p.u.uLows, lowSpec);
      gl.uniform3fv(p.u.uPal, palUniform);
      const r = half * 2.4;
      rect(p, cx - r, cy - r, cx + r, cy + r);
    }

    // Spectrum ring, standing on the corona.
    if (prefs.ring) {
      p = progs.bar;
      gl.useProgram(p.p);
      gl.uniform2f(p.u.uRes, W, H);
      gl.uniform2f(p.u.uCenter, cx, cy);
      gl.uniform1f(p.u.uHalf, half);
      const outward = prefs.ringDirection !== "inward";
      gl.uniform1f(p.u.uDir, outward ? 1 : -1);
      gl.uniform1f(p.u.uGap, ringGap);
      gl.uniform1f(p.u.uMaxLen, half * (0.42 + 0.5 * Math.min(1.5, I)));
      const perim = half * 2 * 3.75; // squircle perimeter ≈ 3.75 × side
      gl.uniform1f(p.u.uWidth, Math.max(1.5 * dpr, (perim / ring.count) * 0.42));
      gl.uniform1f(p.u.uGlow, 7 * dpr);
      gl.uniform1f(p.u.uIntensity, 0.75 + 0.35 * Math.min(1.5, I));
      gl.uniform3fv(p.u.uPal, palUniform);
      gl.bindBuffer(gl.ARRAY_BUFFER, barDynamic);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, barDyn);
      gl.bindVertexArray(barVao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, ring.count);
      stats.drawCalls++;
    }

    // Cover (premultiplied: shadow darkens, halo/rim add).
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    p = progs.art;
    gl.useProgram(p.p);
    gl.uniform2f(p.u.uRes, W, H);
    gl.uniform2f(p.u.uCenter, cx, cy);
    gl.uniform1f(p.u.uHalf, half);
    gl.uniform2f(p.u.uTilt, tilt.x.x * 0.6, tilt.y.x * 0.6);
    const ab = prefs.aberration ? (1.2 * audio.hitPulse[2] * g.high + 9 * audio.bigHit * I) * dpr : 0;
    gl.uniform1f(p.u.uAberr, ab);
    gl.uniform1f(p.u.uZoomBlur, prefs.cameraPunch ? Math.min(1, audio.bigHit * 1.4 * I) : 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, artTex);
    gl.uniform1i(p.u.uTex, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, prevTex);
    gl.uniform1i(p.u.uTexPrev, 1);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1f(p.u.uMix, Math.max(0, Math.min(1, artMix.x)));
    gl.uniform1f(p.u.uHasArt, hasArt);
    gl.uniform1f(p.u.uHadArt, hadArt);
    gl.uniform1f(p.u.uRim, (0.18 + 0.9 * audio.hitPulse[2] * g.high + 0.6 * audio.bigHit * I) * Math.min(1.3, I));
    gl.uniform1f(p.u.uGlow, (0.1 + 0.25 * bass * g.low + 0.55 * audio.bigHit * I) * Math.min(1.4, I));
    gl.uniform1f(p.u.uTime, time);
    gl.uniform3fv(p.u.uPal, palUniform);
    fullscreen();

    // Lyrics (premultiplied), in the scene so the composite bends and blooms them.
    stats.lyricQuads = lyricLayer.frame(dt, performance.now() / 1000, stage.lyrics, stage.mix, W, H, dpr, palUniform, g);
    stats.drawCalls += stats.lyricQuads;

    // Sparks last, so ones shed by lyrics fly over the words.
    gl.blendFunc(gl.ONE, gl.ONE);
    const spriteCount = writeSprites();
    stats.sprites = spriteCount;
    if (spriteCount) {
      p = progs.sprite;
      gl.useProgram(p.p);
      gl.uniform2f(p.u.uRes, W, H);
      gl.uniform1f(p.u.uWhite, 0.45);
      gl.uniform3fv(p.u.uPal, palUniform);
      gl.bindBuffer(gl.ARRAY_BUFFER, spriteBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, spriteData, 0, spriteCount * SPRITE_STRIDE);
      gl.bindVertexArray(spriteVao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, spriteCount);
      stats.drawCalls++;
    }

    // Composite to screen.
    gl.disable(gl.BLEND);
    gl.bindTexture(gl.TEXTURE_2D, sceneTex);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, W, H);
    p = progs.comp;
    gl.useProgram(p.p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, sceneTex);
    gl.uniform1i(p.u.uScene, 0);
    gl.uniform2f(p.u.uRes, W, H);
    gl.uniform2f(p.u.uCenterUv, cx / W, 1 - cy / H);
    gl.uniform1f(p.u.uHalf, half);
    gl.uniform1f(p.u.uZoom, prefs.cameraPunch ? 1 - (0.022 * audio.bigHit + 0.004 * audio.ambientPulse) * I : 1);
    gl.uniform1f(p.u.uAberr, prefs.aberration ? (2 + 14 * audio.bigHit * I) * dpr : 0);
    gl.uniform1f(p.u.uBloom, prefs.bloom ? 0.9 + 0.5 * audio.bigHit * I : 0);
    gl.uniform1f(p.u.uGrain, prefs.grain ? 0.03 : 0);
    gl.uniform1f(p.u.uTime, time);
    gl.uniform4fv(p.u.uWaves, waveUniform);
    gl.uniform1f(p.u.uWaveCount, waves.length);
    gl.uniform3fv(p.u.uPal, palUniform);
    gl.uniform1f(p.u.uFloorY, floorY);
    gl.uniform1f(p.u.uFloorAmt, prefs.floor ? Math.min(1.5, 0.5 + 0.5 * g.low) : 0);
    gl.uniform1f(p.u.uWell, Math.min(1.2, (bass * 0.5 + pump.x * 0.4) * g.low));
    if (lyricRect) {
      gl.uniform4f(p.u.uCalm, lyricRect.x * dpr, lyricRect.y * dpr, (lyricRect.x + lyricRect.w) * dpr, (lyricRect.y + lyricRect.h) * dpr);
    } else {
      gl.uniform4f(p.u.uCalm, -1e5, -1e5, -1e5, -1e5);
    }
    fullscreen();

    const ms = performance.now() - t0;
    stats.frameMs += (ms - stats.frameMs) * 0.05;
    fpsAcc += dt;
    fpsFrames++;
    if (fpsAcc >= 0.5) {
      stats.fps = fpsFrames / fpsAcc;
      fpsAcc = 0;
      fpsFrames = 0;
      adaptScale(stats.fps, performance.now());
    }
  }

  return { stats, setArt, frame, lyricAt: (x, y) => lyricLayer.hitTest(x, y) };
}
