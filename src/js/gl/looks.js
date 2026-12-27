// What the stage is made of in each theme. Where things sit (composition.js)
// and what each one listens to is the same in all of them; how it moves is
// the theme's (motion.js), and so are the material, the light and the forms.
//
//   Dot       an LED matrix: round lights, white and one red, refreshed row
//             by row
//   Lacquer   a grand piano whose keys are played by the music
//   Chrome    liquid silver, raymarched, in a black studio
//   TON 618   a black hole, its disk and the light bent round them
//   Phosphor  an oscilloscope's beam on a coating that remembers it
//
// Dot is drawn by the stage itself, as planes of lights. The others have a
// scene (scenes/) that fills the slots with their own forms, and use the
// material here for what the stage still draws: clock, motes, particles.
//
// A look has:
//   colors()      the three bands' light, the accent and the lyrics' palette
//   cells         Dot: cover cells from its centre to its edge
//   scene         makes the scene, if it has one
//   glow          scales the afterglow, 1 if left out
//   wave          it draws the waveform, so the engine should send it
//   crispLyrics   draw the lyrics at the screen's resolution, not the CSS one
//   backdrop      whether there's a room behind the far panel
//   extra()       strength of its own finish in the final pass
//   uniforms()    sets what its GLSL needs, on each program as it's used
//   glsl          the pieces dress() writes into the stage's shaders:
//     consts      REST and FULL  a dot's radius off and at most, in pitches
//                 SWELL          scales every dot
//                 SOLID          1: particles are made of the material too
//                 LENS           1: ripples bend the picture
//                 SPLIT          1: and split its colors
//                 EDGE           how hard the frame's edges flash on big hits
//                 PALE           how far particles whiten
//                 MIRROR         brightness of the equalizer's reflection
//                 STEM           how bright the beads under a raised dot are
//                 HAZE           how much the light shafts show
//                 SCAN           1: lit a row at a time, as a matrix is
//                 LUMA           what the light shafts take from the scene
//                 BLOOM_FROM     light below this doesn't bloom
//     material    vec4 material(vec2 q, vec2 n, float aa, vec3 col)
//                 q across the dot in its own frame, n in the screen's
//                 (y down), both 1 at the edge; premultiplied out
//     lyrics      void main() of the lyrics' plane
//     backdrop    vec3 backdrop(vec2 px)
//     finish      vec3 finish(vec3 col, vec2 uv), before the tone curve
//     edge        vec2 edgeBend(vec2 px): how far the waves from the edge
//                 push the finished picture there, in CSS px, y down

import { audio } from "../audioState.js";
import { EDGES } from "./edges.js";
import { HAND } from "./hand.js";
import { resolvePalette, tubeColors } from "../palette.js";
import { prefs } from "../prefs.js";
import { STUDIO, chromeScene } from "./scenes/chrome.js";
import { lacquerScene } from "./scenes/lacquer.js";
import { phosphorScene } from "./scenes/phosphor.js";
import { tonScene } from "./scenes/ton618.js";

const NO_BACKDROP = `vec3 backdrop(vec2 px) { return vec3(0.); }`;
const NO_EDGE = `vec2 edgeBend(vec2 px) { return vec2(0.); }`;
const NO_FINISH = `vec3 finish(vec3 col, vec2 uv) { return col; }`;

// Lamplight and brass, what Lacquer is lit by.
const LAMP = [1, 0.9, 0.74];
const BRASS = [0.78, 0.55, 0.25];
const LAC_LYRICS = new Float32Array([0.62, 0.58, 0.51, 1, 0.95, 0.85, 1, 0.84, 0.55]);

// ------------------------------------------------------------------- dot

const DOT_TONES = new Float32Array(9).fill(1);
const DOT_ACCENT = new Float32Array([1, 0.16, 0.12]);
// Past lines grey, the sung edge white, glints red.
const DOT_LYRICS = new Float32Array([0.75, 0.75, 0.75, 1, 1, 1, 1, 0.16, 0.12]);

