// GLSL for the visualizer. Coordinates: every pass works in render-target
// pixels with y pointing DOWN (px = (fragCoord.x, height - fragCoord.y)),
// matching the CPU-side simulation.
//
// Palette slots are per band: uPal[0] lows, uPal[1] mids, uPal[2] highs.
// Each layer draws in its own band's color and borrows the others' only
// where another band is acting on it.

const HEADER = `#version 300 es
precision highp float;
`;

const COMMON = `
#define LOW uPal[0]
#define MID uPal[1]
#define HIGH uPal[2]
const float SQN = 4.6; // squircle exponent shared with ring.js
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * .1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3. - 2. * f);
  return mix(mix(hash12(i), hash12(i + vec2(1, 0)), u.x),
             mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), u.x), u.y);
}
float fbm(vec2 p) {
  float v = 0., a = .5;
  for (int i = 0; i < 4; i++) { v += a * vnoise(p); p = p * 2.03 + vec2(17.1, 9.2); a *= .5; }
  return v;
}
// Superellipse "radius" metric: 1.0 on the squircle edge.
float sqMetric(vec2 p) {
  vec2 a = abs(p) + 1e-5;
  return pow(pow(a.x, SQN) + pow(a.y, SQN), 1. / SQN);
}
vec3 pal3(vec3 a, vec3 b, vec3 c, float t) {
  return t < 1. ? mix(a, b, t) : mix(b, c, t - 1.);
}
`;

// Integer hash for stateless per-instance randomness.
const UHASH = `
uint pcg(uint v) {
  uint s = v * 747796405u + 2891336453u;
  uint w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}
float u01(uint v) { return float(pcg(v)) * (1. / 4294967295.); }
`;

export const FULLSCREEN_VS = `${HEADER}
out vec2 vUv;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  vUv = p;
  gl_Position = vec4(p * 2. - 1., 0., 1.);
}`;

// A screen-space rectangle (triangle strip of 4), for passes that only
// touch part of the screen.
export const RECT_VS = `${HEADER}
uniform vec2 uRes;
uniform vec4 uRect; // x0, y0, x1, y1 in px, y down
void main() {
  vec2 c = vec2(gl_VertexID & 1, (gl_VertexID >> 1) & 1);
  vec2 p = mix(uRect.xy, uRect.zw, c);
  gl_Position = vec4(p.x / uRes.x * 2. - 1., 1. - p.y / uRes.y * 2., 0., 1.);
}`;

// Lacquer backdrop and nebula. The nebula is layered like the bands:
// highs up in the sky, mids at the cover's height, lows down by the floor.
export const BACKGROUND_FS = `${HEADER}${COMMON}
uniform vec2 uRes;
uniform float uTime;
uniform sampler2D uArt;
uniform float uHasArt;
uniform float uBackdrop;
uniform vec3 uPal[3];
uniform float uBass, uEnergy, uTemper, uBig, uPulse, uNebula;
uniform vec2 uCenter;
uniform float uHalf, uFloorY;
out vec4 frag;

void main() {
  vec2 px = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  vec2 uv = px / uRes;
  float m = min(uRes.x, uRes.y);
  vec2 q = (px - uCenter) / m;
  float r = length(q);

  // Polished black lacquer: near-black, a faint cold cast, lit from above.
  vec3 col = mix(vec3(.034, .036, .041), vec3(.010, .011, .013), smoothstep(0., .9, uv.y));
  // Reflections of a window/softbox in the lacquer: one broad soft band,
  // one tight bright streak beside it, both drifting very slowly.
  float band = uv.x * .78 - uv.y * .62 + .05 * sin(uTime * .04);
  col += vec3(.040, .043, .048) * exp(-pow(band - .20, 2.) * 22.);
  col += vec3(.050, .052, .056) * exp(-pow(band - .33, 2.) * 4000.) * smoothstep(1., .15, uv.y);
  col += vec3(.012, .013, .014) * exp(-pow(band - .33, 2.) * 160.);
  col += vec3(.020, .021, .024) * exp(-r * r * 5.);

  // Ambient wash from the cover, heavily blurred via a high mip level.
  if (uHasArt > .5) {
    vec2 auv = .5 + (px - uCenter) / (max(uRes.x, uRes.y) * 1.15);
    vec3 a = textureLod(uArt, auv, 7.).rgb;
    float l = dot(a, vec3(.299, .587, .114));
    a = mix(vec3(l), a, .7);
    col += a * .11 * uBackdrop * exp(-r * 1.7) * (.85 + .35 * uBass);
  }

  vec2 np = q * 2.1 + vec2(uTime * .011, -uTime * .007);
  float n = fbm(np + 1.4 * fbm(np * .7 + uTime * .018));
  vec3 neb = mix(MID, HIGH, smoothstep(uCenter.y, uCenter.y - uHalf * 3., px.y));
  neb = mix(neb, LOW, smoothstep(uCenter.y + uHalf, uFloorY, px.y));
  float nAmt = uNebula * (.02 + .07 * uEnergy + .16 * uBig + .04 * uTemper + .02 * uPulse);
  col += neb * nAmt * smoothstep(.38, .92, n) * (.55 + .9 * r);

  // Light pooling on the floor under the cover, breathing with the bass.
  vec2 fq = (px - vec2(uCenter.x, uFloorY + uHalf * .25)) / m;
  float fg = exp(-dot(fq * vec2(.7, 2.6), fq * vec2(.7, 2.6)) * 14.);
  col += LOW * fg * (.03 + .16 * uBass + .16 * uBig) * uNebula;

  frag = vec4(col, 1.);
}`;

