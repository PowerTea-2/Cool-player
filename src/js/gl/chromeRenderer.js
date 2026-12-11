// WebGL2 visualizer for the chrome theme: liquid metal, Y2K. One raymarched
// scene holds the stage, and a few passes over it add what a raymarch
// can't afford.
//
//   scene      (raymarched, chromeShaders.js SCENE_FS)
//              the cover, a domed glass pillow in a chrome tube bezel; the
//              playhead, a liquid bead riding the bezel;
//              LOWS: globules on two orbit rings that swell, merge and get
//              flung outward; a mirror floor whose grid runs to the
//              horizon and ripples on every kick;
//              MIDS: ferrofluid spikes off the bezel, one per slice of the
//              mid spectrum; plucks run round them; the rings tilt;
//              HIGHS: thin-film iridescence on every chrome surface.
//   lyrics     (110)  chrome lettering, pillowed from the shared layer.
//   particles         droplets splashed off the globules on big hits (they
//                     bounce on the floor), bubbles released from the spike
//                     tips on mid hits, star glints on hats.
//   composite         kick shockwaves refract the frame, big hits bulge it,
//                     chromatic split, holographic bloom, cross-star flares
//                     off highlights (the highs), flash, vignette.
//
// The camera is the dot theme's: it orbits the cover with the pointer,
// drifts when the pointer rests, dollies on kicks, shakes on big hits and
// rolls on mid hits. World units are CSS px, y up, so the stage lines up
// with the DOM at rest.

import * as S from "./chromeShaders.js";
import { LYRIC_VS, LYRIC_FS } from "./shaders.js";
import { createLyricsLayer } from "./lyrics.js";
import { createProgram } from "./program.js";
import { createAdaptiveScale, targetFps } from "./adaptive.js";
import { spring } from "./spring.js";
import { chainInto, invert, perspective, project, rotateX, rotateY, rotateZ, translate } from "./mat4.js";
import { audio } from "../audioState.js";
import { prefs } from "../prefs.js";

const Z = { lyrics: 110 };
const MAX_PARTICLES = 1200;
const PART_STRIDE = 8; // x y z radius | alpha type spin seed
const MAX_WAVES = 6;
const MAX_PLUCKS = 4;
const SPIKES = 64;
const BLOBS = 6;
const TAU = Math.PI * 2;
const SQN = 4.6;
// Lyrics: past lines a cool grey, the sung edge white, glints pink.
const LYRIC_PAL = new Float32Array([0.62, 0.64, 0.72, 1, 1, 1, 1, 0.5, 0.86]);
const DROPLET = 0;
const BUBBLE = 1;
const STAR = 2;

const ease = (x, target, rate, dt) => x + (target - x) * (1 - Math.exp(-rate * dt));
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

/** Where the bezel's center line crosses the unit direction (dx, dy). */
function bezelR(half, dx, dy) {
  const ax = Math.abs(dx) + 1e-4;
  const ay = Math.abs(dy) + 1e-4;
  return (half * 1.06) / Math.pow(Math.pow(ax, SQN) + Math.pow(ay, SQN), 1 / SQN);
}

/** Row-major 3x3 rotation (ring space -> world); uploaded as is, GLSL reads its transpose. */
function ringBasis(tiltX, tiltY, precess, out) {
  // Ring space has the ring in its xz plane. Stand it up to face the
  // camera (x by 90 degrees), tilt it, then turn the tilt about z.
  const m = (a, b) => {
    const r = new Array(9).fill(0);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) r[i * 3 + j] += a[i * 3 + k] * b[k * 3 + j];
    return r;
  };
  const rx = (a) => [1, 0, 0, 0, Math.cos(a), -Math.sin(a), 0, Math.sin(a), Math.cos(a)];
  const ry = (a) => [Math.cos(a), 0, Math.sin(a), 0, 1, 0, -Math.sin(a), 0, Math.cos(a)];
  const rz = (a) => [Math.cos(a), -Math.sin(a), 0, Math.sin(a), Math.cos(a), 0, 0, 0, 1];
  const r = m(rz(precess), m(ry(tiltY), m(rx(tiltX), rx(Math.PI / 2))));
  for (let i = 0; i < 9; i++) out[i] = r[i];
  return out;
}