const dot = {
  colors: () => ({ tones: DOT_TONES, accent: DOT_ACCENT, lyrics: DOT_LYRICS }),
  cells: 21,
  crispLyrics: false,
  backdrop: false,
  extra: () => 0,
  glsl: {
    consts: `
const float REST = .15, FULL = 1., SWELL = 1., SOLID = 0., LENS = 0., SPLIT = 1., EDGE = 1., PALE = .35, MIRROR = .3, STEM = .34, HAZE = .16, SCAN = 1.;
const vec3 LUMA = vec3(0., 1., 0.), BLOOM_FROM = vec3(.05);`,
    // A glass bead lit from the upper left, with a small highlight where the
    // light sits. Dots a few pixels across show only the average, which stays
    // what a flat dot of the same colour would give.
    material: `
vec4 material(vec2 q, vec2 n, float aa, vec3 col) {
  float u = length(q);
  float cov = smoothstep(1. + aa, 1. - aa, u);
  float nz = sqrt(max(0., 1. - u * u));
  float lamp = max(0., dot(vec3(n, nz), vec3(-.38, -.52, .765)));
  float s4 = lamp * lamp;
  s4 *= s4;
  float s8 = s4 * s4;
  float spec = s8 * s8 * s8 * smoothstep(2.5, 6., 1. / max(aa, 1e-3));
  return vec4(col * cov * (.5 + .72 * lamp + .55 * spec), 0.);
}`,
    // The words resampled as fine dots.
    lyrics: `
void main() {
  float aa = aaWidth(vP);
  vec2 c = (floor(vP / uPitch) + .5) * uPitch;
  vec2 uv = vec2(c.x / uStage.x, 1. - c.y / uStage.y);
  vec4 t = textureLod(uText, uv, 0.);
  float plate = textureLod(uText, vec2(vP.x / uStage.x, 1. - vP.y / uStage.y), 3.).a;
  float lum = max(max(t.r, t.g), t.b);
  float rad = uPitch * (.14 + .34 * clamp(lum * 1.2, 0., 1.));
  float cov = led(vP, c, rad, aa) * step(.03, lum);
  frag = vec4(t.rgb / max(lum, 1e-3) * min(1.25, lum * 1.5) * cov, clamp(plate * 1.8, 0., .88));
}`,
    backdrop: NO_BACKDROP,
    finish: NO_FINISH,
    edge: NO_EDGE,
  },
};

// --------------------------------------------------------------- lacquer

const lacTones = new Float32Array(9);
const lacAccent = new Float32Array(3);

