// GLSL for the visualizer. Coordinates: every pass works in render-target
// pixels with y pointing DOWN (px = (fragCoord.x, height - fragCoord.y)),
// matching the CPU-side simulation.

const HEADER = `#version 300 es
precision highp float;
`;

const COMMON = `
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

export const FULLSCREEN_VS = `${HEADER}
out vec2 vUv;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  vUv = p;
  gl_Position = vec4(p * 2. - 1., 0., 1.);
}`;

export const BACKGROUND_FS = `${HEADER}${COMMON}
uniform vec2 uRes;
uniform float uTime;
uniform sampler2D uArt;
uniform float uHasArt;
uniform float uBackdrop;
uniform vec3 uPal[3];
uniform float uBass, uEnergy, uTemper, uBig, uPulse, uNebula;
uniform vec2 uCenter;
uniform float uHalf;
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
  // Hard reflection horizon low on the surface, as on a glossy floor.
  col += vec3(.012, .013, .015) * smoothstep(.70, .705, uv.y) * smoothstep(1., .72, uv.y);
  col += vec3(.020, .021, .024) * exp(-r * r * 5.);

  // Ambient wash from the cover, heavily blurred via a high mip level.
  if (uHasArt > .5) {
    vec2 auv = .5 + (px - uCenter) / (max(uRes.x, uRes.y) * 1.15);
    vec3 a = textureLod(uArt, auv, 7.).rgb;
    float l = dot(a, vec3(.299, .587, .114));
    a = mix(vec3(l), a, .7);
    col += a * .11 * uBackdrop * exp(-r * 1.7) * (.85 + .35 * uBass);
  }

  // Nebula: domain-warped fbm tinted by the effect palette.
  vec2 np = q * 2.1 + vec2(uTime * .011, -uTime * .007);
  float n = fbm(np + 1.4 * fbm(np * .7 + uTime * .018));
  vec3 neb = mix(uPal[0], uPal[1], smoothstep(.35, .75, n));
  float nAmt = uNebula * (.02 + .07 * uEnergy + .16 * uBig + .04 * uTemper + .02 * uPulse);
  col += neb * nAmt * smoothstep(.38, .92, n) * (.55 + .9 * r);

  // Floor light pooling under the cover.
  vec2 fq = (px - uCenter - vec2(0., uHalf * 1.25)) / m;
  float fg = exp(-dot(fq * vec2(.85, 2.8), fq * vec2(.85, 2.8)) * 16.);
  col += uPal[2] * fg * (.02 + .12 * uBass + .14 * uBig) * uNebula;

  frag = vec4(col, 1.);
}`;

// Instanced quad sprites: stars, sparks, meteors. Velocity stretches the
// quad into a streak.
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

// Instanced spectrum bars on the squircle around the cover.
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
  vec3 c = mix(uPal[0], uPal[1], vT);
  c = mix(c, uPal[2], flash * .8);
  c *= .45 + .7 * along;
  c = mix(c, vec3(1.), flash * .3 + core * along * along * .12);
  float a = (core + glow * (1. + flash * 1.6)) * uIntensity;
  vec3 capC = mix(uPal[2], vec3(1.), .5) * cap * .9;
  frag = vec4(c * a + capC, 0.);
}`;

// Light rays and shockwaves radiating from the cover edge (additive).
export const FX_FS = `${HEADER}${COMMON}
uniform vec2 uRes;
uniform vec2 uCenter;
uniform float uHalf, uTime, uRays, uWaveCount;
uniform vec4 uWaves[6]; // x = radius past the edge (px), y = strength, z = hue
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
    col += mix(uPal[1], uPal[0], .5 + .5 * sin(ang * 2.)) * rays * fall * uRays;
  }
  for (int i = 0; i < 6; i++) {
    if (float(i) >= uWaveCount) break;
    vec4 w = uWaves[i];
    float width = 5. + w.x * .06;
    float k = exp(-pow((dpx - w.x) / width, 2.)) * w.y;
    float trail = exp(-max(w.x - dpx, 0.) / (width * 4.)) * step(dpx, w.x) * step(0., dpx) * w.y * .18;
    col += pal3(uPal[0], uPal[1], uPal[2], w.z) * (k + trail);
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
  c = mix(c, mix(vec3(.09, .095, .105), uPal[0] * .5, .35), label);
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
  // Rim light.
  float rim = exp(-abs(dpx + .6) / 1.4) * uRim;
  vec3 rimC = mix(mix(uPal[0], uPal[2], .5 + .5 * sin(atan(p.y, p.x) + uTime * .6)), vec3(1.), .45);

  // Shadow (offset down) and colored halo outside the edge.
  vec2 sp = (px - uCenter - vec2(0., uHalf * .09)) / (uHalf * 1.04);
  float sd = (sqMetric(sp) - 1.) * uHalf;
  float shadow = (1. - smoothstep(-uHalf * .05, uHalf * .42, sd)) * .62;
  float halo = exp(-max(dpx, 0.) / (uHalf * .16)) * uGlow * step(0., dpx);
  vec3 haloC = mix(uPal[0], uPal[1], .5 + .5 * p.x);

  float alpha = inside + shadow * (1. - inside);
  vec3 rgb = col * inside + rimC * rim + haloC * halo;
  frag = vec4(rgb, alpha);
}`;

// Final pass: camera punch, shockwave refraction, chromatic aberration,
// mip-chain bloom, soft tone curve, vignette, film grain.
export const COMPOSITE_FS = `${HEADER}${COMMON}
in vec2 vUv;
uniform sampler2D uScene;
uniform vec2 uRes;
uniform vec2 uCenterUv;
uniform float uHalf;
uniform float uZoom, uAberr, uBloom, uGrain, uTime, uWaveCount;
uniform vec4 uWaves[6];
out vec4 frag;
void main() {
  vec2 uv = uCenterUv + (vUv - uCenterUv) * uZoom;
  vec2 dpx = (uv - uCenterUv) * uRes;
  float d = length(dpx);
  vec2 dir = d > 0. ? dpx / d : vec2(0.);
  for (int i = 0; i < 6; i++) {
    if (float(i) >= uWaveCount) break;
    vec4 w = uWaves[i];
    float R = uHalf * 1.08 + w.x;
    float k = exp(-pow((d - R) / (10. + w.x * .05), 2.)) * w.y;
    uv -= dir * k * 7. / uRes;
  }
  vec2 ab = dir * uAberr * (d / max(uRes.x, uRes.y)) / uRes * 2.;
  vec3 col;
  col.r = texture(uScene, uv + ab).r;
  col.g = texture(uScene, uv).g;
  col.b = texture(uScene, uv - ab).b;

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
