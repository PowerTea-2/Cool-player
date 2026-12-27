// GLSL for the shared lyrics layer (see lyrics.js): glyph slots from an
// atlas, with the karaoke wipe. Every theme draws it offscreen and then
// sets the words in its own material (see looks.js).
//
// Palette slots are per band: uPal[0] lows, uPal[1] mids, uPal[2] highs.

const HEADER = `#version 300 es
precision highp float;
`;

const COMMON = `
#define LOW uPal[0]
#define MID uPal[1]
#define HIGH uPal[2]
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * .1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
`;

export const LYRIC_VS = `${HEADER}
uniform vec2 uRes;
uniform vec4 uDst;  // x, y, w, h in px (y down)
uniform vec4 uSrc;  // atlas u0, v0, u1, v1
uniform vec2 uSize; // slot size in raster px
out vec2 vUv;
out vec2 vLocal;
void main() {
  vec2 c = vec2(gl_VertexID & 1, (gl_VertexID >> 1) & 1);
  vec2 p = uDst.xy + c * uDst.zw;
  vUv = mix(uSrc.xy, uSrc.zw, c);
  vLocal = c * uSize;
  gl_Position = vec4(p.x / uRes.x * 2. - 1., 1. - p.y / uRes.y * 2., 0., 1.);
}`;

export const LYRIC_FS = `${HEADER}${COMMON}
in vec2 vUv;
in vec2 vLocal;
uniform sampler2D uAtlas;
uniform vec3 uPal[3];
uniform vec2 uSize;
uniform float uMode;
uniform float uLod, uAlpha, uCurrent, uPast, uRowH, uRowTop, uEdge, uFlash;
uniform vec4 uWipe; // per row: x (slot px) the fill has reached
uniform float uMid, uHigh, uGlintSeed;
uniform float uDots, uDotBeat;
out vec4 frag;

vec4 dots() {
  float r = uSize.y * .13;
  vec3 acc = vec3(0.);
  float a = 0.;
  for (int k = 0; k < 3; k++) {
    vec2 c = vec2(uSize.x * .5 + (float(k) - 1.) * r * 3.4, uSize.y * .5);
    float fill = clamp(uDots * 3. - float(k), 0., 1.);
    float rr = r * (.78 + .22 * fill + .2 * uDotBeat * fill);
    float d = length(vLocal - c) - rr;
    float cov = clamp(.5 - d, 0., 1.);
    float glow = exp(-max(d, 0.) / (r * .9)) * fill;
    acc += mix(vec3(.36, .38, .42), vec3(1.), fill) * cov + MID * glow * .55;
    a = max(a, cov);
  }
  return vec4(acc * uAlpha, a * uAlpha * .8);
}

void main() {
  if (uMode > .5) {
    frag = dots();
    return;
  }
  float cov = textureLod(uAtlas, vUv, uLod).r;
  float glow = textureLod(uAtlas, vUv, uLod + 2.5).r;
  float shade = textureLod(uAtlas, vUv, uLod + 4.).r;
  int row = int(clamp(floor((vLocal.y - uRowTop) / uRowH), 0., 3.));
  float wx = uWipe[row];
  float lit = uCurrent * smoothstep(wx + uEdge, wx - uEdge, vLocal.x);
  float lead = uCurrent * exp(-pow((vLocal.x - wx) / (uEdge * 2.), 2.));
  // Grey leaning to the theme's own light: lamplight, embers, silver.
  vec3 grey = vec3(.66) * mix(vec3(.98, 1., 1.06), MID / max(max(MID.r, MID.g), max(MID.b, .01)), .5);
  vec3 idle = mix(grey, mix(vec3(.52), LOW, .25), uPast);
  vec3 col = mix(idle, vec3(1.), lit);
  col = mix(col, mix(MID, vec3(1.), .5), lead * .7);
  vec3 rgb = col * cov;
  rgb += MID * glow * (lit * (.3 + 1.1 * uMid) + lead * 1.2);
  float sp = step(1. - .035 * uHigh, hash12(floor(vLocal / 2.) + uGlintSeed));
  rgb += mix(HIGH, vec3(1.), .5) * sp * cov * lit * (1. + uHigh);
  rgb *= uAlpha * (1. + uFlash * lit * .5);
  float a = max(cov * .9, clamp(shade * 2.6, 0., 1.) * .5) * uAlpha;
  frag = vec4(rgb, a);
}`;