const lacquer = {
  // Tone 0 a pale light, 1 the brass, 2 the steel of the strings: the
  // palette's, drawn most of the way back to lamplight on ivory.
  colors() {
    const [mid, low, high] = resolvePalette(prefs.palette, audio.temperament);
    const own = prefs.palette === "candle" ? 1 : 0.55;
    for (let i = 0; i < 3; i++) {
      lacTones[i] = LAMP[i] + (mid[i] - LAMP[i]) * own;
      lacTones[3 + i] = BRASS[i] + (low[i] - BRASS[i]) * own;
      lacTones[6 + i] = LAMP[i] + (high[i] - LAMP[i]) * own;
    }
    lacAccent.set(lacTones.subarray(3, 6));
    return { tones: lacTones, accent: lacAccent, lyrics: LAC_LYRICS };
  },
  crispLyrics: true,
  backdrop: true,
  scene: lacquerScene,
  glow: 0.25,
  extra: () => 0,
  glsl: {
    consts: `
const float REST = .15, FULL = 1., SWELL = 1., SOLID = 0., LENS = 0., SPLIT = 0., EDGE = 0., PALE = .5, STEM = .34, HAZE = .22, SCAN = 0.;
const vec3 LUMA = vec3(.3), BLOOM_FROM = vec3(.5);`,
    // Dust in the lamplight: soft, with no edge.
    material: `
vec4 material(vec2 q, vec2 n, float aa, vec3 col) {
  float u = length(q);
  return vec4(col * (smoothstep(.75 + aa, .25, u) * .7 + exp(-u * u * 3.) * .3) * smoothstep(1. + aa, .6, u), 0.);
}`,
    // Ivory let into black: lit from above, on a dark plate.
    lyrics: `
float H(vec2 uv, float lod) { return textureLod(uText, uv, uLod + lod).a; }
void main() {
  vec2 uv = vec2(vP.x / uStage.x, 1. - vP.y / uStage.y);
  vec4 t = textureLod(uText, uv, 0.);
  vec2 f = vec2(0., 1.6 / uStage.y);
  float relief = H(uv - f, .5) - H(uv + f, .5);
  vec3 col = t.rgb * (1.02 + .5 * clamp(relief, -.5, 1.));
  float plate = H(uv, 4.);
  frag = vec4(col * 1.2, clamp(max(t.a, plate * 1.7), 0., .88));
}`,
    // The open piano. Strings run back from the lower left under the lid's
    // black polish, which holds one long reflection of the lamp. Each string
    // is a place in the spectrum: what it sounded travels away along it.
    backdrop: `
vec3 backdrop(vec2 px) {
  vec2 uv = px / uRes;
  vec2 q = (px - uCenter) / uHalf;
  float r = length(q);
  vec4 wave = edgeWaves(px);
  float bend = 0., kick = 0.;
  for (int i = 0; i < 6; i++) {
    if (float(i) >= uWaveCount) break;
    float x = (r - uWaves[i].x / uHalf) / .5;
    kick += exp(-x * x) * uWaves[i].y;
    bend -= x * exp(-x * x) * uWaves[i].y;
  }
  // A finger drawn over the strings sounds them; a click rolls over the polish.
  vec3 tap = tapWaves(px);
  float strum = drawn(px, .22).x;
  vec2 slope = wave.zw + tap.yz + q / (r + .1) * bend * .6;
  vec3 lampTint = mix(uTone[0], vec3(1., .9, .74), .5);

  // The lid.
  vec3 col = mix(vec3(.0125, .0115, .0115), vec3(.003, .0028, .003), smoothstep(0., .85, uv.y));
  float band = uv.x * .74 - uv.y * .58 + .03 * sin(uTime * .04) - uTurn.x * .45 + uTurn.y * .3 + slope.x * .035 - slope.y * .035;
  float d = band - .16;
  col += lampTint * .026 * exp(-d * d * 30.);
  d = band - .27;
  col += lampTint * .034 * exp(-d * d * 2600.) * smoothstep(1., .1, uv.y);
  if (uHasArt > .5) {
    vec3 a = textureLod(uArt, .5 + (px - uCenter + slope * 40.) / (max(uRes.x, uRes.y) * 1.15), 6.5).rgb;
    col += a * (.035 + .05 * uLoud) * uCover * exp(-r * .42);
  }

  // The strings, fanned out from a point far off to the left.
  vec2 s = q + vec2(uTurn.x, -uTurn.y) * vec2(1.1, .8) - vec2(-15., 7.5);
  float away = length(s);
  float fan = atan(s.y, s.x) * 92.;
  float id = floor(fan);
  float f = clamp((id + 74.) / 62., 0., 1.);
  float lv = uHighs[int(f * 19.)] * .5 + strum * (.8 + .4 * sin(uTime * 70. + id * 2.));
  float past = textureLod(uHistory, vec2((f * 63. + .5) / 64., uHead - clamp((away - 8.) / 22., 0., .96)), 0.).r;
  past = past * past * uEchoGain;
  float gap = away / 92. * uHalf;                       // between strings, px
  float off = abs(fract(fan) - .5) * gap;
  float thick = mix(1.1, .55, f);
  float line = smoothstep(thick + .9, thick - .5, off - lv * 1.6);
  // Wound strings below, plain steel above.
  vec3 metal = mix(uTone[1], mix(uTone[2], vec3(.8, .84, .9), .35), smoothstep(.2, .6, f));
  float lit_ = exp(-pow(band - .2, 2.) * 9.) * .5 + .18;
  float reach = smoothstep(1.7, 3.3, r) * smoothstep(9., 3.5, r);
  float glint = .5 * past + .45 * kick + max(wave.x, 0.) * 1.1 + strum * 2.6 + max(tap.x, 0.) * 1.3;
  vec2 cd = max(uAvoid.xy - px, px - uAvoid.zw);
  float still = mix(.15, 1., clamp(max(cd.x, cd.y) / 120., 0., 1.));
  col += metal * line * reach * still * (.085 * lit_ + .16 * glint);

  // Light from the window's edge, sliding over the polish toward the cover.
  col += lampTint * (byHand(px, .9) * .02 + max(tap.x, 0.) * .07) * still;
  col += lampTint * (max(wave.x, 0.) * .085 + wave.y * wave.y * .02) * still;
  // The lows are only a warmth at the foot.
  col += uTone[1] * exp(-pow((1.05 - uv.y) * 2.8, 2.)) * (.006 + .028 * uBass);
  return col;
}`,
    finish: NO_FINISH,
    edge: NO_EDGE,
  },
};

