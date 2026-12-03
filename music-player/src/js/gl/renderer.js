// WebGL2 visualizer: one canvas, every effect on the GPU.
//
// Frame: background -> stars -> rays/shockwaves -> spectrum ring -> sparks
// -> cover, all into an offscreen target, then one composite pass (camera
// punch, refraction, chromatic split, mip-chain bloom, vignette, grain).
//
// Simulation (stars, sparks, bars, springs) runs on the CPU in the same
// rAF tick as audio polling; the GPU only receives small instance buffers.

import * as S from "./shaders.js";
import { buildRing } from "./ring.js";
import { audio } from "../audioState.js";
import { prefs } from "../prefs.js";
import { resolvePalette } from "../palette.js";
import { stageGeometry } from "../layout.js";

const MAX_STARS = 360;
const MAX_SPARKS = 900;
const MAX_WAVES = 6;
const SPRITE_STRIDE = 7; // pos2 vel2 size bright hue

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
    bars: 0,
    drawCalls: 0,
    contextLost: false,
  };
  if (!gl) {
    canvas.classList.add("no-gl");
    return { stats, setArt() {}, frame() {} };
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
    bar: program(S.BAR_VS, S.BAR_FS),
    fx: program(S.FULLSCREEN_VS, S.FX_FS),
    art: program(S.FULLSCREEN_VS, S.ART_FS),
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

  // Sprites (stars + sparks share one instance buffer).
  const spriteData = new Float32Array((MAX_STARS + MAX_SPARKS) * SPRITE_STRIDE);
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

  // Bars: static geometry buffer + dynamic height/peak/flash buffer.
  const barVao = gl.createVertexArray();
  const barStatic = gl.createBuffer();
  const barDynamic = gl.createBuffer();
  let ring = null;
  let barDyn = new Float32Array(0);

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
  const bars = {};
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
    seedStars();
  }

  // ----------------------------------------------------------- simulation
  const stars = [];
  function seedStars() {
    stars.length = 0;
    for (let i = 0; i < MAX_STARS; i++) {
      const band = i % 3; // 0 bass (bottom third), 1 mid, 2 treble (top third)
      const y0 = band === 0 ? 0.66 : band === 1 ? 0.33 : 0;
      stars.push({
        bx: Math.random(),
        by: y0 + Math.random() * 0.34,
        band,
        depth: 0.25 + Math.random() * 0.75,
        phase: Math.random() * Math.PI * 2,
        twinkle: Math.random() * Math.PI * 2,
        x: { x: 0, v: 0 },
        y: { x: 0, v: 0 },
        b: { x: 0.2, v: 0 },
        s: { x: 1, v: 0 },
        hue: band === 0 ? 0.1 : band === 1 ? 0.9 : 1.8,
      });
    }
  }

  const sparks = [];
  for (let i = 0; i < MAX_SPARKS; i++) sparks.push({ life: 0 });
  let sparkCursor = 0;
  function emitSpark(x, y, vx, vy, life, size, hue, bright = 1) {
    const s = sparks[sparkCursor];
    sparkCursor = (sparkCursor + 1) % MAX_SPARKS;
    Object.assign(s, { x, y, vx, vy, life, max: life, size, hue, bright });
  }

  const waves = [];
  const artScale = { x: 1, v: 0 };
  const tilt = { x: { x: 0, v: 0 }, y: { x: 0, v: 0 } };
  const pointer = { x: 0, y: 0 };
  window.addEventListener("pointermove", (e) => {
    pointer.x = (e.clientX / window.innerWidth) * 2 - 1;
    pointer.y = (e.clientY / window.innerHeight) * 2 - 1;
  });
  let lastMeteor = 0;
  let time = 0;
  let fpsAcc = 0;
  let fpsFrames = 0;

  const waveUniform = new Float32Array(MAX_WAVES * 4);
  const palUniform = new Float32Array(9);

  function simulate(dt, I, geo) {
    const { cx, cy, half, dpr } = geo;

    // Cover scale: spring with overshoot. Bass swell + big-hit pump + tempo breath.
    const target =
      1 + (0.035 * audio.bands[0] + 0.07 * audio.bigHit + 0.012 * audio.ambientPulse) * I * (prefs.cameraPunch ? 1 : 0.4);
    spring(artScale, target, 340, 15, dt);
    const tx = prefs.parallax ? pointer.x : 0;
    const ty = prefs.parallax ? pointer.y : 0;
    spring(tilt.x, tx, 60, 11, dt);
    spring(tilt.y, ty, 60, 11, dt);

    // Shockwaves on the peak tier.
    if (audio.bigHitEvent > 0 && prefs.shockwaves) {
      waves.push({ r: 0, s: audio.bigHitEvent * I, hue: Math.random() * 2 });
      if (waves.length > MAX_WAVES) waves.shift();
    }
    for (const w of waves) {
      w.r += (420 + w.r * 1.4) * dpr * dt;
      w.s *= Math.exp(-dt * 2.4);
    }
    while (waves.length && waves[0].s < 0.01) waves.shift();

    // Spectrum ring: log-spaced bands -> bars, spatial + temporal smoothing,
    // falling peak caps, onset flashes.
    const n = ring.half;
    const maxLen = half * (0.42 + 0.5 * Math.min(1.5, I));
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
    // Mirror both halves.
    for (let side = 0; side < 2; side++) {
      for (let i = 0; i < n; i++) {
        const o = (side * n + i) * 3;
        barDyn[o] = bars.height[i];
        barDyn[o + 1] = bars.peak[i];
        barDyn[o + 2] = bars.flash[i];
      }
    }

    // Sparks: burst off the ring on peaks, small flecks on treble hits.
    if (prefs.sparks) {
      const ringR = half * artScale.x;
      if (audio.bigHitEvent > 0) {
        const count = Math.round(110 * Math.min(1.5, I) * audio.bigHitEvent);
        for (let k = 0; k < count; k++) {
          const j = Math.floor(Math.random() * ring.count);
          const bi = j % n;
          const bx = ring.statics[j * 5];
          const by = ring.statics[j * 5 + 1];
          const nx = ring.statics[j * 5 + 2];
          const ny = ring.statics[j * 5 + 3];
          const out = ringR + half * 0.08 + bars.height[bi];
          const sp = (260 + Math.random() * 720) * dpr;
          const jit = (Math.random() - 0.5) * 0.5;
          emitSpark(
            cx + bx * ringR + nx * (out - ringR),
            cy + by * ringR + ny * (out - ringR),
            (nx + -ny * jit) * sp,
            (ny + nx * jit) * sp,
            0.5 + Math.random() * 0.9,
            (1.8 + Math.random() * 2.8) * dpr,
            Math.random() * 2,
            1.4
          );
        }
      }
      if (audio.hitEvents[2] > 0) {
        for (let k = 0; k < 8; k++) {
          const a = Math.random() * Math.PI * 2;
          const r = half * (1.4 + Math.random() * 1.2);
          emitSpark(cx + Math.cos(a) * r, cy + Math.sin(a) * r, Math.cos(a) * 60 * dpr, Math.sin(a) * 60 * dpr, 0.35, 1.3 * dpr, 2, 0.9);
        }
      }
      // Rare meteor — an easter egg, not a mechanic.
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

    // Stars: idle drift that never stops, spring-back displacement on
    // their own band's hits, hyperspace streak on peaks.
    const drift = 0.12 + audio.trend * 0.55 + audio.temperament * 0.3;
    for (const st of stars) {
      st.phase += drift * dt * (0.4 + st.depth);
      st.twinkle += dt * (0.8 + st.depth * 2);
      const hit = audio.hitEvents[st.band];
      if (hit > 0) {
        st.x.v += Math.cos(st.phase * 3.1) * hit * 260 * dpr * st.depth;
        st.y.v += Math.sin(st.phase * 2.3) * hit * 260 * dpr * st.depth;
        st.b.v += hit * 26;
        st.s.v += hit * 14;
      }
      if (audio.bigHitEvent > 0 && prefs.cameraPunch) {
        const px = st.bx * W - cx;
        const py = st.by * H - cy;
        const d = Math.hypot(px, py) + 1;
        const k = audio.bigHitEvent * I * 900 * dpr * st.depth;
        st.x.v += (px / d) * k;
        st.y.v += (py / d) * k;
      }
      spring(st.x, 0, 38, 7, dt);
      spring(st.y, 0, 38, 7, dt);
      const base = 0.16 + audio.trend * 0.35 + 0.08 * Math.sin(st.twinkle);
      spring(st.b, base, 70, 12, dt);
      spring(st.s, 1, 90, 10, dt);
    }
  }

  function writeSprites(geo, I) {
    const { dpr } = geo;
    let k = 0;
    const px = tilt.x.x * 24 * dpr;
    const py = tilt.y.x * 16 * dpr;
    if (prefs.starfield) {
      for (const st of stars) {
        const x = st.bx * W + Math.cos(st.phase) * 7 * dpr * st.depth - px * st.depth + st.x.x;
        const y = st.by * H + Math.sin(st.phase * 0.8) * 5 * dpr * st.depth - py * st.depth + st.y.x;
        const o = k * SPRITE_STRIDE;
        spriteData[o] = x;
        spriteData[o + 1] = y;
        spriteData[o + 2] = st.x.v * 0.022;
        spriteData[o + 3] = st.y.v * 0.022;
        spriteData[o + 4] = (1.1 + st.depth * 1.9) * dpr * Math.max(0.3, st.s.x);
        spriteData[o + 5] = Math.max(0, st.b.x) * (0.5 + st.depth) * Math.min(1.4, 0.4 + I * 0.6);
        spriteData[o + 6] = st.hue;
        k++;
      }
    }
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
    stats.sprites = k;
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
  function setPal(prog, pal) {
    palUniform.set(pal[0], 0);
    palUniform.set(pal[1], 3);
    palUniform.set(pal[2], 6);
    gl.uniform3fv(prog.u.uPal, palUniform);
  }

  function fullscreen() {
    gl.bindVertexArray(emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    stats.drawCalls++;
  }

  let lost = false;
  canvas.addEventListener("webglcontextlost", (e) => {
    e.preventDefault();
    lost = true;
    stats.contextLost = true;
  });
  canvas.addEventListener("webglcontextrestored", () => location.reload());

  function frame(dt) {
    if (lost) return;
    const t0 = performance.now();
    resize();
    if (prefs.barCount !== stats.bars) rebuildBars(prefs.barCount);
    time += dt;
    stats.drawCalls = 0;

    const I = prefs.intensity;
    const dpr = W / Math.max(1, canvas.clientWidth);
    const g0 = stageGeometry(canvas.clientWidth, canvas.clientHeight);
    const cx = g0.cx * dpr;
    const cy = g0.cy * dpr;
    const baseHalf = g0.half * dpr;
    const geo = { cx, cy, half: baseHalf, dpr };
    simulate(dt, I, geo);
    const half = baseHalf * artScale.x;
    spring(artMix, 1, 30, 11, dt);
    if (artMix.x > 1) artMix.x = 1;
    const pal = resolvePalette(prefs.palette, audio.temperament);

    gl.bindFramebuffer(gl.FRAMEBUFFER, sceneFbo);
    gl.viewport(0, 0, W, H);
    gl.disable(gl.BLEND);

    // Background
    let p = progs.bg;
    gl.useProgram(p.p);
    gl.uniform2f(p.u.uRes, W, H);
    gl.uniform1f(p.u.uTime, time);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, artTex);
    gl.uniform1i(p.u.uArt, 0);
    gl.uniform1f(p.u.uHasArt, hasArt && prefs.backdrop ? 1 : 0);
    gl.uniform1f(p.u.uBackdrop, artMix.x);
    setPal(p, pal);
    gl.uniform1f(p.u.uBass, audio.bands[0] * I);
    gl.uniform1f(p.u.uEnergy, audio.energy * I);
    gl.uniform1f(p.u.uTemper, audio.temperament);
    gl.uniform1f(p.u.uBig, audio.bigHit * I);
    gl.uniform1f(p.u.uPulse, audio.ambientPulse);
    gl.uniform1f(p.u.uNebula, Math.min(1.5, I));
    gl.uniform2f(p.u.uCenter, cx, cy);
    gl.uniform1f(p.u.uHalf, half);
    fullscreen();

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);

    // Rays + shockwaves
    if (prefs.rays || waves.length) {
      p = progs.fx;
      gl.useProgram(p.p);
      gl.uniform2f(p.u.uRes, W, H);
      gl.uniform2f(p.u.uCenter, cx, cy);
      gl.uniform1f(p.u.uHalf, half);
      gl.uniform1f(p.u.uTime, time);
      gl.uniform1f(p.u.uRays, prefs.rays ? (0.025 + 0.12 * audio.energy + 0.22 * audio.bigHit) * I : 0);
      waveUniform.fill(0);
      waves.forEach((w, i) => waveUniform.set([w.r, w.s * 0.9, w.hue, 0], i * 4));
      gl.uniform4fv(p.u.uWaves, waveUniform);
      gl.uniform1f(p.u.uWaveCount, waves.length);
      setPal(p, pal);
      fullscreen();
    }

    // Sprites (stars + sparks)
    const spriteCount = writeSprites(geo, I);
    if (spriteCount) {
      p = progs.sprite;
      gl.useProgram(p.p);
      gl.uniform2f(p.u.uRes, W, H);
      gl.uniform1f(p.u.uWhite, 0.45);
      setPal(p, pal);
      gl.bindBuffer(gl.ARRAY_BUFFER, spriteBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, spriteData, 0, spriteCount * SPRITE_STRIDE);
      gl.bindVertexArray(spriteVao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, spriteCount);
      stats.drawCalls++;
    }

    // Spectrum ring
    if (prefs.ring) {
      p = progs.bar;
      gl.useProgram(p.p);
      gl.uniform2f(p.u.uRes, W, H);
      gl.uniform2f(p.u.uCenter, cx, cy);
      gl.uniform1f(p.u.uHalf, half);
      const outward = prefs.ringDirection !== "inward";
      gl.uniform1f(p.u.uDir, outward ? 1 : -1);
      gl.uniform1f(p.u.uGap, half * 0.08);
      gl.uniform1f(p.u.uMaxLen, half * (0.42 + 0.5 * Math.min(1.5, I)));
      const perim = half * 2 * 3.75; // squircle perimeter ≈ 3.75 × side
      gl.uniform1f(p.u.uWidth, Math.max(1.5 * dpr, (perim / ring.count) * 0.42));
      gl.uniform1f(p.u.uGlow, 7 * dpr);
      gl.uniform1f(p.u.uIntensity, 0.75 + 0.35 * Math.min(1.5, I));
      setPal(p, pal);
      gl.bindBuffer(gl.ARRAY_BUFFER, barDynamic);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, barDyn);
      gl.bindVertexArray(barVao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, ring.count);
      stats.drawCalls++;
    }

    // Cover (premultiplied: shadow darkens, halo/rim add)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    p = progs.art;
    gl.useProgram(p.p);
    gl.uniform2f(p.u.uRes, W, H);
    gl.uniform2f(p.u.uCenter, cx, cy);
    gl.uniform1f(p.u.uHalf, half);
    gl.uniform2f(p.u.uTilt, tilt.x.x * 0.6, tilt.y.x * 0.6);
    const ab = prefs.aberration ? (1.2 * audio.hitPulse[2] + 9 * audio.bigHit) * I * dpr : 0;
    gl.uniform1f(p.u.uAberr, ab);
    gl.uniform1f(p.u.uZoomBlur, prefs.cameraPunch ? Math.min(1, audio.bigHit * 1.4 * I) : 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, artTex);
    gl.uniform1i(p.u.uTex, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, prevTex);
    gl.uniform1i(p.u.uTexPrev, 1);
    gl.uniform1f(p.u.uMix, Math.max(0, Math.min(1, artMix.x)));
    gl.uniform1f(p.u.uHasArt, hasArt);
    gl.uniform1f(p.u.uHadArt, hadArt);
    gl.uniform1f(p.u.uRim, (0.18 + 0.9 * audio.hitPulse[2] + 0.6 * audio.bigHit) * Math.min(1.3, I));
    gl.uniform1f(p.u.uGlow, (0.1 + 0.25 * audio.bands[0] + 0.55 * audio.bigHit) * Math.min(1.4, I));
    gl.uniform1f(p.u.uTime, time);
    setPal(p, pal);
    fullscreen();

    // Composite to screen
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
    gl.uniform1f(p.u.uWaveCount, prefs.shockwaves ? waves.length : 0);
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

  return { stats, setArt, frame };
}
