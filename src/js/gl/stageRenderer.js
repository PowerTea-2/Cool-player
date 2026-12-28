// WebGL2 stage shared by every theme: planes of lights at different depths,
// seen through a camera that swings hard with the pointer and answers the
// music (camera.js). What the lights are made of is the theme's look (looks.js):
// LEDs, lacquered keys or chrome beads. "Dots" below means any of them,
// and the prefs that switch layers (dot...) apply to all three.
//
//   far   field     (-900)  LOWS: a panel of LEDs, a ripple per kick, the
//                           bass mound, and the elapsed-time clock.
//         equalizer (-260)  MIDS: mirrored columns either side of the cover;
//                           mid hits pluck along them and roll the camera.
//   stage cover        (0)  halftone cover, the progress ring and the lows'
//                           ring, which stacks outward as the bass grows.
//         particles   (30)  bursts on big hits; finished lines shed dots.
//
// The field, equalizer, cover and rings are drawn one instanced quad per
// LED, and lit LEDs rise off their plane toward the camera (the Relief
// setting scales how far): a kick's ripple is a swell crossing the panel,
// lit columns stand forward, the cover is a relief of its own picture.
//         lyrics     (110)  the shared lyrics layer, in the look's lettering.
//   near  sparkle    (300)  HIGHS: out-of-focus dots that hats light up.
//
// What gives the planes body and air, each with its own switch:
//
//   echo      the far panel remembers: the last two seconds of the spectrum
//             roll outward across it from the cover.
//   columns   raised dots of the equalizer and the ring trail beads of
//             light back to their panel.
//   lace      two threads outside the ring, parted by the high bands.
//   afterglow bright dots fade over a few frames, drifting outward.
//   air       motes at every depth, light behind the cover and shafts
//             streaming from it, as bright as the music is loud.
//
// All of it moves with the measured spectrum, level and onsets; nothing is
// drawn from a figure that wasn't measured.
//
// Layout stays in CSS px: planes are placed in rest-screen coordinates
// (see stageShaders.js), so at rest the stage lines up with the DOM and the
// camera only adds motion. The camera orbits the cover, so the cover holds
// still while the far and near planes swing apart around it.

import * as S from "./stageShaders.js";
import { LYRIC_VS, LYRIC_FS } from "./lyricShaders.js";
import { createLyricsLayer } from "./lyrics.js";
import { createCompiler } from "./program.js";
import { createAdaptiveScale, targetFps } from "./adaptive.js";
import { spring } from "./spring.js";
import { createCamera, coverSize, sweepOn } from "./camera.js";
import { EDGE_POINTS, createEdgeTexture, createEdgeWave, layLights } from "./edges.js";
import { createHand } from "./hand.js";
import { MOTION } from "./motion.js";
import { CAMERA, EQ_TALL, LACE_R, LOWS_R, PROGRESS_R, RING_DOT, Z, eqSlot } from "./composition.js";
import { chainInto, invert, perspective, project, rotateX, rotateY, rotateZ, translate } from "./mat4.js";
import { cameraAt } from "./scenes/common.js";
import { audio } from "../audioState.js";
import { breakCount } from "../pace.js";
import { prefs } from "../prefs.js";
import { touch } from "../touch.js";
import { isPhone } from "../phone.js";

const MAX_PARTICLES = 700;
const PART_STRIDE = 6; // x y z radius brightness red
const MAX_WAVES = 6;
const MAX_PLUCKS = 4;
const TAU = Math.PI * 2;
const RING_DOTS = 360; // progress and the lows' ring; the lace follows them
const LACE_DOTS = 240;
const DUST = 260;
// Where along a raised dot's column its beads sit, from the dot down.
const COLUMN = [0.6, 0.3];
// Beyond this many canvas pixels per CSS one, dots this size don't sharpen.
// A phone's screen is held closer but is far denser.
const MAX_DPR = 2;
// Spectrum history: one row every 1/64 s, two seconds in all.
const HIST_ROWS = 128;
const HIST_STEP = 1 / 64;

const ease = (x, target, rate, dt) => x + (target - x) * (1 - Math.exp(-rate * dt));
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