// ---------------------------------------------------------------- chrome

const CHROME_TONES = new Float32Array([0.92, 0.92, 0.92, 0.86, 0.86, 0.86, 1, 1, 1]);
const WHITE = new Float32Array([1, 1, 1]);
const CHROME_LYRICS = new Float32Array([0.56, 0.56, 0.56, 1, 1, 1, 1, 1, 1]);

const chrome = {
  colors: () => ({ tones: CHROME_TONES, accent: WHITE, lyrics: CHROME_LYRICS }),
  crispLyrics: true,
  backdrop: false,
  scene: chromeScene,
  glow: 0.3,
  extra: () => (prefs.chromeGlints ? 0.1 + 0.55 * Math.min(1, audio.bands[2] * 0.5 + audio.hitPulse[2]) * prefs.highGain * prefs.intensity : 0),
  uniforms: (gl, prog) => gl.uniform1f(prog.u.uKey, prefs.chromeKey),
  glsl: {
    consts: `
const float REST = .23, FULL = .47, SWELL = 1.16, SOLID = 1., LENS = 1., SPLIT = 0., EDGE = .12, PALE = .35, MIRROR = .5, STEM = .8, HAZE = .08, SCAN = 0.;
const vec3 LUMA = vec3(.3), BLOOM_FROM = vec3(.42);`,
    // A drop of mercury: the studio in a small convex mirror.
    material: `${STUDIO}
vec4 material(vec2 q, vec2 n, float aa, vec3 col) {
  float r2 = dot(q, q);
  float cov = smoothstep(1. + aa, 1. - aa, sqrt(r2));
  if (cov <= 0.) discard;
  float nz = sqrt(max(0., 1. - r2));
  vec3 N = vec3(n.x, -n.y, nz);
  float on = min(max(col.r, max(col.g, col.b)), 1.3);
  float room = studio(vec3(2. * nz * N.xy, 2. * nz * nz - 1.));
  vec2 k = n - vec2(-.3, -.42);
  float light = (room * .85 + .5 * exp(-dot(k, k) * 18.)) * (.25 + .9 * on) + .06 * on;
  return vec4(vec3(min(light, 1.5)) * cov, cov);
}`,
    // Polished letters: blurred coverage is the height of a pillowed stroke,
    // which mirrors the studio. Mostly the line's own brightness, so it reads.
    lyrics: `${STUDIO}
float H(vec2 uv, float lod) { return textureLod(uText, uv, uLod + lod).a; }
void main() {
  vec2 uv = vec2(vP.x / uStage.x, 1. - vP.y / uStage.y);
  vec4 t = textureLod(uText, uv, 0.);
  vec2 e = vec2(1.5 / uStage.x, 0.);
  vec2 f = vec2(0., 1.5 / uStage.y);
  float hx = H(uv + e, 1.) - H(uv - e, 1.);
  float hy = H(uv + f, 1.) - H(uv - f, 1.);
  float by = H(uv + f * 4., 3.) - H(uv - f * 4., 3.);
  vec3 N = normalize(vec3(-hx, -(hy * .8 + by * 1.8), 1.));
  float room = studio(reflect(vec3(0., 0., -1.), N));
  float lum = max(t.r, max(t.g, t.b)) / max(t.a, 1e-3);
  float light = lum * (.84 + .3 * room) + room * .1 * lum;
  float plate = H(uv, 4.);
  frag = vec4(vec3(light) * t.a, clamp(max(t.a, plate * 1.9), 0., .9));
}`,
    backdrop: NO_BACKDROP,
    // Glints: a short cross off the hottest reflections; the highs light it.
    finish: `
float max3(vec3 c) { return max(c.r, max(c.g, c.b)); }
float hot(vec2 uv) { return max(max3(textureLod(uScene, uv, 1.).rgb) - 1.15, 0.); }
vec3 finish(vec3 col, vec2 uv) {
  // Most of the frame is dark, with nothing hot in reach: skip it there.
  if (uExtra <= .001 || max3(textureLod(uScene, uv, 4.).rgb) < .1) return col;
  vec2 px = 1. / (uRes * uPx);
  float st = 0.;
  for (int k = 0; k < 3; k++) {
    float d = 4. + 6. * float(k);
    vec2 dx = vec2(px.x * d, 0.), dy = vec2(0., px.y * d);
    st += (hot(uv + dx) + hot(uv - dx) + hot(uv + dy) + hot(uv - dy)) * (.7 - .25 * float(k));
  }
  return col + st / (.4 + st) * uExtra * .7;
}`,
    // A swell under the surface: the metal's own reflections ride over it.
    edge: `${EDGES}
vec2 edgeBend(vec2 px) { return edgeWaves(px).zw * 7.; }`,
  },
};