// Instanced quad sprites: sparks and meteors. Velocity stretches the quad
// into a streak. Hue runs 0 lows .. 1 mids .. 2 highs.
export const SPRITE_VS = `${HEADER}
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec2 iPos;
layout(location = 2) in vec2 iVel;
layout(location = 3) in vec3 iSizeBrightHue;
uniform vec2 uRes;
out vec2 vLocal;
out float vBright;
out float vHue;
out float vStretch;
void main() {
  float size = iSizeBrightHue.x;
  float speed = length(iVel);
  vec2 dir = speed > .01 ? iVel / speed : vec2(1, 0);
  vec2 perp = vec2(-dir.y, dir.x);
  float len = size + speed;
  vec2 p = iPos + dir * aCorner.x * len - dir * speed * .5 + perp * aCorner.y * size;
  vLocal = aCorner;
  vBright = iSizeBrightHue.y;
  vHue = iSizeBrightHue.z;
  vStretch = len / size;
  gl_Position = vec4(p.x / uRes.x * 2. - 1., 1. - p.y / uRes.y * 2., 0., 1.);
}`;

export const SPRITE_FS = `${HEADER}${COMMON}
in vec2 vLocal;
in float vBright;
in float vHue;
in float vStretch;
uniform vec3 uPal[3];
uniform float uWhite;
out vec4 frag;
void main() {
  // Tapered streak: bright head at +x, fading tail toward -x.
  float tail = vStretch > 1.2 ? smoothstep(-1., .7, vLocal.x) : 1.;
  float d2 = vLocal.x * vLocal.x * (vStretch > 1.2 ? .6 : 1.) + vLocal.y * vLocal.y;
  float a = exp(-d2 * 5.) * tail;
  float core = exp(-d2 * 18.);
  vec3 c = mix(pal3(uPal[0], uPal[1], uPal[2], vHue), vec3(1.), uWhite + core * .55);
  frag = vec4(c * a * vBright, 0.);
}`;

