// What the stage is made of in each theme. The stage itself (its planes,
// what each one listens to, the camera, every movement) is the same in all
// three and lives in stageRenderer.js and stageShaders.js; a look gives it
// a material and a light.
//
//   Dot      round LEDs, white, and one red
//   Lacquer  square lacquered keys, black until lit, in the palette's colors
//   Chrome   mirror beads in a violet studio, iridescent at the rim
//
// A look has:
//   colors()      the three bands' light, the accent and the lyrics' palette
//   cells         cover cells from its centre to its edge
//   solid         dots hide what's behind them, so the order they're drawn in
//                 matters
//   crispLyrics   draw the lyrics at the screen's resolution, not the CSS one
//   backdrop      whether there's a room behind the far panel
//   extra()       strength of its own finish in the final pass
//   glsl          the pieces dress() writes into the stage's shaders:
//     consts      REST and FULL  a dot's radius off and at most, in pitches
//                 SWELL          scales every dot
//                 COLOUR         1: the cover keeps its own colors
//                 UNDER          how much of the cover shows between its dots
//                 SOLID          1: particles are made of the material too
//                 LENS           1: ripples bend the picture
//                 LUMA           what the light shafts take from the scene
//                 BLOOM_FROM     light below this doesn't bloom
//     material    vec4 material(vec2 q, vec2 n, float aa, vec3 col)
//                 q across the dot in its own frame, n in the screen's
//                 (y down), both 1 at the edge; premultiplied out
//                 MIRROR         brightness of the equalizer's reflection
//                 STEM           how bright the beads under a raised dot are
//                 HAZE           how much the light shafts show
//     bezel       vec4 bezel(float body, vec2 at, float aa), the cover's rim
//     lyrics      main() for the lyrics' plane
//     backdrop    vec3 backdrop(vec2 px)
//     finish      vec3 finish(vec3 col, vec2 uv), before the tone curve

import { audio } from "../audioState.js";
import { resolvePalette, themeColors } from "../palette.js";
import { prefs } from "../prefs.js";

const NO_BEZEL = `vec4 bezel(float body, vec2 at, float aa) { return vec4(0.); }`;
const NO_BACKDROP = `vec3 backdrop(vec2 px) { return vec3(0.); }`;
const NO_FINISH = `vec3 finish(vec3 col, vec2 uv) { return col; }`;

// ------------------------------------------------------------------- dot

const DOT_TONES = new Float32Array(9).fill(1);
const DOT_ACCENT = new Float32Array([1, 0.16, 0.12]);
// Past lines grey, the sung edge white, glints red.
const DOT_LYRICS = new Float32Array([0.75, 0.75, 0.75, 1, 1, 1, 1, 0.16, 0.12]);