// --------------------------------------------------------------- ton 618

const TON_TONES = new Float32Array([1, 0.55, 0.2, 1, 0.42, 0.1, 1, 0.84, 0.62]);
const TON_ACCENT = new Float32Array([1, 0.36, 0.08]);
const TON_LYRICS = new Float32Array([0.72, 0.5, 0.36, 1, 0.72, 0.4, 1, 0.9, 0.74]);
// Glowing gas: a hot core in a soft halo, all of it added light.
const EMBER = `
vec4 material(vec2 q, vec2 n, float aa, vec3 col) {
  float u = length(q);
  float on = max(col.r, max(col.g, col.b));
  float core = smoothstep(.62 + aa, .3, u);
  return vec4((mix(col, vec3(1., .9, .76) * on, .55 * core) * core + col * exp(-u * u * 3.4) * .5) * smoothstep(1. + aa, .7, u), 0.);
}`;
// Plain light on the stage's plate, a little brighter than its glyphs.
const LIT_LETTERS = `
void main() {
  vec2 uv = vec2(vP.x / uStage.x, 1. - vP.y / uStage.y);
  vec4 t = textureLod(uText, uv, 0.);
  float plate = textureLod(uText, uv, uLod + 4.).a;
  frag = vec4(t.rgb * 1.15, clamp(max(t.a, plate * 1.9), 0., .88));
}`;