// HIGHS: sky glitter. Stateless dust: every mote's path is a function of
// its index and time, so thousands cost one instanced draw. Dense up in
// the sky, thinning toward the floor; the lows' pressure waves shove it,
// and each hat sets off glints on a fresh handful.
export const MOTE_VS = `${HEADER}${UHASH}
layout(location = 0) in vec2 aCorner;
uniform vec2 uRes, uCenter;
uniform float uHalf, uTime, uFlow, uDpr, uHigh, uGlint, uGlintSeed;
uniform vec4 uWaves[6];
uniform float uWaveCount;
out vec2 vLocal;
out float vBright;
out float vGlint;
out float vTint;
void main() {
  uint id = uint(gl_InstanceID);
  float r1 = u01(id * 4u), r2 = u01(id * 4u + 1u), r3 = u01(id * 4u + 2u), r4 = u01(id * 4u + 3u);
  float depth = .3 + .7 * r3;
  float y = pow(r2, 1.8) * .9;
  float dir = r4 < .5 ? 1. : -1.;
  vec2 p = vec2(fract(r1 + uFlow * (.003 + .011 * depth) * dir) * uRes.x, y * uRes.y);
  p += vec2(sin(uFlow * (.6 + r4) + r1 * 40.), cos(uFlow * (.45 + r3) + r2 * 30.)) * 7. * uDpr * depth;
  vec2 rel = p - uCenter;
  float d = length(rel);
  vec2 nd = rel / max(d, 1.);
  for (int i = 0; i < 6; i++) {
    if (float(i) >= uWaveCount) break;
    vec4 w = uWaves[i];
    float x = (d - (uHalf * 1.08 + w.x)) / (uHalf * .35);
    p += nd * exp(-x * x) * w.y * uHalf * .24 * depth;
  }
  float tw = .5 + .5 * sin(uTime * (1.4 + r4 * 5.) + r1 * 60.);
  vBright = (.05 + .6 * uHigh * (.35 + .65 * tw)) * depth;
  float pick = u01(id * 7u + uint(uGlintSeed) * 131071u);
  vGlint = pick < .012 ? uGlint * (.6 + .4 * r2) : 0.;
  vTint = r4;
  float size = (.8 + 1.3 * depth) * uDpr;
  float quad = vGlint > .01 ? size * (5. + 13. * vGlint) : size * 2.6;
  vLocal = aCorner * (quad / size);
  p += aCorner * quad;
  gl_Position = vec4(p.x / uRes.x * 2. - 1., 1. - p.y / uRes.y * 2., 0., 1.);
}`;

export const MOTE_FS = `${HEADER}${COMMON}
in vec2 vLocal;
in float vBright;
in float vGlint;
in float vTint;
uniform vec3 uPal[3];
out vec4 frag;
void main() {
  vec2 l = vLocal;
  float core = exp(-dot(l, l) * 1.1);
  float arms = 0.;
  if (vGlint > .01) {
    vec2 a = abs(l);
    arms = exp(-a.y * 2.4) * exp(-a.x * .24) + exp(-a.x * 2.4) * exp(-a.y * .24);
    vec2 q = abs(vec2(l.x + l.y, l.x - l.y)) * .7071;
    arms += (exp(-q.y * 3.) * exp(-q.x * .5) + exp(-q.x * 3.) * exp(-q.y * .5)) * .35;
    arms *= vGlint;
    core *= 1. + 3. * vGlint;
  }
  vec3 c = mix(HIGH, vec3(1.), .3 + .45 * vTint);
  frag = vec4(c * (core * vBright + arms * (.5 + vBright)), 0.);
}`;