/** @param look one of LOOKS, @param name its key there */
export function createStageVisualizer(canvas, look, name) {
  // Shares the canvas, and so the context, with the other themes.
  // The last pass covers the canvas whole, so the browser needs no blending
  // with the page, no depth and no antialiasing of its own.
  const gl = canvas.getContext("webgl2", { alpha: false, depth: false, antialias: false, powerPreference: "high-performance" });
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
    dots: 0,
    bars: 0,
    waves: 0,
    lyricQuads: 0,
    drawCalls: 0,
    contextLost: false,
    level: 0,
    maxDpr: MAX_DPR,
  };
  if (!gl) throw new Error("WebGL2 is unavailable");

  const dbg = gl.getExtension("WEBGL_debug_renderer_info");
  stats.gpu = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
  let halfFloat = Boolean(gl.getExtension("EXT_color_buffer_float"));

  // ---------------------------------------------------------------- GL setup
  const motion = MOTION[name];
  const edge = createEdgeWave(motion.edges);
  const edgeLine = createEdgeTexture(gl, edge);
  const hand = createHand((x, y, z) => pick(x, y, z));
  const compiler = createCompiler(gl);
  const program = (vs, fs) => compiler.program(S.dress(vs, look), S.dress(fs, look));
  const progs = {
    ...(look.scene
      ? { clock: program(S.CLOCK_VS, S.DOTS_FS) }
      : {
          field: program(S.FIELD_VS, S.DOTS_FS),
          eq: program(S.EQ_VS, S.DOTS_FS),
          coverBack: program(S.PLANE_VS, S.COVER_BACK_FS),
          cover: program(S.COVER_VS, S.DOTS_FS),
          rings: program(S.RINGS_VS, S.DOTS_FS),
          edge: program(S.EDGE_LIGHTS_VS, S.DOTS_FS),
          plate: program(S.EDGE_BAND_VS, S.EDGE_PLATE_FS),
        }),
    lyrics: program(S.PLANE_VS, S.LYRICS_FS),
    sparkle: program(S.PLANE_VS, S.SPARKLE_FS),
    particle: program(S.PARTICLE_VS, S.PARTICLE_FS),
    dust: program(S.DUST_VS, S.DOTS_FS),
    air: program(S.FULLSCREEN_VS, S.AIR_FS),
    comp: program(S.FULLSCREEN_VS, S.COMPOSITE_FS),
    lyric: compiler.program(LYRIC_VS, LYRIC_FS),
    backdrop: look.backdrop ? program(S.FULLSCREEN_VS, S.BACKDROP_FS) : null,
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
  gl.vertexAttribPointer(2, 2, gl.FLOAT, false, PART_STRIDE * 4, 16);
  gl.vertexAttribDivisor(2, 1);
  gl.bindVertexArray(null);

  function makeTex() {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([40, 40, 40, 255]));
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

  /** (Re)allocates a mipmapped render target; false if it can't be drawn to. */
  function allocTarget(tex, fbo, w, h, internal, type, format = gl.RGBA) {
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, type, null);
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

  // Scene: canvas resolution, adaptive. Lyrics: CSS resolution, then dotted.
  const sceneTex = gl.createTexture();
  const sceneFbo = gl.createFramebuffer();
  const lyricTex = gl.createTexture();
  const lyricFbo = gl.createFramebuffer();
  let W = 0;
  let H = 0;
  let LW = 0;
  let LH = 0;
  // Afterglow and air: half the scene's size, two that take turns.
  const airTex = [gl.createTexture(), gl.createTexture()];
  const airFbo = [gl.createFramebuffer(), gl.createFramebuffer()];
  let airNow = 0;
  let AW = 0;
  let AH = 0;
  const adaptive = createAdaptiveScale(name);
  /** Whether a costly layer is on: `rank` 1 is the first to go on a phone that can't keep up. */
  const affords = (rank) => adaptive.level < rank;

  // The spectrum's last two seconds, a ring of rows.
  const histTex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, histTex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 64, HIST_ROWS, 0, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array(64 * HIST_ROWS));
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
  const histRow = new Uint8Array(64);
  let histHead = 0;
  let histPart = 0;
  /** Adds a row for every step of time passed, so it runs alike at any frame rate. */
  function recordHistory(dt) {
    histPart += dt / HIST_STEP;
    let n = Math.min(HIST_ROWS, Math.floor(histPart));
    histPart -= Math.floor(histPart);
    if (!n) return;
    for (let i = 0; i < 64; i++) histRow[i] = clamp(audio.spectrum[i], 0, 1) * 255;
    gl.bindTexture(gl.TEXTURE_2D, histTex);
    while (n--) {
      histHead = (histHead + 1) % HIST_ROWS;
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, histHead, 64, 1, gl.RED, gl.UNSIGNED_BYTE, histRow);
    }
  }

  function resize() {
    const scale = adaptive.current();
    stats.scale = scale;
    stats.targetFps = targetFps();
    stats.level = adaptive.level;
    const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR) * scale;
    const w = Math.max(2, Math.round(canvas.clientWidth * dpr));
    const h = Math.max(2, Math.round(canvas.clientHeight * dpr));
    // Another theme's renderer may have sized the shared canvas.
    if (w === W && h === H && canvas.width === w && canvas.height === h) return;
    W = canvas.width = w;
    H = canvas.height = h;
    // The scene's own alpha is never read. Phones, short on memory
    // bandwidth, get the packed format without one, at half the size.
    const packed = halfFloat && isPhone;
    const ok = allocTarget(sceneTex, sceneFbo, w, h, packed ? gl.R11F_G11F_B10F : halfFloat ? gl.RGBA16F : gl.RGBA8, halfFloat ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE, packed ? gl.RGB : gl.RGBA);
    if (!ok && halfFloat) {
      halfFloat = false; // driver can't render to RGBA16F — retry with RGBA8
      W = H = 0;
      return resize();
    }
    AW = Math.max(1, w >> 1);
    AH = Math.max(1, h >> 1);
    for (let i = 0; i < 2; i++) {
      gl.bindTexture(gl.TEXTURE_2D, airTex[i]);
      gl.texImage2D(gl.TEXTURE_2D, 0, halfFloat ? gl.RGBA16F : gl.RGBA8, AW, AH, 0, gl.RGBA, halfFloat ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.bindFramebuffer(gl.FRAMEBUFFER, airFbo[i]);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, airTex[i], 0);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    stats.width = w;
    stats.height = h;
    stats.sceneFormat = `${packed ? "R11F_G11F_B10F" : halfFloat ? "RGBA16F" : "RGBA8"}, ${Math.floor(Math.log2(Math.max(w, h))) + 1} mip levels`;
  }

  function resizeLyrics(w, h) {
    if (w === LW && h === LH) return;
    LW = w;
    LH = h;
    allocTarget(lyricTex, lyricFbo, w, h, gl.RGBA8, gl.UNSIGNED_BYTE);
  }

  // ----------------------------------------------------------- simulation
  const parts = [];
  for (let i = 0; i < MAX_PARTICLES; i++) parts.push({ x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, life: 0, max: 1, radius: 0, bright: 0, red: 0 });
  let partCursor = 0;
  /** x, y: rest-screen px in the particles' plane; z: toward the camera from it. */
  function emit(x, y, z, vx, vy, vz, life, radius, bright, red) {
    const p = parts[partCursor];
    partCursor = (partCursor + 1) % MAX_PARTICLES;
    p.x = x;
    p.y = y;
    p.z = z;
    p.vx = vx;
    p.vy = vy;
    p.vz = vz;
    p.life = p.max = life;
    p.radius = radius;
    p.bright = bright;
    p.red = red;
  }
  // Lines that finish shed dots, a share of them red. They start in the
  // lyrics' plane, so the point is moved into the particles' terms, and
  // drift toward the camera.
  const lyricLayer = createLyricsLayer(gl, {
    prog: progs.lyric,
    vao: emptyVao,
    // In the raster's pixels; back to CSS ones first.
    emitSpark: (rx, ry, rvx, rvy, life, rsize) => {
      const x = rx / lyricScale;
      const y = ry / lyricScale;
      const vx = rvx / lyricScale;
      const vy = rvy / lyricScale;
      const size = rsize / lyricScale;
      const s = (camD - Z.lyrics) / (camD - Z.particles);
      const px = (x - camW / 2) * s + camW / 2;
      const py = (y - camH / 2) * s + camH / 2;
      const vz = (40 + Math.random() * 160) * prefs.dotRelief;
      emit(px, py, Z.lyrics - Z.particles, vx * 1.6, vy * 1.6, vz, life, size * 0.9, 1, Math.random() < 0.4 ? 1 : 0);
    },
  });

  const pointer = { x: 0, y: 0, at: -1e9 };
  // A finger turns the stage only from the stage itself, and lets go of it
  // when it lifts.
  const letGo = () => (pointer.at = -1e9);
  const listening = new AbortController();
  const { signal } = listening;
  if (isPhone) for (const e of ["pointerup", "pointercancel"]) window.addEventListener(e, letGo, { signal });
  window.addEventListener("pointermove", (e) => {
    if (isPhone && e.target !== canvas) return;
    if (touch.held) return; // the ring stays put under the hand that turns it
    pointer.x = (e.clientX / window.innerWidth) * 2 - 1;
    pointer.y = (e.clientY / window.innerHeight) * 2 - 1;
    pointer.at = performance.now();
  }, { signal, passive: true });
  document.documentElement.addEventListener("mouseleave", letGo, { signal });

  const cam = createCamera(motion);
  const lean = { g: null, punch: 1, pointer: { x: 0, y: 0, still: true }, depth: 0, reach: 1 }; // what it is told
  let grip = 0; // radians the ring has been turned by hand
  let wasHeld = false;

  const waves = []; // lows: one ripple per kick across the field
  const plucks = []; // mids: one sweep per mid hit along the equalizer
  const lowSpec = new Float32Array(16);
  const midSpec = new Float32Array(32);
  const highSpec = new Float32Array(20); // the top bands, about 2.2 kHz up
  let loud = 0; // eased level that the air follows
  const midPeak = new Float32Array(32);
  const peakHold = new Float32Array(32);
  const peakVel = new Float32Array(32);
  const artScale = { x: 1, v: 0 };
  const pump = { x: 0, v: 0 };
  const spin = { x: 0, v: 0 };
  // What a theme that refreshes its levels shows of them: taken at its own
  // rate and held between. The others read them as they are.
  const held = motion.refresh ? { low: new Float32Array(16), mid: new Float32Array(32), peak: new Float32Array(32), high: new Float32Array(20), glow: new Float32Array(32) } : null;
  let heldFor = 0;
  let refreshed = true; // this frame shows new levels
  let scan = 0; // where the refresh is on its way down, 0..1
  function refresh(dt) {
    scan = sweepOn(scan, dt, 0.62, audio);
    heldFor += dt * motion.refresh;
    refreshed = heldFor >= 1;
    if (!refreshed) return;
    const n = Math.floor(heldFor);
    heldFor -= n;
    held.low.set(lowSpec);
    held.mid.set(midSpec);
    held.peak.set(midPeak);
    held.high.set(highSpec);
    // Lights that have just gone out go on glowing, and die row by row.
    for (let i = 0; i < 32; i++) held.glow[i] = Math.max(midSpec[i], held.glow[i] - (0.62 / motion.refresh) * n);
  }
  let time = 0;
  let flow = 0;
  let glint = 0;
  let glintSeed = 0;
  // The frame rate's window: how long each frame since it opened took.
  const gaps = new Float32Array(180);
  let gapCount = 0;
  let gapSum = 0;
  let lastFrame = 0;
  let lastBreak = -1;
  const clock = { cell: null, next: null, alpha: 0 };
  let clockLook = 0;
  let clockFree = null;

  const waveUniform = new Float32Array(MAX_WAVES * 4);
  const pluckUniform = new Float32Array(MAX_PLUCKS * 4);

  function simulate(dt, st, g) {
    const kick = audio.hitEvents[0];
    const mid = audio.hitEvents[1];
    const hat = audio.hitEvents[2];
    // Gentler while the ring is held, or the beat would pull it from the hand.
    const punch = (prefs.cameraPunch ? 1 : 0.25) * (touch.held ? 0.2 : 1);

    lean.g = g;
    lean.punch = punch;
    lean.pointer.x = pointer.x;
    lean.pointer.y = pointer.y;
    lean.pointer.still = !touch.held && performance.now() - pointer.at > 3000;
    lean.depth = prefs.parallax ? prefs.parallaxDepth : 0;
    lean.reach = Math.min(1, st.w / 1000); // a narrow stage has less to spare
    cam.step(dt, audio, lean);

    // Cover bounce, ring pump and spin.
    spring(artScale, coverSize(audio, motion, g, punch), 300, 11, dt);
    if (kick > 0.05) {
      pump.v += kick * 2.2 * g.low;
      spin.v += kick * 0.9 * g.low * motion.spin * (prefs.dotRipples ? 1 : 0.3);
    }
    // Turned by hand the ring goes with it, and runs on a little when let go.
    spring(pump, touch.held ? 0.7 : touch.over ? 0.35 : 0, 200, touch.held || touch.over ? 18 : 10, dt);
    if (wasHeld && !touch.held) spin.v = clamp(touch.speed * TAU * 0.6, -9, 9);
    wasHeld = touch.held;
    spin.v *= Math.exp(-dt * (touch.held ? 30 : 1.6));
    const by = touch.held ? touch.turned : spin.v * dt;
    touch.turned = 0;
    grip += by;
    spin.x += by + (touch.held ? 0 : 0.12 * motion.spin * dt);

    hand.step(dt, st.half);
    if (hand.struck > 0.5 && motion.tapShock) {
      waves.push({ r: st.half * LOWS_R, s: 0.9 });
      if (waves.length > MAX_WAVES) waves.shift();
    }

    if (kick > 0.05 && prefs.dotRipples) {
      waves.push({ r: st.half * LOWS_R, s: Math.min(1.4, kick * 0.9 + audio.bigHitEvent * 0.8) * g.low });
      if (waves.length > MAX_WAVES) waves.shift();
    }
    for (const w of waves) {
      w.r += (420 + w.r * 1.2) * dt * motion.waves;
      w.s *= Math.exp(-dt * 1.8 * motion.waves);
    }
    while (waves.length && waves[0].s < 0.01) waves.shift();

    if (mid > 0.05) {
      plucks.push({ r: 0, s: Math.min(1.2, mid * 1.4) * g.mid });
      if (plucks.length > MAX_PLUCKS) plucks.shift();
    }
    for (const p of plucks) {
      p.r += (520 + p.r * 0.8) * dt;
      p.s *= Math.exp(-dt * 1.5);
    }
    while (plucks.length && plucks[0].s < 0.01) plucks.shift();

    if (hat > 0.04) {
      glintSeed = (glintSeed + 1) % 4093;
      glint = Math.min(1, hat * 1.8) * g.high;
    }
    glint *= Math.exp(-dt * 5);
    flow += dt * (0.2 + 1.6 * audio.bands[2] * g.high);

    // Band slices of the spectrum: fast attack, slower release; the
    // equalizer's peaks hold, then fall.
    for (let i = 0; i < 16; i++) {
      const v = audio.spectrum[i] * Math.min(1.5, g.low);
      lowSpec[i] += (v - lowSpec[i]) * (1 - Math.exp(-(v > lowSpec[i] ? 30 : 6 * motion.fall) * dt));
    }
    for (let i = 0; i < 20; i++) {
      const v = audio.spectrum[44 + i] * Math.min(1.5, g.high);
      highSpec[i] += (v - highSpec[i]) * (1 - Math.exp(-(v > highSpec[i] ? 34 : 9 * motion.fall) * dt));
    }
    loud = ease(loud, Math.min(1.2, audio.energy * 1.3 + audio.bigHit * 0.4) * g.I, 6, dt);
    for (let i = 0; i < 32; i++) {
      const v = Math.min(1, Math.pow(audio.spectrum[16 + i], 1.2) * (0.9 + 0.35 * (i / 31)) * Math.min(1.5, g.mid));
      midSpec[i] += (v - midSpec[i]) * (1 - Math.exp(-(v > midSpec[i] ? 26 : 7 * motion.fall) * dt));
      if (midSpec[i] >= midPeak[i]) {
        midPeak[i] = midSpec[i];
        peakHold[i] = 0.35;
        peakVel[i] = 0;
      } else if ((peakHold[i] -= dt) < 0) {
        peakVel[i] += 2.4 * dt;
        midPeak[i] = Math.max(midSpec[i], midPeak[i] - peakVel[i] * dt);
      }
    }

    if (held) refresh(dt);

    // Particles: big hits burst off the lows' ring; kicks flick a few.
    if (prefs.sparks) {
      const R = st.half * artScale.x * LOWS_R;
      const burst = (count, speed, redShare) => {
        for (let k = 0; k < count; k++) {
          const a = Math.random() * TAU;
          const dx = Math.sin(a);
          const dy = -Math.cos(a);
          const sp = speed * (0.35 + Math.random() * 0.65);
          const vz = speed * (Math.random() * 0.75 - 0.1) * prefs.dotRelief;
          emit(st.cx + dx * R, st.cy + dy * R, 0, dx * sp, dy * sp, vz, 0.6 + Math.random() * 0.9, 1.3 + Math.random() * 2, 1.3, Math.random() < redShare ? 1 : 0);
        }
      };
      if (audio.bigHitEvent > 0) burst(Math.round(80 * motion.burst * Math.min(1.5, g.I) * audio.bigHitEvent), 900, 0.25);
      if (kick > 0.05 && prefs.dotRipples) burst(Math.round(12 * motion.burst * kick * Math.min(1.5, g.low)), 420, 0.1);
    }
    for (const p of parts) {
      if (p.life <= 0) continue;
      p.life -= dt;
      const drag = Math.exp(-dt * 2.2);
      p.vx *= drag;
      p.vy = p.vy * drag + 36 * dt;
      p.vz *= drag;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
    }
  }

  function writeParticles() {
    let k = 0;
    for (const p of parts) {
      if (p.life <= 0) continue;
      const o = k * PART_STRIDE;
      partData[o] = p.x;
      partData[o + 1] = p.y;
      partData[o + 2] = p.z;
      partData[o + 3] = p.radius;
      partData[o + 4] = Math.pow(p.life / p.max, 1.3) * p.bright;
      partData[o + 5] = p.red;
      k++;
    }
    return k;
  }

  /**
   * Top-left cell of a corner where the clock is clear of the rings, the
   * equalizer, the title and the lyrics; null when no corner is. It goes by
   * the layout alone: the cover's size as it pulses would have the clock come
   * and go with the music where there is only just room.
   */
  function clockSpot(pitch, st) {
    const cw = 25 * pitch;
    const ch = 7 * pitch;
    const blocked = [];
    if (prefs.dotEq) {
      const y = st.eqY ?? st.cy;
      blocked.push([0, y - st.half * 1.05, st.w, y + st.half * 1.05]);
    }
    if (st.titleAlpha > 0.5) blocked.push([st.titleCx - st.titleW / 2, st.titleTop, st.titleCx + st.titleW / 2, st.titleTop + 90]);
    const L = st.lyrics && st.mix > 0.5 ? st.lyrics : null;
    if (L) blocked.push([L.x, L.y, L.x + L.w, L.y + L.h]);
    const clear = (x, y, r) => x + cw <= r[0] || x >= r[2] || y + ch <= r[1] || y >= r[3];
    const square = st.half * 2.05;
    const rings = [st.cx - square, st.cy - square, st.cx + square, st.cy + square];
    const round = st.half * (look.rings ?? 2.2);
    for (const y of [st.top + pitch * 1.5, st.h - st.dockClear - ch - pitch]) {
      for (const onRight of [true, false]) {
        const inFrom = (cells) => (onRight ? st.w - cells * pitch - cw : cells * pitch);
        let x = inFrom(2);
        if (!clear(x, y, rings) || !blocked.every((r) => clear(x, y, r))) continue;
        // Off the wave along the window's side, as far as there's room for.
        for (const cells of edge.level ? [7, 5.5, 4] : []) {
          const to = inFrom(cells);
          const off = Math.hypot(clamp(st.cx, to, to + cw) - st.cx, clamp(st.cy, y, y + ch) - st.cy);
          if (off < round || !blocked.every((r) => clear(to, y, r))) continue;
          x = to;
          break;
        }
        return [Math.round(x / pitch), Math.round(y / pitch)];
      }
    }
    return null;
  }

  // ---------------------------------------------------------------- art
  let art = null;
  /** @param square the cover as a square canvas, or null; `atOnce` skips the change-over */
  function setArt(square, atOnce = false) {
    art = square;
    [prevTex, artTex] = [artTex, prevTex];
    hadArt = hasArt;
    if (square) {
      gl.bindTexture(gl.TEXTURE_2D, artTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, square);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      hasArt = 1;
    } else {
      hasArt = 0;
    }
    artMix.x = atOnce ? 1 : 0;
    artMix.v = 0;
  }

  // --------------------------------------------------------------- render
  // Camera, in CSS px, kept for picking and the DOM's parallax.
  let PV = null;
  let invPV = null;
  // Scratch for the camera, reused every frame.
  const camParts = Array.from({ length: 7 }, () => new Float32Array(16));
  const pvMatrix = new Float32Array(16);
  const invMatrix = new Float32Array(16);
  const avoid = new Float32Array(4);
  const seen = new Float32Array(4);
  const rayA = new Float32Array(3);
  const rayB = new Float32Array(3);
  let camW = 1;
  let camH = 1;
  let camD = 1;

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

  let colors = look.colors();
  /** Selects a program and gives it the look's light. */
  function use(prog) {
    gl.useProgram(prog.p);
    gl.uniform3fv(prog.u.uTone, colors.tones);
    gl.uniform3fv(prog.u.uAccent, colors.accent);
    hand.set(gl, prog);
    look.uniforms?.(gl, prog);
    return prog;
  }

  /** One instanced quad per dot, in the plane at depth z. */
  function dots(prog, z, count, echo = 0) {
    gl.uniform1f(prog.u.uEcho, echo);
    gl.uniform1f(prog.u.uScan, scan);
    gl.uniformMatrix4fv(prog.u.uPV, false, PV);
    gl.uniform2f(prog.u.uStage, camW, camH);
    gl.uniform1f(prog.u.uZ, z);
    gl.uniform1f(prog.u.uD, camD);
    gl.bindVertexArray(emptyVao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    stats.drawCalls++;
    stats.dots += count;
  }

  /** Dots with the beads under the raised ones. */
  function raised(prog, z, count) {
    if (prefs.dotColumns && affords(3) && prefs.dotRelief > 0.05) for (const e of COLUMN) dots(prog, z, count, e);
    dots(prog, z, count);
  }

  function unproject(m, x, y, z, out) {
    const w = m[3] * x + m[7] * y + m[11] * z + m[15];
    out[0] = (m[0] * x + m[4] * y + m[8] * z + m[12]) / w;
    out[1] = (m[1] * x + m[5] * y + m[9] * z + m[13]) / w;
    out[2] = (m[2] * x + m[6] * y + m[10] * z + m[14]) / w;
  }

  /**
   * The rest-screen rectangle of the plane at depth z that the camera sees,
   * into seen; within the limit rectangle, which it falls back to when a
   * corner's ray misses the plane.
   */
  function visibleRect(z, x0, y0, x1, y1) {
    invPV ??= invert(PV, invMatrix);
    if (!invPV) {
      seen[0] = x0;
      seen[1] = y0;
      seen[2] = x1;
      seen[3] = y1;
      return seen;
    }
    const k = (camD - z) / camD;
    let ax = Infinity;
    let ay = Infinity;
    let bx = -Infinity;
    let by = -Infinity;
    for (let i = 0; i < 4; i++) {
      const nx = i & 1 ? 1 : -1;
      const ny = i & 2 ? 1 : -1;
      unproject(invPV, nx, ny, -1, rayA);
      unproject(invPV, nx, ny, 1, rayB);
      const t = (z - rayA[2]) / (rayB[2] - rayA[2]);
      if (!(t >= 0) || !Number.isFinite(t)) {
        ax = x0;
        ay = y0;
        bx = x1;
        by = y1;
        break;
      }
      const x = (rayA[0] + (rayB[0] - rayA[0]) * t) / k + camW / 2;
      const y = camH / 2 - (rayA[1] + (rayB[1] - rayA[1]) * t) / k;
      ax = Math.min(ax, x);
      ay = Math.min(ay, y);
      bx = Math.max(bx, x);
      by = Math.max(by, y);
    }
    seen[0] = Math.max(x0, ax);
    seen[1] = Math.max(y0, ay);
    seen[2] = Math.min(x1, bx);
    seen[3] = Math.min(y1, by);
    return seen;
  }

  /**
   * The clock fades out, moves to a clear corner, and fades back in. Where it
   * can go changes slowly; looking ten times a second is plenty.
   */
  function moveClock(dt, pitch, st) {
    if ((clockLook -= dt) <= 0) {
      clockLook = 0.1;
      clockFree = prefs.dotClock ? clockSpot(pitch, st) : null;
    }
    const spot = clockFree;
    if (spot && !clock.cell) clock.cell = spot;
    clock.next = spot && (spot[0] !== clock.cell[0] || spot[1] !== clock.cell[1]) ? spot : null;
    clock.alpha = ease(clock.alpha, spot && !clock.next ? 1 : 0, 6, dt);
    if (clock.next && clock.alpha < 0.03) clock.cell = clock.next;
  }
  function setClock(p) {
    const pos = Math.max(0, audio.position);
    const mins = Math.min(99, Math.floor(pos / 60));
    const secs = Math.floor(pos % 60);
    gl.uniform4i(p.u.uDigits, Math.floor(mins / 10), mins % 10, Math.floor(secs / 10), secs % 10);
    gl.uniform2f(p.u.uClockAt, clock.cell?.[0] ?? -99, clock.cell?.[1] ?? -99);
    gl.uniform1f(p.u.uClock, 0.6 * clock.alpha);
    gl.uniform1f(p.u.uColon, clock.alpha * (audio.playing ? 0.35 + 0.65 * Math.max(audio.hitPulse[0], audio.beatPulse) : 0.25));
  }
  /** The clock on its own, for scenes whose far panel isn't made of lights. */
  function drawClock(relief) {
    if (!clock.cell || clock.alpha < 0.01) return;
    const p = use(progs.clock);
    gl.uniform1f(p.u.uPitch, clamp(Math.min(camW, camH) / 64, 9, 16));
    gl.uniform1f(p.u.uLift, camD * 0.12 * relief);
    setClock(p);
    dots(p, Z.field, 25 * 7);
  }

  /** Air: motes from far behind the panel to just behind the cover. */
  function motes({ w: sw, h: sh }, relief) {
    if (!prefs.dotAir) {
      stats.motes = 0;
      return;
    }
    const d = use(progs.dust);
    gl.uniform4f(d.u.uRect, -sw * 0.25, -sh * 0.25, sw * 1.25, sh * 1.25);
    gl.uniform1f(d.u.uFlow, flow);
    gl.uniform1f(d.u.uDepth, 1500 * Math.max(0.2, relief));
    gl.uniform1f(d.u.uDot, clamp(Math.min(sw, sh) / 520, 1, 2.4));
    gl.uniform1fv(d.u.uHighs, highSpec);
    stats.motes = DUST;
    dots(d, -1000, DUST);
  }

  // What a scene draws with, and what it is told about each frame.
  const kit = {
    gl, stats, prefs, audio, adaptive, affords, halfFloat: () => halfFloat, vao: emptyVao,
    program, use, plane, dots, drawClock, edge, hand, motion,
    motes: (v) => motes(v.st, v.relief),
    eye: (v) => cameraAt(v.inverse()),
    /** One triangle over the whole target. */
    full() {
      gl.bindVertexArray(emptyVao);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      stats.drawCalls++;
    },
    /** Gives a program the line round the window's edge. */
    setEdge: (p) => edgeLine.set(p),
    /** The band along it, for a program made with EDGE_BAND_VS: how far out from the line and in, px. */
    edgeBand(p, out, into) {
      edgeLine.set(p);
      gl.uniform2f(p.u.uStage, camW, camH);
      gl.uniform2f(p.u.uBand, out, into);
      gl.bindVertexArray(emptyVao);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 2 * (EDGE_POINTS + 1));
      stats.drawCalls++;
    },
    /** Binds the scene's own target again, after a pass that went elsewhere. */
    toScene() {
      gl.bindFramebuffer(gl.FRAMEBUFFER, sceneFbo);
      gl.viewport(0, 0, W, H);
    },
    size: () => [W, H],
  };
  const view = {
    PV: pvMatrix, inverse: () => (invPV ??= invert(PV, invMatrix)),
    waves: waveUniform, plucks: pluckUniform, avoid, histTex,
    lowSpec, midSpec, midPeak, highSpec,
  };
  const scene = look.scene ? look.scene(kit) : null;

  /** Dot's planes of lights: the far panel, the equalizer, the cover and its rings. */
  function dotStage(st, g, half, flash, relief, over, fieldPitch) {
    const { w: sw, h: sh } = st;
    const I = g.I;
    // LOWS: the far field.
    let p = use(progs.field);
    gl.uniform2f(p.u.uCenter, st.cx, st.cy);
    gl.uniform1f(p.u.uPitch, fieldPitch);
    gl.uniform1f(p.u.uHalf, half);
    gl.uniform1f(p.u.uTime, time);
    gl.uniform1f(p.u.uBass, Math.min(1.4, audio.bands[0] * g.low));
    gl.uniform4fv(p.u.uWaves, waveUniform);
    gl.uniform1f(p.u.uWaveCount, waves.length);
    setClock(p);
    gl.uniform4f(p.u.uAvoid, avoid[0], avoid[1], avoid[2], avoid[3]);
    gl.uniform1f(p.u.uLift, camD * 0.26 * relief);
    gl.bindTexture(gl.TEXTURE_2D, histTex);
    gl.uniform1i(p.u.uHistory, 0);
    // Rows are written whole; the part-step keeps the roll smooth between.
    gl.uniform1f(p.u.uHead, (histHead + 0.5 + histPart) / HIST_ROWS);
    gl.uniform1f(p.u.uEchoGain, prefs.dotEcho ? I : 0);
    gl.uniform1f(p.u.uEchoFrom, half * 1.5);
    gl.uniform1f(p.u.uEchoReach, over * 0.72);
    // Only the cells the camera can see, plus a margin for raised dots,
    // which drift outward.
    const vis = visibleRect(Z.field, -over * 0.8, -over * 0.8, sw + over * 0.8, sh + over * 0.8);
    const c0 = Math.floor(vis[0] / fieldPitch) - 4;
    const r0 = Math.floor(vis[1] / fieldPitch) - 4;
    const cols = Math.max(0, Math.ceil(vis[2] / fieldPitch) + 4 - c0);
    const rows = Math.max(0, Math.ceil(vis[3] / fieldPitch) + 4 - r0);
    gl.uniform2i(p.u.uCell0, c0, r0);
    gl.uniform1i(p.u.uCols, cols);
    dots(p, Z.field, cols * rows);

    // MIDS: the equalizer, either side of the cover.
    stats.bars = 0;
    if (prefs.dotEq) {
      const pitch = clamp(Math.min(sw, sh) / 62, 8, 15);
      const rows = Math.round(clamp((st.half * EQ_TALL) / pitch, 6, 16));
      const { y, inner, span } = eqSlot(st);
      p = use(progs.eq);
      hand.set(gl, p, "eq");
      gl.uniform2f(p.u.uCenter, st.cx, y);
      gl.uniform1f(p.u.uPitch, pitch);
      gl.uniform1f(p.u.uRows, rows);
      gl.uniform1f(p.u.uSpan, span);
      gl.uniform1f(p.u.uInner, inner);
      gl.uniform1fv(p.u.uMids, held.mid);
      gl.uniform1fv(p.u.uPeaks, held.peak);
      gl.uniform1fv(p.u.uGlow, held.glow);
      gl.uniform4fv(p.u.uPlucks, pluckUniform);
      gl.uniform4f(p.u.uAvoid, avoid[0], avoid[1], avoid[2], avoid[3]);
      gl.uniform1f(p.u.uLift, camD * 0.13 * relief);
      const start = Math.ceil(inner / pitch - 0.5);
      const cols = Math.ceil((inner + span * 1.35) / pitch - 0.5) - start;
      gl.uniform1i(p.u.uCols, cols);
      gl.uniform1i(p.u.uStart, start);
      raised(p, Z.eq, 2 * cols * rows * 2);
      stats.bars = 2 * Math.ceil((span * 1.3) / pitch);
    }

    // The stage: an opaque backing, the cover's relief, the rings.
    p = use(progs.coverBack);
    gl.uniform2f(p.u.uCenter, st.cx, st.cy);
    gl.uniform1f(p.u.uHalf, half);
    gl.uniform1f(p.u.uHalo, prefs.dotAir ? 0.025 + 0.08 * loud + 0.05 * flash : 0);
    const back = half * (prefs.dotAir ? 1.95 : 1.1);
    plane(p, Z.cover, st.cx - back, st.cy - back, st.cx + back, st.cy + back);

    const coverPitch = Math.max(4, half / look.cells);
    const n = Math.ceil(half / coverPitch) + 1;
    p = use(progs.cover);
    hand.set(gl, p, "cover");
    gl.uniform2f(p.u.uCenter, st.cx, st.cy);
    gl.uniform1f(p.u.uHalf, half);
    gl.uniform1f(p.u.uPitch, coverPitch);
    gl.uniform1i(p.u.uN, n);
    gl.uniform1f(p.u.uLift, half * 0.42 * relief);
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
    gl.uniform1f(p.u.uFlash, flash);
    gl.uniform1f(p.u.uSheen, clamp(cam.yaw.x * 4 - cam.pitch.x * 2, -1.8, 1.8));
    dots(p, Z.cover, 4 * n * n);

    p = use(progs.rings);
    gl.uniform2f(p.u.uCenter, st.cx, st.cy);
    gl.uniform1f(p.u.uLift, half * 0.6 * relief);
    gl.uniform1fv(p.u.uLows, held.low);
    gl.uniform1f(p.u.uRingR, half * (LOWS_R + pump.x * 0.05));
    gl.uniform1f(p.u.uRingDot, half * RING_DOT);
    // The ring turns by whole lights.
    gl.uniform1f(p.u.uSpin, (Math.floor((spin.x / TAU) * 96) / 96) * TAU);
    gl.uniform1f(p.u.uGrip, grip);
    gl.uniform1f(p.u.uRingOn, prefs.dotRing ? 1 : 0);
    gl.uniform1f(p.u.uProgress, audio.duration > 0 ? clamp(audio.position / audio.duration, 0, 1) : 0);
    gl.uniform1f(p.u.uProgR, half * PROGRESS_R);
    gl.uniform1f(p.u.uFlash, flash);
    gl.uniform1fv(p.u.uHighs, held.high);
    gl.uniform1f(p.u.uLaceR, prefs.dotLace ? half * (LACE_R + pump.x * 0.03) : 0);
    const ringDots = RING_DOTS + (prefs.dotLace ? LACE_DOTS : 0);
    raised(p, Z.cover, ringDots);
  }

  // The matrix along the window's edge. It is laid out once for a window's
  // size, and lies flat on the glass whatever the camera does.
  const lights = { vao: null, buf: null, count: 0, version: -1, pitch: 0, flat: new Float32Array(16) };
  function dotEdge() {
    if (!lights.vao) {
      lights.vao = gl.createVertexArray();
      lights.buf = gl.createBuffer();
      gl.bindVertexArray(lights.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, lights.buf);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);
      gl.vertexAttribDivisor(0, 1);
    }
    if (lights.version !== edge.version) {
      lights.version = edge.version;
      lights.pitch = edge.inset / 1.5; // the line at rest runs through the second row
      const at = layLights(camW, camH, lights.pitch, 5, edge.path);
      lights.count = at.length / 4;
      gl.bindBuffer(gl.ARRAY_BUFFER, lights.buf);
      gl.bufferData(gl.ARRAY_BUFFER, at, gl.STATIC_DRAW);
      lights.flat.set([2 / camW, 0, 0, 0, 0, 2 / camH, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
    }
    kit.edgeBand(use(progs.plate), 2 * edge.inset, 4.5 * lights.pitch);
    const p = use(progs.edge);
    edgeLine.set(p);
    gl.uniformMatrix4fv(p.u.uPV, false, lights.flat);
    gl.uniform2f(p.u.uStage, camW, camH);
    gl.uniform1f(p.u.uZ, 0);
    gl.uniform1f(p.u.uD, camD);
    gl.uniform1f(p.u.uEcho, 0);
    gl.uniform1f(p.u.uScan, scan);
    gl.uniform1f(p.u.uPitch, lights.pitch);
    gl.uniform1f(p.u.uTime, time);
    gl.bindVertexArray(lights.vao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, lights.count);
    stats.drawCalls++;
    stats.dots += lights.count;
  }

  let lost = false;

  /** The frame rate over about half a second, and what it says to `adaptive`. */
  function measure(now) {
    if (breakCount() !== lastBreak) {
      lastBreak = breakCount();
      gapCount = gapSum = 0;
    } else {
      gaps[gapCount++] = now - lastFrame;
      gapSum += now - lastFrame;
    }
    lastFrame = now;
    if ((gapSum < 500 || gapCount < 4) && gapCount < gaps.length) return;
    stats.fps = (gapCount * 1000) / gapSum;
    adaptive.update(stats.fps, 1000 / gaps.subarray(0, gapCount).sort()[gapCount >> 1], now);
    gapCount = gapSum = 0;
  }

  let lyricDraws = 0;
  let lyricScale = 1; // the lyrics' raster pixels per CSS pixel

  /** @param st layout from layout.js, in CSS px */
  function frame(dt, st) {
    if (lost) return;
    const t0 = performance.now();
    resize();
    time += dt;
    stats.drawCalls = 0;
    stats.dots = 0;
    colors = look.colors();

    const I = prefs.intensity;
    const g = { I, low: I * prefs.lowGain * motion.bands[0], mid: I * prefs.midGain * motion.bands[1], high: I * prefs.highGain * motion.bands[2] };
    simulate(dt, st, g);
    edge.step(dt, audio, g, st.w, st.h, prefs.edgeWaves ? prefs.edgeStrength : 0);
    // Where levels are refreshed at a rate of their own, so is this.
    if (edge.level && (!held || refreshed)) edgeLine.update();
    spring(artMix, 1, 30, 11, dt);
    if (artMix.x > 1) artMix.x = 1;

    const sw = st.w;
    const sh = st.h;
    const half = st.half * artScale.x;
    const flash = Math.min(1.2, audio.hitPulse[0] * g.low + audio.bigHit * 0.6 * I);
    const relief = prefs.dotRelief;

    // Camera: orbit around the cover, dolly toward it.
    camW = sw;
    camH = sh;
    camD = sh * CAMERA;
    const pvx = st.cx - sw / 2;
    const pvy = sh / 2 - st.cy;
    const bank = clamp(cam.yaw.v * 0.035, -0.1, 0.1);
    perspective(2 * Math.atan(sh / 2 / camD), sw / sh, 10, camD + 4000, camParts[0]);
    translate(cam.shakeX.x, cam.shakeY.x, -camD * (1 - cam.dolly.x), camParts[1]);
    translate(pvx, pvy, 0, camParts[2]);
    rotateZ(cam.roll.x + bank, camParts[3]);
    rotateX(cam.pitch.x, camParts[4]);
    rotateY(cam.yaw.x, camParts[5]);
    translate(-pvx + cam.panX.x, -pvy + cam.panY.x, 0, camParts[6]);
    PV = chainInto(pvMatrix, camParts);
    invPV = null;

    const lyricRect = st.lyrics && st.mix > 0.01 ? st.lyrics : null;
    if (lyricRect) {
      avoid[0] = lyricRect.x;
      avoid[1] = lyricRect.y;
      avoid[2] = lyricRect.x + lyricRect.w * st.mix;
      avoid[3] = lyricRect.y + lyricRect.h;
    } else {
      avoid.fill(-1e5);
    }
    const over = Math.max(sw, sh);

    // Lyrics first, offscreen at CSS resolution; the dot pass samples them.
    if (prefs.lyrics || lyricDraws > 0) {
      lyricScale = look.crispLyrics ? Math.min(isPhone ? 1.5 : 2, window.devicePixelRatio || 1) : 1;
      resizeLyrics(Math.max(2, Math.round(sw * lyricScale)), Math.max(2, Math.round(sh * lyricScale)));
      gl.bindFramebuffer(gl.FRAMEBUFFER, lyricFbo);
      gl.viewport(0, 0, LW, LH);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      lyricDraws = lyricLayer.frame(dt, performance.now() / 1000, st.lyrics, st.mix, LW, LH, lyricScale, colors.lyrics, g);
      if (lyricDraws) {
        gl.bindTexture(gl.TEXTURE_2D, lyricTex);
        gl.generateMipmap(gl.TEXTURE_2D);
      }
      stats.lyricQuads = lyricDraws;
      stats.drawCalls += lyricDraws;
    } else {
      stats.lyricQuads = 0;
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, sceneFbo);
    gl.viewport(0, 0, W, H);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (progs.backdrop) {
      const b = use(progs.backdrop);
      gl.disable(gl.BLEND);
      gl.uniform2f(b.u.uRes, sw, sh);
      gl.uniform2f(b.u.uCenter, st.cx, st.cy);
      gl.uniform1f(b.u.uHalf, half);
      gl.uniform1f(b.u.uTime, time);
      gl.uniform1f(b.u.uBass, Math.min(1.4, audio.bands[0] * g.low));
      gl.uniform1f(b.u.uLoud, loud);
      gl.uniform1f(b.u.uFlash, flash);
      gl.uniform1f(b.u.uCover, prefs.backdrop ? clamp(artMix.x, 0, 1) : 0);
      gl.uniform2f(b.u.uTurn, cam.yaw.x, cam.pitch.x);
      gl.bindTexture(gl.TEXTURE_2D, artTex);
      gl.uniform1i(b.u.uArt, 0);
      gl.uniform1f(b.u.uHasArt, hasArt);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, histTex);
      gl.activeTexture(gl.TEXTURE0);
      gl.uniform1i(b.u.uHistory, 1);
      gl.uniform1f(b.u.uHead, (histHead + 0.5 + histPart) / HIST_ROWS);
      gl.uniform1f(b.u.uEchoGain, prefs.dotEcho ? I : 0);
      gl.uniform1fv(b.u.uHighs, highSpec);
      gl.uniform4fv(b.u.uWaves, waveUniform);
      gl.uniform1f(b.u.uWaveCount, waves.length);
      gl.uniform4f(b.u.uAvoid, avoid[0], avoid[1], avoid[2], avoid[3]);
      gl.bindVertexArray(emptyVao);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      stats.drawCalls++;
    }
    // Premultiplied: a dot with alpha 0 only adds light, one with alpha 1
    // covers what's behind it. The look's material says which.
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    if (!scene) motes(st, relief);

    waveUniform.fill(0);
    for (let i = 0; i < waves.length; i++) {
      waveUniform[i * 4] = waves[i].r;
      waveUniform[i * 4 + 1] = waves[i].s * 0.8;
    }
    stats.waves = waves.length;
    pluckUniform.fill(0);
    for (let i = 0; i < plucks.length; i++) {
      pluckUniform[i * 4] = plucks[i].r;
      pluckUniform[i * 4 + 1] = plucks[i].s;
    }
    recordHistory(dt);
    const fieldPitch = clamp(Math.min(sw, sh) / 64, 9, 16);
    let p;
    moveClock(dt, fieldPitch, st);
    if (scene) {
      Object.assign(view, { dt, time, st, half, g, flash, relief, over, loud, flow, glint, cam, camD, camW, camH });
      view.spin = spin.x;
      view.grip = grip;
      view.pump = pump.x;
      view.artTex = artTex;
      view.prevTex = prevTex;
      view.hasArt = hasArt;
      view.hadArt = hadArt;
      view.artMix = clamp(artMix.x, 0, 1);
      view.progress = audio.duration > 0 ? clamp(audio.position / audio.duration, 0, 1) : 0;
      view.waveCount = waves.length;
      view.histHead = (histHead + 0.5 + histPart) / HIST_ROWS;
      scene.draw(view);
    } else dotStage(st, g, half, flash, relief, over, fieldPitch);

    // Lyrics as dots; the plate darkens what's behind them.
    if (lyricDraws && lyricRect) {
      p = use(progs.lyrics);
      gl.uniform1f(p.u.uLod, Math.log2(lyricScale));
      gl.bindTexture(gl.TEXTURE_2D, lyricTex);
      gl.uniform1i(p.u.uText, 0);
      gl.uniform1f(p.u.uPitch, isPhone ? clamp(lyricLayer.fontSize / 12, 2, 4) : clamp(lyricLayer.fontSize / 8.5, 2.5, 5.5));
      const m = 80;
      plane(p, Z.lyrics, lyricRect.x - m, lyricRect.y - m, lyricRect.x + lyricRect.w + m, lyricRect.y + lyricRect.h + m);
    }

    // Particles, in front of the lyrics' plate: most fly toward the camera.
    const count = writeParticles();
    stats.sprites = count;
    if (count) {
      p = use(progs.particle);
      gl.uniformMatrix4fv(p.u.uPV, false, PV);
      gl.uniform2f(p.u.uStage, camW, camH);
      gl.uniform1f(p.u.uZ, Z.particles);
      gl.uniform1f(p.u.uD, camD);
      gl.bindBuffer(gl.ARRAY_BUFFER, partBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, partData, 0, count * PART_STRIDE);
      gl.bindVertexArray(partVao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
      stats.drawCalls++;
    }

    // HIGHS: near sparkle.
    if (prefs.dotSparkle) {
      p = use(progs.sparkle);
      gl.uniform1f(p.u.uPitch, clamp(Math.max(sw, sh) / 16, 60, 130));
      gl.uniform1f(p.u.uFlow, flow);
      gl.uniform1f(p.u.uGlint, glint);
      gl.uniform1f(p.u.uSeed, glintSeed);
      gl.uniform1f(p.u.uHigh, Math.min(1.3, (audio.bands[2] * 0.8 + audio.hitPulse[2] * 0.5) * g.high));
      plane(p, Z.sparkle, -over * 0.6, -over * 0.6, sw + over * 0.6, sh + over * 0.6);
    }

    // The window's edge, over all of it: it lies on the glass, not in the room.
    if (edge.level) (scene ? scene.edge : dotEdge)(view);

    // Composite to screen.
    gl.disable(gl.BLEND);
    gl.bindTexture(gl.TEXTURE_2D, sceneTex);
    gl.generateMipmap(gl.TEXTURE_2D);
    const midX = st.cx / sw;
    const midY = 1 - st.cy / sh;
    // Held back beside the lyrics, whose bright lines would smear.
    const quiet = 1 - 0.75 * (lyricRect ? st.mix : 0);
    const shafts = prefs.dotAir && affords(1);
    const airy = (prefs.dotTrails && affords(2)) || shafts;
    gl.bindVertexArray(emptyVao);
    if (airy) {
      const from = airNow;
      airNow = 1 - airNow;
      gl.bindFramebuffer(gl.FRAMEBUFFER, airFbo[airNow]);
      gl.viewport(0, 0, AW, AH);
      p = use(progs.air);
      gl.uniform1i(p.u.uScene, 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, airTex[from]);
      gl.activeTexture(gl.TEXTURE0);
      gl.uniform1i(p.u.uTrail, 1);
      gl.uniform2f(p.u.uMid, midX, midY);
      // Half gone in about a tenth of a second, whatever the frame rate.
      gl.uniform1f(p.u.uKeep, prefs.dotTrails ? Math.exp(-dt * 6.5) : 0);
      gl.uniform1f(p.u.uDrift, dt * (0.1 + 0.5 * flash));
      gl.uniform1f(p.u.uShafts, shafts ? 1 : 0);
      gl.uniform1f(p.u.uTime, time);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      stats.drawCalls++;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, W, H);
    p = use(progs.comp);
    hand.set(gl, p, "screen");
    gl.uniform1i(p.u.uScene, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, airTex[airNow]);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(p.u.uAirTex, 1);
    gl.uniform2f(p.u.uMid, midX, midY);
    gl.uniform1f(p.u.uGlow, airy && prefs.dotTrails ? 0.42 * quiet * (look.glow ?? 1) : 0);
    gl.uniform1f(p.u.uAir, airy && shafts ? (0.35 + 1.5 * loud) * quiet : 0);
    gl.uniform1f(p.u.uTime, time);
    gl.uniform2f(p.u.uRes, W, H);
    gl.uniform1f(p.u.uPx, sw / W);
    gl.uniform1f(p.u.uHalf, half);
    gl.uniform4fv(p.u.uWaves, waveUniform);
    gl.uniform1f(p.u.uWaveCount, waves.length);
    gl.uniform1f(p.u.uLens, prefs.aberration && affords(2) ? quiet * I : 0);
    gl.uniform1f(p.u.uExtra, look.extra());
    gl.uniform1f(p.u.uBloom, prefs.bloom ? 0.8 + 0.6 * audio.bigHit * I : 0);
    gl.uniform1f(p.u.uFlash, prefs.cameraPunch ? Math.min(1, audio.bigHit * I) : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    stats.drawCalls++;
    gl.bindVertexArray(null);

    stats.frameMs += (performance.now() - t0 - stats.frameMs) * 0.05;
    measure(t0);
  }

  /** Gives back the memory of what is drawn to, until the next frame. */
  function release() {
    if (!W) return;
    for (const t of [sceneTex, lyricTex, ...airTex]) {
      gl.bindTexture(gl.TEXTURE_2D, t);
      // Every size it had, or the smaller ones would stay.
      const levels = t === airTex[0] || t === airTex[1] ? 1 : 13;
      for (let i = 0; i < levels; i++) gl.texImage2D(gl.TEXTURE_2D, i, gl.RGBA8, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    }
    scene?.release?.();
    W = H = LW = LH = 0;
  }

  /** Line start time under a CSS-px point: picks through the camera onto the lyrics plane. */
  function lyricAt(x, y) {
    const p = pick(x, y, Z.lyrics);
    return p && lyricLayer.hitTest(p[0], p[1]);
  }

  /** Rest-screen px, on the plane at depth z, under a CSS-px point. */
  function pick(x, y, z) {
    if (!PV) return null;
    invPV ??= invert(PV, invMatrix);
    if (!invPV) return null;
    const nx = (x / camW) * 2 - 1;
    const ny = 1 - (y / camH) * 2;
    const a = project(invPV, nx, ny, -1);
    const b = project(invPV, nx, ny, 1);
    const t = (z - a[2]) / (b[2] - a[2]);
    if (!Number.isFinite(t)) return null;
    const k = (camD - z) / camD;
    const wx = a[0] + (b[0] - a[0]) * t;
    const wy = a[1] + (b[1] - a[1]) * t;
    return [wx / k + camW / 2, camH / 2 - wy / k];
  }

  /** How far the camera has moved a rest-screen point at depth z, in CSS px. */
  function parallaxAt(x, y, z) {
    if (!PV) return [0, 0];
    const k = (camD - z) / camD;
    const [nx, ny] = project(PV, (x - camW / 2) * k, (camH / 2 - y) * k, z);
    return [((nx + 1) / 2) * camW - x, ((1 - ny) / 2) * camH - y];
  }

  return {
    stats, setArt, frame, lyricAt, pick, parallaxAt, release,
    get art() {
      return art;
    },
    /** Moves the shaders along; true once there's something to draw with. */
    ready: () => compiler.step(),
    /** Called as this renderer takes the canvas over from another. */
    resume() {
      lastBreak = -1;
      adaptive.resume();
    },
    lost() {
      lost = true;
      stats.contextLost = true;
      if (isPhone) adaptive.worst();
    },
    dispose: () => listening.abort(),
  };
}