const ton618 = {
  colors: () => ({ tones: TON_TONES, accent: TON_ACCENT, lyrics: TON_LYRICS }),
  crispLyrics: true,
  backdrop: false,
  scene: tonScene,
  glow: 0.4,
  extra: () => 0,
  glsl: {
    consts: `
const float REST = .15, FULL = 1., SWELL = 1., SOLID = 0., LENS = 1., SPLIT = 0., EDGE = .35, PALE = .35, MIRROR = .3, STEM = .34, HAZE = .1, SCAN = 0.;
const vec3 LUMA = vec3(.5, .4, .1), BLOOM_FROM = vec3(.4);`,
    material: EMBER,
    lyrics: LIT_LETTERS,
    backdrop: NO_BACKDROP,
    finish: NO_FINISH,
    // Ripples in space itself: they can't be seen, only what they do to the
    // light that crosses them.
    edge: `${EDGES}
${HAND}
// The pointer is a mass of its own: what lies behind it is drawn into a ring
// and, close in, turned over. Pressed, it weighs more. The cover is spared.
vec2 edgeBend(vec2 px) {
  vec2 d = px - uHand.xy;
  float far = length(px - vec2(uMid.x, 1. - uMid.y) * uRes * uPx) / uHalf;
  float ring = uReach * (.13 + .15 * uHand.w) * uHand.z * smoothstep(1.3, 2.1, far);
  float r = max(length(d), ring * .3 + 1.);
  float reach = exp(-pow(r / (uReach * 1.3), 2.));
  return edgeWaves(px).zw * 11. + tapWaves(px).yz * 14. + d / (r * r) * ring * ring * reach;
}`,
  },
};

// -------------------------------------------------------------- phosphor

const tubeTones = new Float32Array(9);
const tubeAccent = new Float32Array(3);
const tubeLyrics = new Float32Array(9);

const phosphor = {
  colors() {
    // Tone 0 the trace, 1 its trail, 2 the trace again for the highs' layer.
    const [trace, trail, core] = tubeColors(prefs.phosphorTube);
    tubeTones.set(trace, 0);
    tubeTones.set(trail, 3);
    tubeTones.set(trace, 6);
    tubeAccent.set(core);
    tubeLyrics.set(trail, 0);
    tubeLyrics.set(trace, 3);
    tubeLyrics.set(core, 6);
    return { tones: tubeTones, accent: tubeAccent, lyrics: tubeLyrics };
  },
  crispLyrics: true,
  backdrop: false,
  scene: phosphorScene,
  wave: true,
  extra: () => prefs.phosphorScan,
  glsl: {
    consts: `
const float REST = .15, FULL = 1., SWELL = 1., SOLID = 0., LENS = 0., SPLIT = 0., EDGE = .1, PALE = 0., MIRROR = .3, STEM = .34, HAZE = .35, SCAN = 0.;
const vec3 LUMA = vec3(.33), BLOOM_FROM = vec3(.16);`,
    material: `
vec4 material(vec2 q, vec2 n, float aa, vec3 col) {
  float u = length(q);
  return vec4(col * (smoothstep(.7 + aa, .4, u) + exp(-u * u * 3.) * .4) * smoothstep(1. + aa, .7, u), 0.);
}`,
    // Characters written by the beam, in the tube's one colour.
    lyrics: `
void main() {
  vec2 uv = vec2(vP.x / uStage.x, 1. - vP.y / uStage.y);
  vec4 t = textureLod(uText, uv, 0.);
  float lum = max(t.r, max(t.g, t.b));
  float halo = textureLod(uText, uv, uLod + 2.5).g;
  float plate = textureLod(uText, uv, uLod + 4.).a;
  vec3 col = mix(uTone[1] * 1.25, uTone[0], smoothstep(.2, .72, lum)) * lum + (uAccent - uTone[0] * .45) * smoothstep(.72, 1.05, lum) * .8;
  frag = vec4(col * 1.1 + uTone[1] * halo * .3, clamp(max(t.a, plate * 1.9), 0., .88));
}`,
    backdrop: NO_BACKDROP,
    // The whole face is scanned: fine lines, a little brighter where the
    // picture is, and a slight fall-off as the beam slants to the corners.
    finish: `
vec3 finish(vec3 col, vec2 uv) {
  float y = uv.y * uRes.y * uPx;
  float line = .5 + .5 * cos(y * 6.2831853 / 3.);
  // Three CSS px to a line; coarser pixels than that would only beat with it.
  float seen = smoothstep(1.6, .9, uPx);
  return col * (1. - .3 * uExtra * seen * (1. - line));
}`,
    edge: NO_EDGE,
  },
};

export const LOOKS = { lacquer, dot, chrome, ton618, phosphor };