// LOWS: the corona. A liquid rim hugging the cover that swells with the
// low bins (lowest at the bottom, like the spectrum ring), pumps on each
// kick, and fizzes with the highs. The spectrum ring rides its surface.
export const CORONA_FS = `${HEADER}${COMMON}
uniform vec2 uRes, uCenter;
uniform float uHalf, uTime;
uniform float uThick, uPump, uFlash, uHigh, uGain;
uniform float uLows[16];
uniform vec3 uPal[3];
out vec4 frag;
float lowAt(float b) {
  b = clamp(b, 0., 14.999);
  int i = int(b);
  return mix(uLows[i], uLows[i + 1], fract(b));
}
void main() {
  vec2 px = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  vec2 p = (px - uCenter) / uHalf;
  float m = sqMetric(p);
  if (m < .985) discard;
  vec2 cs = normalize(p + 1e-5);
  float lv = lowAt(acos(clamp(cs.y, -1., 1.)) / 3.14159 * 15.);
  float wob = fbm(cs * 1.4 + vec2(uTime * .11, -uTime * .17)) - .5;
  float R = 1. + uThick * (.45 + .8 * lv + .9 * wob) + uPump;
  float d = (m - R) * uHalf;
  float shell = smoothstep(1., 1.02, m) * (1. - smoothstep(-1.2, 1.2, d));
  float depthIn = clamp((m - 1.) / max(R - 1., 1e-3), 0., 1.);
  float caus = fbm(cs * 3.1 + vec2((m - 1.) * 9. - uTime * .5, uTime * .23));
  float ridge = pow(1. - abs(caus * 2. - 1.), 5.);
  float body = shell * (.10 + .6 * ridge * (.4 + lv)) * (.3 + .7 * depthIn * depthIn);
  float rim = exp(-abs(d) / 1.4) * (.5 + 1.4 * uFlash + .6 * lv);
  float halo = exp(-max(d, 0.) / (uHalf * .14)) * step(0., d) * (.08 + .5 * uFlash + .25 * lv);
  vec3 col = LOW * (body + halo) + mix(LOW, vec3(1.), .35) * rim;
  float fizz = step(1. - .07 * uHigh, hash12(floor(px / 2.) + floor(uTime * 24.)));
  col += mix(HIGH, vec3(1.), .4) * fizz * (exp(-abs(d) / 3.) + shell * .3) * uHigh;
  frag = vec4(col * uGain, 0.);
}`;

// MIDS: silk ribbons drifting across the cover's height. The mid spectrum
// (150 Hz at the cover, 2.5 kHz at the window edges) shapes them, snares
// pluck waves that run outward along them, and the lows' pressure waves
// shove them aside. Each ribbon twists, flaring where it turns edge-on.
export const RIBBON_VS = `${HEADER}
layout(location = 0) in vec2 aUS; // along 0..1, side -1/1
uniform vec2 uRes, uCenter;
uniform float uHalf, uTime, uMid, uDpr;
uniform float uMids[32];
uniform vec4 uPlucks[6]; // x age (s), y strength
uniform vec4 uWaves[6];
uniform float uWaveCount;
out float vV;
out float vEdgeOn;
out float vFace;
out float vSpec;
out float vFade;
out float vX;
out float vI;
const float OFFS[5] = float[5](-.66, -.27, .06, .37, .7);
float midAt(float b) {
  b = clamp(b, 0., 30.999);
  int i = int(b);
  return mix(uMids[i], uMids[i + 1], fract(b));
}
void main() {
  float fi = float(gl_InstanceID);
  float s = mod(fi, 2.) * 2. - 1.;
  float x = mix(-.03, 1.03, aUS.x) * uRes.x;
  float dx = x - uCenter.x;
  float u = dx / uHalf;
  float ax = clamp(abs(dx) / (uRes.x * .5), 0., 1.);
  float spec = midAt(ax * 31.);
  float ph = uTime * (.22 + .07 * fi) * s + fi * 1.9;
  float y = uCenter.y + uHalf * OFFS[gl_InstanceID];
  y += uHalf * (.2 * sin(u * (.42 + .05 * fi) + ph) + .26 * sin(u * .17 - ph * .7 + fi));
  y += spec * uHalf * .5 * sin(u * (1.6 + .35 * fi) - uTime * (1.8 + .4 * fi)) * s;
  float flash = 0.;
  for (int k = 0; k < 6; k++) {
    vec4 pl = uPlucks[k];
    if (pl.y <= 0.) continue;
    float dd = abs(u) - (1.1 + pl.x * 3.4);
    float env = exp(-dd * dd * 2.2) * exp(-pl.x * 1.3) * pl.y;
    y += uHalf * .38 * env * sin(dd * 6.5 + fi) * s;
    flash += env;
  }
  vec2 rel = vec2(dx, y - uCenter.y);
  float d = length(rel);
  for (int i = 0; i < 6; i++) {
    if (float(i) >= uWaveCount) break;
    vec4 w = uWaves[i];
    float q = (d - (uHalf * 1.08 + w.x)) / (uHalf * .3);
    y += (rel.y / max(d, 1.)) * exp(-q * q) * w.y * uHalf * .16;
  }
  float tw = u * (.55 + .13 * fi) + uTime * (.5 + .09 * fi) * s + fi * 2.3;
  float c = cos(tw);
  float w = uHalf * (.035 + .085 * spec + .03 * uMid);
  float hw = sign(c) * max(abs(c) * w, 1.3 * uDpr);
  vV = aUS.y;
  vEdgeOn = 1. - abs(c);
  vFace = sign(c);
  vSpec = spec + flash * .6;
  vX = ax;
  vI = fi;
  vFade = smoothstep(0., .08, aUS.x) * smoothstep(1., .92, aUS.x);
  vec2 p = vec2(x, y + aUS.y * hw);
  gl_Position = vec4(p.x / uRes.x * 2. - 1., 1. - p.y / uRes.y * 2., 0., 1.);
}`;