const dot = {
  colors: () => ({ tones: DOT_TONES, accent: DOT_ACCENT, lyrics: DOT_LYRICS }),
  cells: 21,
  solid: false,
  crispLyrics: false,
  backdrop: false,
  extra: () => 0,
  glsl: {
    consts: `
const float REST = .15, FULL = 1., SWELL = 1., COLOUR = 0., UNDER = 0., SOLID = 0., LENS = 0., MIRROR = .3, STEM = .34, HAZE = 1.;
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
    bezel: NO_BEZEL,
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
  },
};

// --------------------------------------------------------------- lacquer

const lacTones = new Float32Array(9);
const lacAccent = new Float32Array(3);

const lacquer = {
  colors() {
    // Palette colors come as mids, lows, highs.
    const [mid, low, high] = resolvePalette(prefs.palette, audio.temperament);
    lacTones.set(low, 0);
    lacTones.set(mid, 3);
    lacTones.set(high, 6);
    lacAccent.set(high);
    return { tones: lacTones, accent: lacAccent, lyrics: lacTones };
  },
  cells: 25,
  solid: true,
  crispLyrics: true,
  backdrop: true,
  extra: () => 0,
  glsl: {
    consts: `
const float REST = .29, FULL = .45, SWELL = 1.08, COLOUR = 1., UNDER = .3, SOLID = 1., LENS = 1., MIRROR = .5, STEM = .75, HAZE = .4;
const vec3 LUMA = vec3(.4), BLOOM_FROM = vec3(.2);`,
    // A square key under a thick clear coat. The light is inside it, deepest
    // at the edges; the coat on top reflects the room: a bright skim down to
    // a hard line, a window, and a lit upper edge. Off, only the coat shows.
    material: `
vec4 material(vec2 q, vec2 n, float aa, vec3 col) {
  vec2 a = q * q;
  a *= a;
  float sq = sqrt(sqrt(a.x + a.y));   // 1 on the key's edge
  float cov = smoothstep(1. + aa, 1. - aa, sq);
  if (cov <= 0.) discard;
  // The soft edge of a tiny key reaches far past it: shade that as its rim.
  sq = min(sq, 1.);
  n = clamp(n, -1., 1.);
  float fine = smoothstep(3., 9., 1. / max(aa, 1e-3)); // big enough for detail
  float edge = sq * sq;
  edge *= edge * fine;
  // The coat swallows faint light, so an idle wall is black.
  float on = max(col.r, max(col.g, col.b));
  col *= 1.45 * smoothstep(.02, .42, on);
  on = max(col.r, max(col.g, col.b));
  vec3 deep = col * col / max(on, 1e-3);                // richer where it's thick
  vec3 body = mix(col * 1.05 - .12 * (n.y + .2) * col, deep * .28, edge * .9) + vec3(.008, .0085, .011);
  float skim = smoothstep(.1, -.04, n.y + n.x * .1) * (.55 - .45 * n.y);
  vec2 w = abs(n - vec2(-.3, -.42)) - vec2(.24, .13);
  float window = smoothstep(.1, -.04, max(w.x, w.y));
  float rim = smoothstep(.62, .94, sq);
  float top = rim * max(0., -n.y * .9 - n.x * .35);
  float under = rim * max(0., n.y * .8 + n.x * .3);
  float shine = min(1., .5 + on);
  vec3 coat = vec3(.92, .96, 1.) * (skim * (.028 + .07 * min(on, 1.)) + (top * .3 + window * .42 * fine) * shine);
  coat += col * under * .4;
  // Capped, or a loud ring would bloom to plain white.
  vec3 key = body + coat;
  key *= min(1., 1.2 / max(max(key.r, max(key.g, key.b)), 1e-3));
  return vec4(key * cov, cov);
}`,
    // A bevelled black frame that catches the light above and the lows below.
    bezel: `
vec4 bezel(float body, vec2 at, float aa) {
  float w = smoothstep(.985 - aa, .985 + aa, body) * smoothstep(1.035 + aa, 1.035 - aa, body);
  float up = -at.y * .8 - at.x * .35;
  float ridge = 1. - abs(body - 1.01) / .025;
  vec3 col = vec3(.02, .021, .025) + vec3(.9, .95, 1.) * pow(max(up, 0.), 1.5) * ridge * .75 + uTone[0] * max(-up, 0.) * ridge * (.2 + uHalo * 2.);
  return vec4(col, w);
}`,
    // Enamel lettering: lit from above, darker at the foot, on a black plate.
    lyrics: `
float H(vec2 uv, float lod) { return textureLod(uText, uv, uLod + lod).a; }
void main() {
  vec2 uv = vec2(vP.x / uStage.x, 1. - vP.y / uStage.y);
  vec4 t = textureLod(uText, uv, 0.);
  vec2 f = vec2(0., 1.6 / uStage.y);
  float relief = H(uv - f, .5) - H(uv + f, .5);
  vec3 col = t.rgb * (1.02 + .5 * clamp(relief, -.5, 1.));
  float plate = H(uv, 4.);
  frag = vec4(col * 1.25, clamp(max(t.a, plate * 1.7), 0., .84));
}`,
    // A wall of black lacquer: a softbox and a narrow window reflected in it,
    // sliding as the camera turns, and the cover's colors in the dark.
    backdrop: `
vec3 backdrop(vec2 px) {
  vec2 uv = px / uRes;
  float m = min(uRes.x, uRes.y);
  float r = length((px - uCenter) / m);
  vec3 col = mix(vec3(.02, .021, .025), vec3(.004, .0045, .006), smoothstep(0., .9, uv.y));
  float band = uv.x * .78 - uv.y * .62 + .04 * sin(uTime * .05) - uTurn.x * .5 + uTurn.y * .3;
  float d = band - .2;
  col += vec3(.034, .037, .043) * exp(-d * d * 22.);
  d = band - .34;
  col += vec3(.045, .048, .053) * exp(-d * d * 3000.) * smoothstep(1., .15, uv.y);
  if (uHasArt > .5) {
    vec3 a = textureLod(uArt, .5 + (px - uCenter) / (max(uRes.x, uRes.y) * 1.15), 6.5).rgb;
    col += a * (.1 + .13 * uLoud) * uCover * exp(-r * 1.5);
  }
  // The lows light the wall from the foot, the highs from the top.
  col += uTone[0] * exp(-pow((1.05 - uv.y) * 2.6, 2.)) * (.012 + .07 * uBass);
  col += uTone[2] * exp(-pow(uv.y * 3.4, 2.)) * .05 * uLoud;
  return col;
}`,
    finish: NO_FINISH,
  },
};

// ---------------------------------------------------------------- chrome

const [ICE, LILAC, PINK] = themeColors("chrome");
const CHROME_TONES = new Float32Array([...ICE, ...LILAC, ...PINK]);
const CHROME_ACCENT = new Float32Array([1, 0.3, 0.74]);
const CHROME_LYRICS = new Float32Array([0.62, 0.64, 0.72, 1, 1, 1, 1, 0.5, 0.86]);

// The room the metal mirrors, for a direction with y up: a pale sky down to
// a hard, hot horizon, dark ground, an ice strip to the left and a pink one
// to the right. That split is what makes the metal read as chrome.
const STUDIO = `
vec3 studio(vec3 d) {
  vec3 col = d.y > 0.
    ? mix(vec3(1.05, .92, 1.02), vec3(.3, .33, .72), smoothstep(0., .62, d.y))
    : mix(vec3(.03, .02, .08), vec3(.3, .24, .52), smoothstep(.02, .8, -d.y));
  col += vec3(1.1, .85, 1.) * exp(-abs(d.y) * 26.) * .8;
  col += vec3(.35, .85, 1.) * smoothstep(.62, .8, -d.x) * smoothstep(1., .86, -d.x) * .9;
  col += vec3(1., .35, .78) * smoothstep(.62, .8, d.x) * smoothstep(1., .86, d.x) * .9;
  return col;
}
// Thin-film interference: the rainbow of oil on water.
vec3 film(float x) { return .5 + .5 * cos(6.2831853 * (x + vec3(0., .33, .67))); }`;

const chrome = {
  colors: () => ({ tones: CHROME_TONES, accent: CHROME_ACCENT, lyrics: CHROME_LYRICS }),
  cells: 25,
  solid: true,
  crispLyrics: true,
  backdrop: true,
  extra: () => (prefs.chromeStars ? 0.12 + 0.75 * Math.min(1, audio.bands[2] * 0.5 + audio.hitPulse[2]) * prefs.highGain * prefs.intensity : 0),
  glsl: {
    consts: `
const float REST = .23, FULL = .47, SWELL = 1.16, COLOUR = 1., UNDER = .4, SOLID = 1., LENS = 1., MIRROR = .5, STEM = .8, HAZE = .3;
const vec3 LUMA = vec3(.3), BLOOM_FROM = vec3(.3);`,
    // A mirror ball: the room in its reflection, anodized by its own light,
    // with an oil-film rainbow where the surface turns away. Off, it's the
    // same bead with the room's lights down.
    material: `${STUDIO}
uniform float uIri;
vec4 material(vec2 q, vec2 n, float aa, vec3 col) {
  float r2 = dot(q, q);
  float cov = smoothstep(1. + aa, 1. - aa, sqrt(r2));
  if (cov <= 0.) discard;
  float nz = sqrt(max(0., 1. - r2));
  vec3 N = vec3(n.x, -n.y, nz);
  vec3 room = studio(vec3(2. * nz * N.xy, 2. * nz * nz - 1.));
  float on = max(col.r, max(col.g, col.b));
  vec3 tint = col / max(on, 1e-3);
  tint *= tint;
  float power = min(on, 1.25) * smoothstep(0., .3, on);
  vec3 metal = room * mix(vec3(1.), tint, .3 + .45 * min(on, 1.)) * (.06 + .85 * power);
  float turn = 1. - nz;
  metal += film(turn * 1.3 + n.x * .2 + n.y * .3) * turn * turn * uIri * (.05 + .75 * power);
  vec2 k = n - vec2(-.34, -.4);
  metal += exp(-dot(k, k) * 30.) * (.12 + 1.1 * power) * smoothstep(2., 5., 1. / max(aa, 1e-3));
  // Capped, or a loud ring would bloom to plain white.
  vec3 lit = metal + col * (.12 + .8 * power);
  lit *= min(1., 1.3 / max(max(lit.r, max(lit.g, lit.b)), 1e-3));
  return vec4(lit * cov, cov);
}`,
    // A polished tube round the cover.
    bezel: `${STUDIO}
vec4 bezel(float body, vec2 at, float aa) {
  float across = clamp((body - 1.01) / .035, -1., 1.);
  float w = smoothstep(.975 - aa, .975 + aa, body) * smoothstep(1.045 + aa, 1.045 - aa, body);
  vec2 g = sign(at) * pow(abs(at), vec2(3.6));
  g /= max(length(g), 1e-4);
  vec3 N = normalize(vec3(g.x * across, -g.y * across, sqrt(max(0., 1. - across * across)) + .05));
  vec3 room = studio(reflect(vec3(0., 0., -1.), N));
  float ang = atan(at.y, at.x);
  room *= .7 + .5 * (.5 + .5 * sin(ang * 2. + 1.));
  return vec4(room * .85 + uTone[2] * uHalo * .5, w);
}`,
    // Chrome lettering: blurred coverage is the height of a pillowed letter,
    // which mirrors the room. Mostly the line's own brightness, so it reads.
    lyrics: `${STUDIO}
uniform float uIri;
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
  vec3 room = studio(reflect(vec3(0., 0., -1.), N));
  float peak = max(t.r, max(t.g, t.b));
  float lum = peak / max(t.a, 1e-3);
  vec3 col = t.rgb / max(peak, 1e-3) * lum * (.72 + .4 * dot(room, vec3(.33))) + room * .16 * lum;
  float edge = clamp(length(vec2(hx, hy)) * 2., 0., 1.);
  col += film(vP.x * .006 + vP.y * .003) * edge * uIri * .3 * lum;
  float plate = H(uv, 4.);
  frag = vec4(col * t.a, clamp(max(t.a, plate * 1.7), 0., .86));
}`,
    // An indigo studio: the horizon glows behind the cover and sinks and
    // turns with the camera; the bass lifts the light on it.
    backdrop: `
vec3 backdrop(vec2 px) {
  float y = (px.y - uCenter.y) / uRes.y + uTurn.y * .5;
  float x = (px.x - uCenter.x) / uRes.x + uTurn.x * .4;
  vec3 col = y < 0.
    ? mix(vec3(.052, .028, .12), vec3(.008, .006, .032), smoothstep(0., .55, -y))
    : mix(vec3(.03, .02, .08), vec3(.005, .004, .02), smoothstep(0., .5, y));
  float sun = exp(-x * x * 5.);
  col += vec3(1., .5, .86) * exp(-abs(y) * 9.) * sun * (.07 + .2 * uBass);
  col += vec3(1., .82, .96) * exp(-abs(y) * 90.) * (.25 + .75 * sun) * (.1 + .2 * uLoud);
  if (uHasArt > .5) col += textureLod(uArt, .5 + (px - uCenter) / (max(uRes.x, uRes.y) * 1.2), 6.5).rgb * uCover * .06;
  return col;
}`,
    // Four-point stars off the hottest reflections; the highs light them.
    finish: `
float max3(vec3 c) { return max(c.r, max(c.g, c.b)); }
vec3 hot(vec2 uv) { return max(textureLod(uScene, uv, 1.).rgb - 1.05, vec3(0.)); }
vec3 finish(vec3 col, vec2 uv) {
  // Most of the frame is dark, with nothing hot in reach: skip it there.
  if (uExtra <= .001 || max3(textureLod(uScene, uv, 4.).rgb) < .1) return col;
  vec2 px = 1. / (uRes * uPx);
  vec3 st = vec3(0.);
  for (int k = 0; k < 3; k++) {
    float d = 5. + 7.5 * float(k);
    vec2 dx = vec2(px.x * d, 0.), dy = vec2(0., px.y * d);
    st += (hot(uv + dx) + hot(uv - dx) + hot(uv + dy) + hot(uv - dy)) * (.75 - .25 * float(k));
  }
  return col + st / (.35 + max3(st)) * uExtra * .8;
}`,
  },
};

export const LOOKS = { lacquer, dot, chrome };
