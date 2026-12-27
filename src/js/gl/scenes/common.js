// What the scenes share. A scene fills the stage's slots (composition.js)
// with its own geometry instead of planes of lights: Chrome and TON 618
// raymarch theirs, Phosphor draws with a beam. The stage still runs the
// camera, the music, the lyrics, the particles and the final pass.
//
// A scene is made once per theme by scene(kit) and drawn with draw(view);
// stageRenderer.js says what is in both.

import { isPhone } from "../../phone.js";
import { DOT_COMMON, HEADER } from "../stageShaders.js";
import { CROWN_R, EQ_INNER, EQ_TALL, LACE_R, LOWS_R, PROGRESS_R, RING_DOT, Z, eqSlot } from "../composition.js";

const f = (x) => (Number.isInteger(x) ? `${x}.` : String(x));

/** The composition as GLSL constants, so shaders share its numbers. */
export const SLOTS = `
const float PROGRESS_R = ${f(PROGRESS_R)}, LOWS_R = ${f(LOWS_R)}, CROWN_R = ${f(CROWN_R)}, LACE_R = ${f(LACE_R)};
const float RING_DOT = ${f(RING_DOT)}, EQ_INNER = ${f(EQ_INNER)}, EQ_TALL = ${f(EQ_TALL)}, TAU = 6.2831853;
`;

/** The spectrum, one band group a row; see createBands. f runs 0..1. */
export const BANDS = `
uniform sampler2D uBands;
float band(float row, float f, float n) {
  return textureLod(uBands, vec2((clamp(f, 0., 1.) * (n - 1.) + .5) / 32., (row + .5) / 4.), 0.).r;
}
float lowBand(float f) { return band(0., f, 16.); }
float midBand(float f) { return band(1., f, 32.); }
float midPeak(float f) { return band(2., f, 32.); }
float highBand(float f) { return band(3., f, 20.); }
// The crown reads the lows as Dot's does: deepest at the top and the foot,
// climbing to the sides. k is 0..1 clockwise from the top.
float crownBand(float k) {
  float t = abs(fract(k + .5) - .5) * 2.;
  return lowBand(1. - abs(t - .5) * 2.);
}
// The lace runs up and down the highs three times on its way round.
float laceBand(float k) { return highBand(abs(fract(k * 3.) - .5) * 2.); }
`;

/** The cover, sharp; a new one sweeps in from the middle outward. */
export const ART = `
uniform sampler2D uArt, uPrev;
uniform float uMix, uHasArt, uHadArt;
// Without a cover: grooves, like a record.
vec3 blank(vec2 q) {
  float r = length(q);
  return vec3((.05 + .06 * (.5 + .5 * sin(r * 90.))) * smoothstep(1.05, .35, r) + .3 * smoothstep(.17, .15, r));
}
// The cover, far as the change from the one before it has come here.
vec3 picture(vec2 q, float come) {
  vec2 uv = q * .5 + .5;
  vec3 cur = uHasArt > .5 ? texture(uArt, uv).rgb : blank(q);
  vec3 old = uHadArt > .5 ? texture(uPrev, uv).rgb : blank(q);
  return mix(old, cur, come);
}
vec3 cover(vec2 q) {
  float sweep = clamp(uMix * 2.4 - length(q) * 1.3, 0., 1.);
  return picture(q, sweep) + sweep * (1. - sweep) * .6;
}
`;

export const FULL_VS = `${HEADER}
out vec2 vUv;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  vUv = p;
  gl_Position = vec4(p * 2. - 1., 0., 1.);
}`;

/** Lays a premultiplied layer over what is there. */
export const LAYER_FS = `${HEADER}
in vec2 vUv;
uniform sampler2D uLayer;
out vec4 frag;
void main() { frag = texture(uLayer, vUv); }`;

/** What every scene's fragment shaders start from. */
export const SCENE_HEAD = `${HEADER}${DOT_COMMON}${SLOTS}${BANDS}
uniform vec2 uCenter;    // the cover's middle, rest-screen px
uniform float uHalf;
uniform float uTime;
uniform vec4 uAvoid;     // the lyrics' column, rest-screen px
out vec4 frag;
// Dims what lies behind the lyrics. at: rest-screen px.
float calm(vec2 at, float low) {
  vec2 d = max(uAvoid.xy - at, at - uAvoid.zw);
  return mix(low, 1., clamp(max(d.x, d.y) / 90., 0., 1.));
}
`;

/** The same for a pass that casts rays from the stage's camera. */
export const RAY_HEAD = `${SCENE_HEAD}
in vec2 vUv;
uniform mat4 uInv;       // clip space to the world
uniform vec3 uEye;       // the camera, world px
uniform vec3 uHub;       // the cover's middle, world px
uniform float uDetail;
uniform vec2 uStage;
// The ray through this pixel, in half-sizes of the cover from its middle.
vec3 rayDir() {
  vec4 far = uInv * vec4(vUv * 2. - 1., 1., 1.);
  return normalize(far.xyz / far.w - uEye);
}
`;

const BAND_ROWS = 4;

/** The band slices as a small texture shaders can read between the bins of. */
export function createBands({ gl, halfFloat }) {
  const float = halfFloat();
  const data = float ? new Float32Array(32 * BAND_ROWS) : new Uint8Array(32 * BAND_ROWS);
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, float ? gl.R16F : gl.R8, 32, BAND_ROWS, 0, gl.RED, float ? gl.FLOAT : gl.UNSIGNED_BYTE, data);
  linear(gl, gl.CLAMP_TO_EDGE);
  return {
    tex,
    update(v) {
      const k = float ? 1 : 255;
      const rows = [v.lowSpec, v.midSpec, v.midPeak, v.highSpec];
      for (let r = 0; r < BAND_ROWS; r++) for (let i = 0; i < 32; i++) data[r * 32 + i] = Math.min(float ? 2 : 1, rows[r][Math.min(i, rows[r].length - 1)]) * k;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 32, BAND_ROWS, gl.RED, float ? gl.FLOAT : gl.UNSIGNED_BYTE, data);
    },
  };
}