export const RIBBON_FS = `${HEADER}${COMMON}
in float vV;
in float vEdgeOn;
in float vFace;
in float vSpec;
in float vFade;
in float vX;
in float vI;
uniform vec3 uPal[3];
uniform vec2 uRes;
uniform float uGain;
uniform vec4 uAvoid; // lyrics column, px rect: ribbons dim behind the words
out vec4 frag;
void main() {
  float v = vV;
  float body = 1. - v * v;
  float fiber = .78 + .22 * sin(v * 15. + vX * 60. + vI * 3.);
  float rim = pow(abs(v), 5.);
  float e = vEdgeOn;
  float lum = (body * .16 * fiber + rim * .3) * (.5 + 1.9 * e * e * e);
  vec3 face = mix(mix(MID, LOW, .5), MID, vFace * .5 + .5);
  vec3 col = mix(face, mix(MID, HIGH, .6), clamp(vSpec * vSpec * .5, 0., .8));
  col = mix(col, vec3(1.), e * e * e * .25);
  vec2 px = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  vec2 dd = max(uAvoid.xy - px, px - uAvoid.zw);
  float outside = clamp(max(dd.x, dd.y) / 80. + 1., 0., 1.);
  float amp = (.35 + 1.2 * vSpec) * vFade * uGain * mix(.28, 1., outside);
  frag = vec4(col * lum * amp, 0.);
}`;

// Instanced spectrum bars on the squircle around the cover. They stand on
// the corona's surface, so the lows lift the whole ring.
export const BAR_VS = `${HEADER}
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec4 iBaseNormal; // unit squircle point, outward normal
layout(location = 2) in float iT;          // 0 = lowest frequency .. 1 = highest
layout(location = 3) in vec3 iHeightPeakFlash;
uniform vec2 uRes;
uniform vec2 uCenter;
uniform float uHalf, uGap, uWidth, uGlow, uDir, uMaxLen;
out vec2 vLocal;
out vec3 vHPF;
out float vT;
void main() {
  vec2 base = iBaseNormal.xy;
  vec2 nrm = iBaseNormal.zw;
  vec2 root = uCenter + base * uHalf + nrm * (uDir > 0. ? uGap : uGap + uMaxLen);
  vec2 n = nrm * uDir;
  vec2 perp = vec2(-n.y, n.x);
  float h = iHeightPeakFlash.x;
  float pk = iHeightPeakFlash.y;
  float halfW = uWidth * .5 + uGlow;
  float y0 = -halfW;
  float y1 = max(h, pk) + halfW;
  float y = mix(y0, y1, aCorner.y * .5 + .5);
  float x = aCorner.x * halfW;
  vLocal = vec2(x, y);
  vHPF = iHeightPeakFlash;
  vT = iT;
  vec2 p = root + perp * x + n * y;
  gl_Position = vec4(p.x / uRes.x * 2. - 1., 1. - p.y / uRes.y * 2., 0., 1.);
}`;