export function createChromeVisualizer(canvas) {
  // Shares the canvas, and so the context, with the other themes.
  const gl = canvas.getContext("webgl2");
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
    bars: SPIKES,
    waves: 0,
    lyricQuads: 0,
    drawCalls: 0,
    contextLost: false,
  };
  if (!gl) throw new Error("WebGL2 is unavailable");

  const dbg = gl.getExtension("WEBGL_debug_renderer_info");
  stats.gpu = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
  let halfFloat = Boolean(gl.getExtension("EXT_color_buffer_float"));

  // ---------------------------------------------------------------- GL setup
  const progs = {
    scene: createProgram(gl, S.FULLSCREEN_VS, S.SCENE_FS),
    lyricChrome: createProgram(gl, S.PLANE_VS, S.LYRIC_FS),
    particle: createProgram(gl, S.PARTICLE_VS, S.PARTICLE_FS),
    comp: createProgram(gl, S.FULLSCREEN_VS, S.COMPOSITE_FS),
    lyric: createProgram(gl, LYRIC_VS, LYRIC_FS),
  };
  const emptyVao = gl.createVertexArray();

  const partData = new Float32Array(MAX_PARTICLES * PART_STRIDE);
  const partVao = gl.createVertexArray();
  gl.bindVertexArray(partVao);
  {
    const b = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-0.5, -0.5, 0.5, -0.5, -0.5, 0.5, 0.5, 0.5]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  }
  const partBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, partBuf);
  gl.bufferData(gl.ARRAY_BUFFER, partData.byteLength, gl.DYNAMIC_DRAW);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 4, gl.FLOAT, false, PART_STRIDE * 4, 0);
  gl.vertexAttribDivisor(1, 1);
  gl.enableVertexAttribArray(2);
  gl.vertexAttribPointer(2, 4, gl.FLOAT, false, PART_STRIDE * 4, 16);
  gl.vertexAttribDivisor(2, 1);
  gl.bindVertexArray(null);

  function makeTex() {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([60, 60, 70, 255]));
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

  /** (Re)allocates a mipmapped render target; false if it can't be drawn to. */
  function allocTarget(tex, fbo, w, h, internal, type) {
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, gl.RGBA, type, null);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return ok;
  }

  const sceneTex = gl.createTexture();
  const sceneFbo = gl.createFramebuffer();
  const lyricTex = gl.createTexture();
  const lyricFbo = gl.createFramebuffer();
  let W = 0;
  let H = 0;
  let LW = 0;
  let LH = 0;
  const adaptive = createAdaptiveScale();

  function resize() {
    const scale = adaptive.current();
    stats.scale = scale;
    stats.targetFps = targetFps();
    const dpr = Math.min(window.devicePixelRatio || 1, 2) * scale;
    const w = Math.max(2, Math.round(canvas.clientWidth * dpr));
    const h = Math.max(2, Math.round(canvas.clientHeight * dpr));
    // Another theme's renderer may have sized the shared canvas.
    if (w === W && h === H && canvas.width === w && canvas.height === h) return;
    W = canvas.width = w;
    H = canvas.height = h;
    const ok = allocTarget(sceneTex, sceneFbo, w, h, halfFloat ? gl.RGBA16F : gl.RGBA8, halfFloat ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE);
    if (!ok && halfFloat) {
      halfFloat = false; // driver can't render to RGBA16F — retry with RGBA8
      W = H = 0;
      return resize();
    }
    stats.width = w;
    stats.height = h;
    stats.sceneFormat = `${halfFloat ? "RGBA16F" : "RGBA8"}, ${Math.floor(Math.log2(Math.max(w, h))) + 1} mip levels`;
  }

  function resizeLyrics(w, h) {
    if (w === LW && h === LH) return;
    LW = w;
    LH = h;
    allocTarget(lyricTex, lyricFbo, w, h, gl.RGBA8, gl.UNSIGNED_BYTE);
  }

  // ----------------------------------------------------------- simulation
  const parts = [];
  for (let i = 0; i < MAX_PARTICLES; i++) parts.push({ x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, life: 0, max: 1, radius: 0, type: 0, spin: 0, vspin: 0, seed: 0, alpha: 1 });
  let partCursor = 0;
  /** World position and velocity (CSS px, y up). */
  function emit(type, x, y, z, vx, vy, vz, life, radius, alpha = 1) {
    const p = parts[partCursor];
    partCursor = (partCursor + 1) % MAX_PARTICLES;
    p.type = type;
    p.x = x;
    p.y = y;
    p.z = z;
    p.vx = vx;
    p.vy = vy;
    p.vz = vz;
    p.life = p.max = life;
    p.radius = radius;
    p.alpha = alpha;
    p.spin = Math.random() * TAU;
    p.vspin = (Math.random() - 0.5) * 3;
    p.seed = Math.random();
  }

  // Lines that finish shed chrome droplets and a few stars, from the
  // lyrics' plane.
  const lyricLayer = createLyricsLayer(gl, {
    prog: progs.lyric,
    vao: emptyVao,
    emitSpark: (x, y, vx, vy, life, size) => {
      const k = (camD - Z.lyrics) / camD;
      const wx = (x - camW / 2) * k;
      const wy = (camH / 2 - y) * k;
      if (Math.random() < 0.7) emit(DROPLET, wx, wy, Z.lyrics, vx * 1.4, -vy * 1.4 + 60, 40 + Math.random() * 80, life * 1.6, size * 1.1);
      else emit(STAR, wx, wy, Z.lyrics, vx * 0.5, -vy * 0.5, 0, life * 0.6, size * 3);
    },
  });

  const pointer = { x: 0, y: 0, at: -1e9 };
  window.addEventListener("pointermove", (e) => {
    pointer.x = (e.clientX / window.innerWidth) * 2 - 1;
    pointer.y = (e.clientY / window.innerHeight) * 2 - 1;
    pointer.at = performance.now();
  });
  document.documentElement.addEventListener("mouseleave", () => (pointer.at = -1e9));

  const cam = {
    yaw: { x: 0, v: 0 },
    pitch: { x: 0, v: 0 },
    roll: { x: 0, v: 0 },
    panX: { x: 0, v: 0 },
    panY: { x: 0, v: 0 },
    dolly: { x: 0, v: 0 },
    shakeX: { x: 0, v: 0 },
    shakeY: { x: 0, v: 0 },
  };
  let idle = 0;

  const waves = []; // lows: a ripple per kick, world px from under the cover
  const plucks = []; // mids: a pluck runs round the spikes, top to bottom
  const midSpec = new Float32Array(32);
  const spikeLen = new Float32Array(SPIKES);
  const artScale = { x: 1, v: 0 };
  const dome = { x: 0, v: 0 };
  const tilt = { x: 0, v: 0 }; // mids lean the rings
  // Globules: three on each ring, at their own speeds, so they catch up,
  // merge and part. `push` springs them out on kicks.
  const blobs = Array.from({ length: BLOBS }, (_, i) => ({
    ring: i < 3 ? 0 : 1,
    angle: (i % 3) * 2.1 + (i < 3 ? 0 : 1),
    speed: [0.42, 0.55, 0.71][i % 3] * (i < 3 ? 1 : -1),
    size: [0.27, 0.2, 0.15][i % 3],
    push: { x: 0, v: 0 },
    swell: { x: 0, v: 0 },
  }));
  const blobUniform = new Float32Array(BLOBS * 4);
  const ringA = new Float32Array(9);
  const ringB = new Float32Array(9);
  let time = 0;
  let envRot = 0;
  let flow = 0;
  const floorSpec = new Float32Array(32);
  let glint = 0;
  let bubbleDebt = 0;
  let fpsAcc = 0;
  let fpsFrames = 0;

  const waveUniform = new Float32Array(MAX_WAVES * 4);
  const screenWaves = new Float32Array(MAX_WAVES * 4);

  /** World position of a blob, relative to the cover's center. */
  function blobPos(b, half, out) {
    const R = (b.ring === 0 ? 1.72 : 2.06) * half + b.push.x * half;
    const m = b.ring === 0 ? ringA : ringB;
    const lx = R * Math.cos(b.angle);
    const lz = R * Math.sin(b.angle);
    out[0] = m[0] * lx + m[2] * lz;
    out[1] = m[3] * lx + m[5] * lz;
    out[2] = m[6] * lx + m[8] * lz;
    return out;
  }
  const tmp = [0, 0, 0];

  function simulate(dt, st, g, C) {
    const kick = audio.hitEvents[0];
    const mid = audio.hitEvents[1];
    const hat = audio.hitEvents[2];
    const punch = prefs.cameraPunch ? 1 : 0.25;
    const half = st.half * artScale.x;

    // Camera: the pointer orbits it around the cover; after a few still
    // seconds it drifts on its own. Underdamped, so every move overshoots.
    const depth = prefs.parallax ? prefs.parallaxDepth : 0;
    const still = performance.now() - pointer.at > 3000;
    idle = ease(idle, still ? 1 : 0, still ? 0.6 : 5, dt);
    const px = pointer.x + (0.6 * Math.sin(time * 0.19) - pointer.x) * idle;
    const py = pointer.y + (0.45 * Math.sin(time * 0.27 + 1.3) - pointer.y) * idle;
    spring(cam.yaw, -px * 0.34 * depth, 30, 5, dt);
    spring(cam.pitch, -py * 0.24 * depth, 30, 5, dt);
    spring(cam.panX, -px * 60 * depth, 30, 5, dt);
    spring(cam.panY, py * 40 * depth, 30, 5, dt);
    if (kick > 0.05) cam.dolly.v += kick * 0.8 * g.low * punch;
    if (audio.bigHitEvent > 0) {
      cam.dolly.v += audio.bigHitEvent * 1.3 * g.I * punch;
      cam.shakeX.v += (Math.random() - 0.5) * audio.bigHitEvent * 1200 * punch;
      cam.shakeY.v += (Math.random() - 0.5) * audio.bigHitEvent * 1200 * punch;
    }
    if (mid > 0.05) cam.roll.v += (Math.random() < 0.5 ? -1 : 1) * mid * 0.3 * g.mid * punch;
    spring(cam.dolly, 0.012 * audio.ambientPulse * punch, 120, 9, dt);
    cam.dolly.x = clamp(cam.dolly.x, -0.2, 0.32);
    spring(cam.roll, 0, 34, 5, dt);
    spring(cam.shakeX, 0, 220, 12, dt);
    spring(cam.shakeY, 0, 220, 12, dt);

    // LOWS: the cover breathes and its dome pumps; ripples cross the floor.
    const target = 1 + (0.04 * audio.bands[0] * g.low + 0.09 * audio.bigHit * g.I + 0.015 * audio.ambientPulse * g.I) * (0.4 + 0.6 * punch);
    spring(artScale, target, 300, 11, dt);
    if (kick > 0.05) dome.v += kick * 1.6 * g.low;
    spring(dome, 0.12 * Math.min(1.4, audio.bands[0] * g.low), 160, 8, dt);
    dome.x = clamp(dome.x, -0.1, 0.5);

    if (kick > 0.05 && prefs.chromeRipples) {
      waves.push({ r: half * 1.2, s: Math.min(1.4, kick * 0.9 + audio.bigHitEvent * 0.8) * g.low });
      if (waves.length > MAX_WAVES) waves.shift();
    }
    for (const w of waves) {
      w.r += (420 + w.r * 1.15) * dt;
      w.s *= Math.exp(-dt * 1.7);
    }
    while (waves.length && waves[0].s < 0.01) waves.shift();

    // Globules ride their rings; the bass swells them, kicks fling them
    // out and they fall back in, wobbling.
    const bass = Math.min(1.4, audio.bands[0] * g.low);
    const midE = Math.min(1.4, audio.bands[1] * g.mid);
    for (const b of blobs) {
      b.angle += (b.speed * (0.6 + 0.9 * midE) + audio.hitPulse[0] * 0.8 * Math.sign(b.speed) * g.low) * dt;
      if (kick > 0.05) {
        b.push.v += kick * (1.2 + Math.random()) * g.low;
        b.swell.v += kick * 2.2 * g.low;
      }
      if (audio.bigHitEvent > 0) b.push.v += audio.bigHitEvent * 2.2 * g.I;
      spring(b.push, 0, 70, 6, dt);
      spring(b.swell, 0, 160, 7, dt);
      b.push.x = clamp(b.push.x, -0.25, 0.45);
    }

    // MIDS: the rings lean with the mids and a mid hit knocks them.
    if (mid > 0.05) tilt.v += (Math.random() < 0.5 ? -1 : 1) * mid * 1.4 * g.mid;
    spring(tilt, 0.12 * Math.sin(time * 0.7) * midE, 40, 4, dt);
    const prec = 0.32 * Math.sin(time * 0.11);
    ringBasis(-0.62 + tilt.x * 0.6, 0.18 * Math.sin(time * 0.23), prec, ringB);
    ringBasis(0.12 * Math.sin(time * 0.31 + 1), 0.6 + tilt.x, -prec * 0.7, ringA);

    for (let i = 0; i < 32; i++) {
      const v = Math.min(1, Math.pow(audio.spectrum[16 + i], 1.15) * (0.9 + 0.35 * (i / 31)) * Math.min(1.5, g.mid));
      midSpec[i] += (v - midSpec[i]) * (1 - Math.exp(-(v > midSpec[i] ? 24 : 6) * dt));
    }
    if (mid > 0.05) {
      plucks.push({ p: 0, s: Math.min(1.2, mid * 1.4) * g.mid });
      if (plucks.length > MAX_PLUCKS) plucks.shift();
    }
    for (const p of plucks) {
      p.p += dt * 1.6;
      p.s *= Math.exp(-dt * 1.4);
    }
    while (plucks.length && (plucks[0].s < 0.01 || plucks[0].p > 1.4)) plucks.shift();
    // Spikes: 0 at the top, clockwise; mirrored, so both sides read the
    // same bins, low mids at the top. A pluck runs from the top down both
    // sides at once.
    for (let k = 0; k < SPIKES; k++) {
      const u = Math.abs((((k + 0.5) / SPIKES + 0.5) % 1) - 0.5) * 2;
      const f = u * 31;
      const i0 = Math.floor(f);
      const lv = midSpec[i0] + (midSpec[Math.min(31, i0 + 1)] - midSpec[i0]) * (f - i0);
      let pl = 0;
      for (const p of plucks) {
        const x = (u - p.p) / 0.09;
        pl += Math.exp(-x * x) * p.s;
      }
      const wob = 0.5 + 0.5 * Math.sin(time * 2.3 + k * 0.9);
      spikeLen[k] = half * (0.02 + 0.03 * wob * (0.3 + midE) + 0.62 * Math.pow(lv, 1.25) + 0.22 * Math.min(1.2, pl));
    }

    // HIGHS: hats light star glints on the globules and across the frame.
    if (hat > 0.04) glint = Math.min(1, hat * 1.8) * g.high;
    glint *= Math.exp(-dt * 5);
    // The backdrop sways but never turns: the bright studio behind the
    // camera stays behind it, seen only in reflections.
    envRot = 0.22 * Math.sin(time * 0.045) + 0.06 * Math.sin(time * 0.13);

    // FLOOR: the grid glides toward the camera, quicker as the music fills
    // out; the polar equalizer reads the whole spectrum, lows at the front.
    flow += dt * (0.12 + 0.5 * audio.ambientPulse * g.I + 0.6 * audio.bands[0] * g.low);
    if (flow > 1e4) flow -= 1e4;
    for (let i = 0; i < 32; i++) {
      const band = i < 6 ? g.low : i < 18 ? g.mid : g.high;
      const v = Math.min(1, Math.pow(audio.spectrum[i * 2] * 0.6 + audio.spectrum[i * 2 + 1] * 0.6, 1.2) * (0.8 + 0.5 * (i / 31)) * Math.min(1.5, band));
      floorSpec[i] += (v - floorSpec[i]) * (1 - Math.exp(-(v > floorSpec[i] ? 20 : 5) * dt));
    }
    if (hat > 0.04 && prefs.chromeStars) {
      const n = Math.round(2 + hat * 6 * Math.min(1.5, g.high));
      for (let i = 0; i < n; i++) {
        if (Math.random() < 0.6) {
          const b = blobs[(Math.random() * BLOBS) | 0];
          blobPos(b, half, tmp);
          const r = half * b.size * (1 + bass);
          emit(STAR, C[0] + tmp[0] - r * 0.3, C[1] + tmp[1] + r * 0.35, C[2] + tmp[2] + r, 0, 0, 0, 0.3 + Math.random() * 0.4, 8 + Math.random() * 14 * (1 + hat));
        } else {
          const a = Math.random() * TAU;
          const rr = half * (1.2 + Math.random() * 1.6);
          emit(STAR, C[0] + Math.sin(a) * rr, C[1] + Math.cos(a) * rr * 0.8, C[2] + 60 + Math.random() * 200, 0, 0, 0, 0.3 + Math.random() * 0.5, 6 + Math.random() * 12);
        }
      }
    }

    // Droplets: big hits splash them off the globules; kicks flick a few
    // off the spike tips. They fall and bounce on the floor.
    if (prefs.sparks) {
      if (audio.bigHitEvent > 0) {
        for (const b of blobs) {
          blobPos(b, half, tmp);
          const n = Math.round(9 * Math.min(1.5, g.I) * audio.bigHitEvent);
          const r = half * b.size;
          for (let i = 0; i < n; i++) {
            const a = Math.random() * TAU;
            const sp = 200 + Math.random() * 520;
            emit(DROPLET, C[0] + tmp[0], C[1] + tmp[1], C[2] + tmp[2] + r, Math.cos(a) * sp, Math.sin(a) * sp * 0.7 + 260, 80 + Math.random() * 260, 1.4 + Math.random() * 1.4, 2 + Math.random() * 5);
          }
        }
      }
      if (kick > 0.25 && prefs.chromeSpikes) {
        for (let i = 0; i < Math.round(3 * kick * g.low); i++) {
          const k = (Math.random() * SPIKES) | 0;
          const a = ((k + 0.5) / SPIKES) * TAU;
          const dx = Math.sin(a);
          const dy = Math.cos(a);
          const R = bezelR(half, dx, dy) + spikeLen[k];
          emit(DROPLET, C[0] + dx * R, C[1] + dy * R, C[2] + spikeLen[k] * 0.32, dx * 260, dy * 260 + 120, 60, 1.2 + Math.random(), 1.5 + Math.random() * 2.5);
        }
      }
    }

    // Bubbles: released from the spike tips on mid hits, and a trickle
    // rising off the floor that the highs thicken.
    if (prefs.chromeBubbles) {
      if (mid > 0.08) {
        for (let i = 0; i < Math.round(1 + mid * 4 * Math.min(1.5, g.mid)); i++) {
          const k = (Math.random() * SPIKES) | 0;
          const a = ((k + 0.5) / SPIKES) * TAU;
          const dx = Math.sin(a);
          const dy = Math.cos(a);
          const R = bezelR(half, dx, dy) + spikeLen[k] + half * 0.05;
          emit(BUBBLE, C[0] + dx * R, C[1] + dy * R, C[2] + 20, dx * 50, 30 + dy * 30, 20, 3 + Math.random() * 3, half * (0.04 + Math.random() * 0.08), 0.9);
        }
      }
      bubbleDebt += dt * (0.5 + 3 * audio.bands[2] * g.high) * (audio.playing ? 1 : 0.3);
      while (bubbleDebt > 1) {
        bubbleDebt -= 1;
        const x = C[0] + (Math.random() - 0.5) * st.w * 0.9;
        emit(BUBBLE, x, floorWorld + 8, -Math.random() * 300, 0, 40 + Math.random() * 40, 10, 5 + Math.random() * 4, 5 + Math.random() * 14, 0.8);
      }
    }

    for (const p of parts) {
      if (p.life <= 0) continue;
      p.life -= dt;
      p.spin += p.vspin * dt;
      if (p.type === DROPLET) {
        const drag = Math.exp(-dt * 0.8);
        p.vx *= drag;
        p.vz *= drag;
        p.vy -= 980 * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.z += p.vz * dt;
        if (prefs.chromeFloor && p.y - p.radius < floorWorld && p.vy < 0) {
          p.y = floorWorld + p.radius;
          p.vy = -p.vy * 0.45;
          p.vx *= 0.75;
        }
      } else if (p.type === BUBBLE) {
        p.vx = p.vx * Math.exp(-dt * 0.6) + Math.sin(time * 2.2 + p.seed * 30) * 18 * dt;
        p.vy += 6 * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.z += p.vz * dt;
        // Popped: a star where it was.
        if (p.life <= 0 && prefs.chromeStars) emit(STAR, p.x, p.y, p.z, 0, 0, 0, 0.25, p.radius * 1.1, 0.7);
      } else {
        p.x += p.vx * dt;
        p.y += p.vy * dt;
      }
    }
  }

  function writeParticles() {
    let k = 0;
    for (const p of parts) {
      if (p.life <= 0) continue;
      const o = k * PART_STRIDE;
      const f = p.life / p.max;
      partData[o] = p.x;
      partData[o + 1] = p.y;
      partData[o + 2] = p.z;
      let r = p.radius;
      let a = p.alpha;
      if (p.type === STAR) {
        // Flashes up, then fades.
        const t = 1 - f;
        a *= Math.min(1, t * 8) * Math.pow(f, 1.2);
        r *= 0.6 + 0.4 * Math.min(1, t * 6);
      } else if (p.type === BUBBLE) {
        a *= Math.min(1, (1 - f) * 6) * Math.min(1, f * 8);
        r *= Math.min(1, (1 - f) * 10);
      } else {
        a *= Math.min(1, f * 4);
      }
      partData[o + 3] = r;
      partData[o + 4] = a;
      partData[o + 5] = p.type;
      partData[o + 6] = p.spin;
      partData[o + 7] = p.seed;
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
    [prevTex, artTex] = [artTex, prevTex];
    hadArt = hasArt;
    if (img) {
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
  let PV = null;
  let invPV = null;
  const camParts = Array.from({ length: 7 }, () => new Float32Array(16));
  const pvMatrix = new Float32Array(16);
  const invMatrix = new Float32Array(16);
  let camW = 1;
  let camH = 1;
  let camD = 1;
  let floorWorld = -1e5;
  const C = [0, 0, 0];

  function plane(prog, z, x0, y0, x1, y1) {
    gl.uniformMatrix4fv(prog.u.uPV, false, PV);
    gl.uniform4f(prog.u.uRect, x0, y0, x1, y1);
    gl.uniform2f(prog.u.uStage, camW, camH);
    gl.uniform1f(prog.u.uZ, z);
    gl.uniform1f(prog.u.uD, camD);
    gl.bindVertexArray(emptyVao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    stats.drawCalls++;
  }

  // The studio's live state, shared by every program that reflects it.
  let envHigh = 0;
  let envBeat = 0;
  let envLow = 0;
  let envMid = 0;
  function setEnv(p) {
    gl.uniform1f(p.u.uEnvRot, envRot);
    gl.uniform1f(p.u.uHigh, envHigh);
    gl.uniform1f(p.u.uBeat, envBeat);
    gl.uniform1f(p.u.uLowE, envLow);
    gl.uniform1f(p.u.uMidE, envMid);
    gl.uniform1f(p.u.uTime, time);
  }

  let lost = false;
  canvas.addEventListener("webglcontextlost", () => {
    lost = true;
    stats.contextLost = true;
  });

  let lyricDraws = 0;

  /** @param st layout from layout.js, in CSS px */
  function frame(dt, st) {
    if (lost) return;
    const t0 = performance.now();
    resize();
    time += dt;
    stats.drawCalls = 0;

    const I = prefs.intensity;
    const g = { I, low: I * prefs.lowGain, mid: I * prefs.midGain, high: I * prefs.highGain };
    const sw = st.w;
    const sh = st.h;
    C[0] = st.cx - sw / 2;
    C[1] = sh / 2 - st.cy;
    C[2] = 0;
    floorWorld = sh / 2 - st.floorY;
    simulate(dt, st, g, C);
    spring(artMix, 1, 30, 11, dt);
    if (artMix.x > 1) artMix.x = 1;

    const half = st.half * artScale.x;
    const tube = half * 0.075;
    const bass = Math.min(1.4, audio.bands[0] * g.low);
    envHigh = Math.min(1.4, (audio.bands[2] * 0.8 + audio.hitPulse[2] * 0.6) * g.high);
    envBeat = audio.ambientPulse * I;
    envLow = Math.min(1.4, bass + audio.hitPulse[0] * 0.5 * g.low);
    envMid = Math.min(1.4, (audio.bands[1] + audio.hitPulse[1] * 0.5) * g.mid);

    // Camera: orbit around the cover, dolly toward it.
    camW = sw;
    camH = sh;
    camD = sh * 1.25;
    const pvx = st.cx - sw / 2;
    const pvy = sh / 2 - st.cy;
    const bank = clamp(cam.yaw.v * 0.035, -0.1, 0.1);
    perspective(2 * Math.atan(sh / 2 / camD), sw / sh, 10, camD + 6000, camParts[0]);
    translate(cam.shakeX.x, cam.shakeY.x, -camD * (1 - cam.dolly.x), camParts[1]);
    translate(pvx, pvy, 0, camParts[2]);
    rotateZ(cam.roll.x + bank, camParts[3]);
    rotateX(cam.pitch.x, camParts[4]);
    rotateY(cam.yaw.x, camParts[5]);
    translate(-pvx + cam.panX.x, -pvy + cam.panY.x, 0, camParts[6]);
    PV = chainInto(pvMatrix, camParts);
    invPV = invert(PV, invMatrix);
    if (!invPV) return;

    // Lyrics first, offscreen at CSS resolution; the chrome pass samples them.
    const lyricRect = st.lyrics && st.mix > 0.01 ? st.lyrics : null;
    if (prefs.lyrics || lyricDraws > 0) {
      resizeLyrics(Math.max(2, Math.round(sw)), Math.max(2, Math.round(sh)));
      gl.bindFramebuffer(gl.FRAMEBUFFER, lyricFbo);
      gl.viewport(0, 0, LW, LH);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      lyricDraws = lyricLayer.frame(dt, performance.now() / 1000, st.lyrics, st.mix, LW, LH, 1, LYRIC_PAL, g);
      if (lyricDraws) {
        gl.bindTexture(gl.TEXTURE_2D, lyricTex);
        gl.generateMipmap(gl.TEXTURE_2D);
      }
      stats.lyricQuads = lyricDraws;
      stats.drawCalls += lyricDraws;
    } else {
      stats.lyricQuads = 0;
    }

    // ------------------------------------------------------------ scene
    gl.bindFramebuffer(gl.FRAMEBUFFER, sceneFbo);
    gl.viewport(0, 0, W, H);
    gl.disable(gl.BLEND);
    let p = progs.scene;
    gl.useProgram(p.p);
    setEnv(p);
    gl.uniformMatrix4fv(p.u.uInvPV, false, invPV);
    gl.uniform3f(p.u.uC, C[0], C[1], C[2]);
    gl.uniform1f(p.u.uHalf, half);
    gl.uniform1f(p.u.uTube, tube);
    gl.uniform1f(p.u.uDome, half * (0.05 + 0.16 * dome.x));
    gl.uniform1f(p.u.uGoo, prefs.chromeGoo);
    gl.uniform1f(p.u.uIri, prefs.chromeIri * (0.35 + 0.9 * envHigh + glint * 0.6));
    gl.uniform1f(p.u.uPulse, Math.min(1, audio.hitPulse[0] * g.low));
    const progress = audio.duration > 0 ? clamp(audio.position / audio.duration, 0, 1) : 0;
    gl.uniform1f(p.u.uProg, progress);
    gl.uniform1fv(p.u.uSpk, spikeLen);
    gl.uniform1f(p.u.uSpkOn, prefs.chromeSpikes ? 1 : 0);
    // How far the spikes can reach, which bounds them for the march.
    let maxSpike = 0;
    for (let k = 0; k < SPIKES; k++) maxSpike = Math.max(maxSpike, spikeLen[k]);
    const spikeReach = half * 1.06 * 1.25 + tube * 0.9 + maxSpike * 1.06 + 2;
    gl.uniform1f(p.u.uSpkReach, spikeReach);
    // Globules, and how far the cluster reaches for the bounding sphere.
    let reach = Math.max(half * 1.06 * 1.25 + tube * 2, prefs.chromeSpikes ? spikeReach : 0);
    if (prefs.chromeRings) reach = Math.max(reach, half * 2.06 + tube);
    for (let i = 0; i < BLOBS; i++) {
      const b = blobs[i];
      if (!prefs.chromeBlobs) {
        blobUniform[i * 4 + 3] = 0;
        continue;
      }
      blobPos(b, half, tmp);
      const r = half * b.size * (0.8 + 0.6 * bass + 0.3 * b.swell.x) * (0.9 + 0.1 * Math.sin(time * 3 + i));
      blobUniform.set([tmp[0], tmp[1], tmp[2], Math.max(1, r)], i * 4);
      reach = Math.max(reach, Math.hypot(tmp[0], tmp[1], tmp[2]) + r);
    }
    const bound = reach + half * 0.25 * prefs.chromeGoo + 4;
    gl.uniform4fv(p.u.uBlob, blobUniform);
    gl.uniformMatrix3fv(p.u.uRingA, false, ringA);
    gl.uniformMatrix3fv(p.u.uRingB, false, ringB);
    gl.uniform4f(p.u.uRingR, half * 1.72, half * 2.06, Math.max(1, half * 0.016), prefs.chromeRings ? 1 : 0);
    {
      const a = progress * TAU;
      const dx = Math.sin(a);
      const dy = Math.cos(a);
      const R = bezelR(half, dx, dy);
      gl.uniform4f(p.u.uBead, dx * R, dy * R, tube * 0.55, tube * (1.3 + 0.35 * Math.min(1, audio.hitPulse[0])));
    }
    gl.uniform1f(p.u.uBound, bound);
    gl.uniform1f(p.u.uFloorY, floorWorld);
    gl.uniform1f(p.u.uFloorOn, prefs.chromeFloor ? 1 : 0);
    gl.uniform1f(p.u.uGrid, half * 0.55);
    gl.uniform1f(p.u.uGridGlow, Math.min(1.2, audio.ambientPulse * 0.4 * I + audio.hitPulse[0] * 0.8 * g.low));
    gl.uniform1f(p.u.uFlow, flow);
    gl.uniform1f(p.u.uFloorFx, prefs.chromeFloorFx ? 1 : 0);
    gl.uniform1fv(p.u.uFloorSpec, floorSpec);
    gl.uniform1f(p.u.uTrace, Math.min(0.75, 0.2 + 0.5 * envHigh));
    gl.uniform1f(p.u.uCaustic, 0.3 + 0.8 * envMid);
    gl.uniform1f(p.u.uShimmer, Math.min(1.5, 0.4 + envMid + 0.5 * envLow));
    waveUniform.fill(0);
    screenWaves.fill(0);
    const px2buf = W / Math.max(1, sw);
    for (let i = 0; i < waves.length; i++) {
      waveUniform[i * 4] = waves[i].r;
      waveUniform[i * 4 + 1] = waves[i].s;
      screenWaves[i * 4] = (waves[i].r - half * 0.9) * px2buf;
      screenWaves[i * 4 + 1] = waves[i].s * 0.7;
    }
    stats.waves = waves.length;
    gl.uniform4fv(p.u.uWaves, waveUniform);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, artTex);
    gl.uniform1i(p.u.uArt, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, prevTex);
    gl.uniform1i(p.u.uPrev, 1);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1f(p.u.uMix, clamp(artMix.x, 0, 1));
    gl.uniform1f(p.u.uHasArt, hasArt);
    gl.uniform1f(p.u.uHadArt, hadArt);
    gl.uniform1f(p.u.uArtLod, Math.max(0, Math.log2(512 / Math.max(1, half * 2 * px2buf))));
    gl.bindVertexArray(emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    stats.drawCalls++;

    // ----------------------------------------------------------- lyrics
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    if (lyricDraws && lyricRect) {
      p = progs.lyricChrome;
      gl.useProgram(p.p);
      setEnv(p);
      gl.bindTexture(gl.TEXTURE_2D, lyricTex);
      gl.uniform1i(p.u.uText, 0);
      gl.uniform1f(p.u.uIri, prefs.chromeIri * (0.5 + envHigh));
      const m = 80;
      plane(p, Z.lyrics, lyricRect.x - m, lyricRect.y - m, lyricRect.x + lyricRect.w + m, lyricRect.y + lyricRect.h + m);
    }

    // -------------------------------------------------------- particles
    const count = writeParticles();
    stats.sprites = count;
    if (count) {
      p = progs.particle;
      gl.useProgram(p.p);
      setEnv(p);
      gl.uniformMatrix4fv(p.u.uPV, false, PV);
      gl.bindBuffer(gl.ARRAY_BUFFER, partBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, partData, 0, count * PART_STRIDE);
      gl.bindVertexArray(partVao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
      stats.drawCalls++;
    }

    // -------------------------------------------------------- composite
    gl.disable(gl.BLEND);
    gl.bindTexture(gl.TEXTURE_2D, sceneTex);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, W, H);
    p = progs.comp;
    gl.useProgram(p.p);
    gl.uniform1i(p.u.uScene, 0);
    gl.uniform2f(p.u.uRes, W, H);
    const [cxn, cyn] = project(PV, C[0], C[1], C[2]);
    gl.uniform2f(p.u.uCenter, ((cxn + 1) / 2) * W, ((cyn + 1) / 2) * H);
    gl.uniform4fv(p.u.uWaves, prefs.chromeRipples ? screenWaves : waveUniform.fill(0));
    gl.uniform1f(p.u.uBloom, prefs.bloom ? 0.85 + 0.6 * audio.bigHit * I : 0);
    gl.uniform1f(p.u.uFlash, prefs.cameraPunch ? Math.min(1, audio.bigHit * I) : 0);
    gl.uniform1f(p.u.uAberr, prefs.aberration ? 0.004 + 0.02 * audio.bigHit * I + 0.006 * audio.hitPulse[0] * g.low : 0);
    gl.uniform1f(p.u.uStar, prefs.chromeStars ? 0.12 + 0.45 * envHigh + 0.5 * glint : 0);
    gl.uniform1f(p.u.uHolo, Math.min(1, prefs.chromeIri * (0.35 + 0.5 * envHigh)));
    gl.uniform1f(p.u.uLens, prefs.cameraPunch ? 0.07 * audio.bigHit * I : 0);
    gl.uniform1f(p.u.uTime, time);
    gl.bindVertexArray(emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    stats.drawCalls++;
    gl.bindVertexArray(null);

    const ms = performance.now() - t0;
    stats.frameMs += (ms - stats.frameMs) * 0.05;
    fpsAcc += dt;
    fpsFrames++;
    if (fpsAcc >= 0.5) {
      stats.fps = fpsFrames / fpsAcc;
      fpsAcc = 0;
      fpsFrames = 0;
      adaptive.update(stats.fps, performance.now());
    }
  }

  /** Line start time under a CSS-px point: picks through the camera onto the lyrics plane. */
  function lyricAt(x, y) {
    if (!invPV) return null;
    const nx = (x / camW) * 2 - 1;
    const ny = 1 - (y / camH) * 2;
    const a = project(invPV, nx, ny, -1);
    const b = project(invPV, nx, ny, 1);
    const t = (Z.lyrics - a[2]) / (b[2] - a[2]);
    if (!Number.isFinite(t)) return null;
    const k = (camD - Z.lyrics) / camD;
    const wx = a[0] + (b[0] - a[0]) * t;
    const wy = a[1] + (b[1] - a[1]) * t;
    return lyricLayer.hitTest(wx / k + camW / 2, camH / 2 - wy / k);
  }

  /** How far the camera has moved a rest-screen point at depth z, in CSS px. */
  function parallaxAt(x, y, z) {
    if (!PV) return [0, 0];
    const k = (camD - z) / camD;
    const [nx, ny] = project(PV, (x - camW / 2) * k, (camH / 2 - y) * k, z);
    return [((nx + 1) / 2) * camW - x, ((1 - ny) / 2) * camH - y];
  }

  return { stats, setArt, frame, lyricAt, parallaxAt };
}