export function linear(gl, wrap) {
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
}

/** A target a costly pass draws to at its own resolution. */
export function createLayer({ gl, halfFloat }) {
  const tex = gl.createTexture();
  const fbo = gl.createFramebuffer();
  let w = 0;
  let h = 0;
  return {
    tex,
    begin(nw, nh) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      if (nw !== w || nh !== h) {
        w = nw;
        h = nh;
        gl.bindTexture(gl.TEXTURE_2D, tex);
        const float = halfFloat();
        gl.texImage2D(gl.TEXTURE_2D, 0, float ? gl.RGBA16F : gl.RGBA8, w, h, 0, gl.RGBA, float ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE, null);
        linear(gl, gl.CLAMP_TO_EDGE);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      }
      gl.viewport(0, 0, w, h);
    },
    /** Gives its memory back until it's next drawn to. */
    release() {
      if (!w) return;
      w = h = 0;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    },
  };
}

/**
 * A target for solid shapes: it has depth, and smooths their edges with
 * several samples a pixel. Its colors are kept on the sRGB curve, which gives
 * dark tones the room they need in eight bits; what is written must fit 0..1.
 */
export function createMultisampled({ gl }) {
  const tex = gl.createTexture();
  const drawn = gl.createFramebuffer();
  const smooth = gl.createFramebuffer();
  const color = gl.createRenderbuffer();
  const depth = gl.createRenderbuffer();
  const samples = Math.min(isPhone ? 2 : 4, gl.getParameter(gl.MAX_SAMPLES));
  let w = 0;
  let h = 0;
  const size = (nw, nh) => {
    w = nw;
    h = nh;
    gl.bindRenderbuffer(gl.RENDERBUFFER, color);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, w ? samples : 0, gl.SRGB8_ALPHA8, w || 1, h || 1);
    gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, w ? samples : 0, gl.DEPTH_COMPONENT24, w || 1, h || 1);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, w || 1, h || 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    linear(gl, gl.CLAMP_TO_EDGE);
  };
  return {
    tex,
    begin(nw, nh) {
      if (nw !== w || nh !== h) {
        size(nw, nh);
        gl.bindFramebuffer(gl.FRAMEBUFFER, drawn);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, color);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
        gl.bindFramebuffer(gl.FRAMEBUFFER, smooth);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, drawn);
      gl.viewport(0, 0, w, h);
      gl.disable(gl.BLEND);
      gl.enable(gl.DEPTH_TEST);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    },
    /** Settles the samples into `tex`. */
    end() {
      gl.disable(gl.DEPTH_TEST);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, drawn);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, smooth);
      gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      // Phones needn't write out what won't be read again.
      gl.invalidateFramebuffer(gl.READ_FRAMEBUFFER, TILES);
    },
    /** Gives its memory back until it's next drawn to. */
    release() {
      if (w) size(0, 0);
    },
  };
}
const TILES = [0x8ce0, 0x8d00]; // COLOR_ATTACHMENT0, DEPTH_ATTACHMENT

/** Binds textures to units in order: [[location, texture], ...]. */
export function textures(gl, list) {
  for (let i = 0; i < list.length; i++) {
    gl.activeTexture(gl.TEXTURE0 + i);
    gl.bindTexture(gl.TEXTURE_2D, list[i][1]);
    gl.uniform1i(list[i][0], i);
  }
  gl.activeTexture(gl.TEXTURE0);
}

export function setArt(gl, p, v, extra = []) {
  textures(gl, [[p.u.uArt, v.artTex], [p.u.uPrev, v.prevTex], ...extra]);
  gl.uniform1f(p.u.uMix, v.artMix);
  gl.uniform1f(p.u.uHasArt, v.hasArt);
  gl.uniform1f(p.u.uHadArt, v.hadArt);
}

const eye = new Float32Array(3);
/**
 * Where the camera is, world px. The inverse sends clip z's direction to the
 * eye: it is the one point with w = 0 there.
 */
export function cameraAt(inv) {
  for (let i = 0; i < 3; i++) eye[i] = inv[8 + i] / inv[11];
  return eye;
}

/** SCENE_HEAD's uniforms, but for the bands' texture. */
export function setPlace(gl, p, v) {
  gl.uniform2f(p.u.uCenter, v.st.cx, v.st.cy);
  gl.uniform1f(p.u.uHalf, v.half);
  gl.uniform1f(p.u.uTime, v.time);
  gl.uniform4f(p.u.uAvoid, v.avoid[0], v.avoid[1], v.avoid[2], v.avoid[3]);
}

/** The uniforms every raymarched pass takes. False if the camera can't be undone. */
export function setRay(gl, p, v) {
  const inv = v.inverse();
  if (!inv) return false;
  const { st } = v;
  gl.uniformMatrix4fv(p.u.uInv, false, inv);
  gl.uniform3fv(p.u.uEye, cameraAt(inv));
  gl.uniform3f(p.u.uHub, st.cx - st.w / 2, st.h / 2 - st.cy, 0);
  setPlace(gl, p, v);
  gl.uniform2f(p.u.uStage, st.w, st.h);
  return true;
}

export { eqSlot, Z, HEADER, DOT_COMMON };