export const BAR_FS = `${HEADER}${COMMON}
in vec2 vLocal;
in vec3 vHPF;
in float vT;
uniform vec3 uPal[3];
uniform float uWidth, uGlow, uIntensity;
out vec4 frag;
void main() {
  float h = vHPF.x, pk = vHPF.y, flash = vHPF.z;
  float r = uWidth * .5;
  vec2 q = vLocal - vec2(0., clamp(vLocal.y, 0., h));
  float d = length(q) - r;
  float core = clamp(.5 - d, 0., 1.);
  float glow = exp(-max(d, 0.) / max(uGlow, 1.) * 2.8) * .30;
  float dc = length(vLocal - vec2(0., pk + r * 2.2)) - r * .85;
  float cap = clamp(.5 - dc, 0., 1.) * step(2., pk);
  float along = clamp(vLocal.y / max(h, 1.), 0., 1.);
  // Each stretch of the ring wears its band's color.
  vec3 band = mix(LOW, MID, smoothstep(.2, .32, vT));
  band = mix(band, HIGH, smoothstep(.66, .78, vT));
  vec3 c = band * (.45 + .7 * along);
  c = mix(c, vec3(1.), flash * .35 + core * along * along * .12);
  float a = (core + glow * (1. + flash * 1.6)) * uIntensity;
  vec3 capC = mix(band, vec3(1.), .55) * cap * .9;
  frag = vec4(c * a + capC, 0.);
}`;

// Light rays from the cover edge (mids) and the lows' pressure-wave rings.
export const FX_FS = `${HEADER}${COMMON}
uniform vec2 uRes;
uniform vec2 uCenter;
uniform float uHalf, uTime, uRays, uWaveCount;
uniform vec4 uWaves[6]; // x = radius past the edge (px), y = strength
uniform vec3 uPal[3];
out vec4 frag;
void main() {
  vec2 px = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  vec2 p = (px - uCenter) / uHalf;
  float dpx = (sqMetric(p) - 1.) * uHalf;
  vec3 col = vec3(0.);
  if (dpx > 0.) {
    float ang = atan(p.y, p.x);
    float rays = (.5 + .5 * sin(ang * 22. + uTime * .35)) * (.5 + .5 * sin(ang * 9. - uTime * .23 + 1.3));
    rays = pow(rays, 2.2) + .15 * vnoise(vec2(ang * 6., uTime * .2));
    float fall = exp(-dpx / (uHalf * 1.1));
    col += mix(MID, HIGH, .5 + .5 * sin(ang * 2.)) * rays * fall * uRays;
  }
  for (int i = 0; i < 6; i++) {
    if (float(i) >= uWaveCount) break;
    vec4 w = uWaves[i];
    float width = 3. + w.x * .025;
    float reach = exp(-w.x / (uHalf * 1.6));
    float k = exp(-pow((dpx - w.x) / width, 2.)) * w.y * .55 * reach;
    float trail = exp(-max(w.x - dpx, 0.) / (width * 6.)) * step(dpx, w.x) * step(0., dpx) * w.y * .08 * reach;
    col += mix(LOW, vec3(1.), .2) * (k + trail);
  }
  frag = vec4(col, 0.);
}`;

// The cover itself: squircle mask, RGB split, zoom blur, polished sheen,
// rim light, drop shadow and colored halo. Premultiplied output.
export const ART_FS = `${HEADER}${COMMON}
uniform vec2 uRes;
uniform vec2 uCenter;
uniform float uHalf;
uniform vec2 uTilt;
uniform float uAberr;    // px
uniform float uZoomBlur; // 0..1
uniform sampler2D uTex;
uniform sampler2D uTexPrev;
uniform float uMix;      // crossfade prev -> current
uniform float uHasArt, uHadArt;
uniform vec3 uPal[3];
uniform float uRim, uGlow, uTime;
out vec4 frag;

vec3 placeholder(vec2 p) {
  float l = length(p);
  float grooves = .5 + .5 * sin(l * 70.);
  float ang = atan(p.y, p.x);
  vec3 c = vec3(.05, .053, .06) + grooves * .014;
  c += vec3(.06) * pow(max(0., cos(ang * 2. - uTime * .4)), 8.) * smoothstep(.95, .3, l);
  float label = smoothstep(.31, .30, l);
  c = mix(c, mix(vec3(.09, .095, .105), MID * .5, .35), label);
  c = mix(c, vec3(.07), smoothstep(.045, .04, l));
  return c;
}

vec3 sampleArt(sampler2D t, vec2 uv, vec2 dir, float ab, float zb) {
  vec3 acc = vec3(0.);
  const int N = 7;
  for (int i = 0; i < N; i++) {
    float k = 1. - zb * float(i) / float(N) * .09;
    vec2 u = .5 + (uv - .5) * k;
    acc.r += texture(t, u + dir * ab).r;
    acc.g += texture(t, u).g;
    acc.b += texture(t, u - dir * ab).b;
  }
  return acc / float(N);
}

void main() {
  vec2 px = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  vec2 p = (px - uCenter) / uHalf;
  // Fake perspective from the pointer tilt.
  vec2 pp = p / (1. + dot(p, uTilt) * .07);
  float dpx = (sqMetric(pp) - 1.) * uHalf;
  float inside = clamp(.5 - dpx, 0., 1.);

  vec3 col = vec3(0.);
  if (inside > 0.) {
    vec2 uv = pp * .5 + .5 + uTilt * .012;
    vec2 dir = normalize(pp + 1e-4);
    float ab = uAberr / (uHalf * 2.);
    vec3 cur = uHasArt > .5 ? sampleArt(uTex, uv, dir, ab, uZoomBlur) : placeholder(pp);
    vec3 prev = uHadArt > .5 ? sampleArt(uTexPrev, uv, dir, ab, uZoomBlur) : placeholder(pp);
    col = mix(prev, cur, uMix);
    // Inner edge shading and polished-glass sheen.
    col *= 1. - .28 * smoothstep(-uHalf * .14, 0., dpx);
    float sheen = exp(-pow(dot(pp, normalize(vec2(-1., -1.35))) - .35 + uTilt.x * .5 - uTilt.y * .3, 2.) * 5.);
    col += vec3(.10) * sheen;
  }
  // Rim light: the highs' sparkle runs around the edge.
  float rim = exp(-abs(dpx + .6) / 1.4) * uRim;
  vec3 rimC = mix(mix(MID, HIGH, .5 + .5 * sin(atan(p.y, p.x) + uTime * .6)), vec3(1.), .45);

  // Shadow (offset down) and the lows' glow outside the edge.
  vec2 sp = (px - uCenter - vec2(0., uHalf * .09)) / (uHalf * 1.04);
  float sd = (sqMetric(sp) - 1.) * uHalf;
  float shadow = (1. - smoothstep(-uHalf * .05, uHalf * .42, sd)) * .62;
  float halo = exp(-max(dpx, 0.) / (uHalf * .16)) * uGlow * step(0., dpx);
  vec3 haloC = mix(LOW, MID, .3 + .3 * p.x);

  float alpha = inside + shadow * (1. - inside);
  vec3 rgb = col * inside + rimC * rim + haloC * halo;
  frag = vec4(rgb, alpha);
}`;

// Lyrics: one quad per line, drawn from a glyph atlas (coverage in R).
// Lines away from the sung one sample a blurrier mip (focus pull); the
// sung line fills word by word with a hot edge in the mids' color, glows
// with the vocals, glints with the highs, and drops a soft shadow so it
// reads over everything behind it. Mode 1 draws the interlude dots.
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
  vec3 idle = mix(vec3(.64, .66, .71), mix(vec3(.52), LOW, .25), uPast);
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

// Final pass: camera punch, shockwave refraction, chromatic aberration,
// the LOWS' floor, mip-chain bloom, soft tone curve, vignette, grain.
//
// The floor is polished black liquid below the ring: it mirrors the stage
// (glossier further down), each kick's pressure wave crosses it as an
// elliptical ripple that bends the reflection and catches light, and the
// bass presses a dip into it under the cover.
//
// Inside uCalm (the lyrics column) refraction and color split are mostly
// held back, so the words stay readable while everything around them moves.
export const COMPOSITE_FS = `${HEADER}${COMMON}
in vec2 vUv;
uniform sampler2D uScene;
uniform vec2 uRes;
uniform vec2 uCenterUv;
uniform float uHalf;
uniform float uZoom, uAberr, uBloom, uGrain, uTime, uWaveCount;
uniform vec4 uWaves[6];
uniform vec3 uPal[3];
uniform float uFloorY, uFloorAmt, uWell;
uniform vec4 uCalm; // px rect, y down
out vec4 frag;

vec3 floorLight(vec2 px, vec2 cpx) {
  float below = px.y - uFloorY;
  if (below <= 0. || uFloorAmt <= 0.) return vec3(0.);
  // Rings on a surface seen at a grazing angle: squash them vertically.
  vec2 q = vec2(px.x - cpx.x, (px.y - uFloorY - uHalf * .2) / .22);
  float e = length(q);
  vec2 qd = q / max(e, 1.);
  float slope = 0., crest = 0.;
  for (int i = 0; i < 6; i++) {
    if (float(i) >= uWaveCount) break;
    vec4 w = uWaves[i];
    float R = uHalf * 1.08 + w.x;
    float x = (e - R) / (12. + w.x * .06);
    float h = exp(-x * x) * w.y;
    slope += -2. * x * h;
    crest += h;
  }
  float well = uWell * exp(-e * e / (uHalf * uHalf * 5.));
  vec2 off = vec2(qd.x, qd.y * .22) * (slope * 9. + well * 22.);
  float fres = exp(-below / (uRes.y * .2));
  vec2 mirror = vec2(px.x + off.x, uFloorY - below * .92 + off.y);
  float lod = 1.2 + below / uRes.y * 10.;
  vec3 refl = textureLod(uScene, vec2(mirror.x / uRes.x, 1. - mirror.y / uRes.y), lod).rgb;
  vec3 col = refl * (.34 * fres + .04) * uFloorAmt;
  // Ripple crests catch the light; the surface edge has a fine sheen.
  col += mix(LOW, vec3(1.), .25) * (crest * .16 + max(slope, 0.) * .05) * (.35 + .65 * fres) * uFloorAmt;
  col += LOW * well * .05 * fres;
  col += mix(LOW, vec3(1.), .5) * exp(-below / 1.5) * .05 * uFloorAmt * smoothstep(uRes.x * .55, 0., abs(px.x - cpx.x));
  return col;
}

void main() {
  vec2 px = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  vec2 cd = max(uCalm.xy - px, px - uCalm.zw);
  float calm = 1. - .8 * clamp(1. - max(cd.x, cd.y) / 60., 0., 1.);

  vec2 uv = uCenterUv + (vUv - uCenterUv) * uZoom;
  vec2 dpx = (uv - uCenterUv) * uRes;
  float d = length(dpx);
  vec2 dir = d > 0. ? dpx / d : vec2(0.);
  for (int i = 0; i < 6; i++) {
    if (float(i) >= uWaveCount) break;
    vec4 w = uWaves[i];
    float R = uHalf * 1.08 + w.x;
    float k = exp(-pow((d - R) / (10. + w.x * .05), 2.)) * w.y;
    uv -= dir * k * 7. * calm / uRes;
  }
  vec2 ab = dir * uAberr * calm * (d / max(uRes.x, uRes.y)) / uRes * 2.;
  vec3 col;
  col.r = texture(uScene, uv + ab).r;
  col.g = texture(uScene, uv).g;
  col.b = texture(uScene, uv - ab).b;

  // Below the floor line the lacquer takes over from the sky.
  float onFloor = smoothstep(uFloorY, uFloorY + 3., px.y) * min(1., uFloorAmt);
  col *= 1. - .55 * onFloor;
  col += floorLight(px, vec2(uCenterUv.x * uRes.x, (1. - uCenterUv.y) * uRes.y));

  vec3 bloom = textureLod(uScene, uv, 2.).rgb * .30
             + textureLod(uScene, uv, 3.5).rgb * .32
             + textureLod(uScene, uv, 5.).rgb * .42
             + textureLod(uScene, uv, 6.5).rgb * .30;
  col += max(bloom - vec3(.11), vec3(0.)) * uBloom;

  col = 1. - exp(-col * 1.12); // soft shoulder, near-linear in the darks

  vec2 vq = (vUv - .5) * vec2(uRes.x / uRes.y, 1.);
  col *= mix(1., smoothstep(1.2, .3, length(vq)), .5);

  vec2 fp = gl_FragCoord.xy + fract(uTime * 7.31) * 113.;
  col += (hash12(fp) - .5) * uGrain;
  frag = vec4(col, 1.);
}`;
