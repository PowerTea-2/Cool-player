// GLSL for the chrome theme: liquid metal, Y2K. The stage is one raymarched
// scene of signed distance fields, so the globules, the ferrofluid and the
// bezel melt into each other and every surface mirrors every other one.
//
// World units are CSS pixels with y up, the same space as the dot theme's
// camera: a point (x, y) of the window at depth 0 sits at
// (x - w/2, h/2 - y, 0). The cover's center is uC; the scene's SDF works
// relative to it.
//
// Everything that reflects reads env(): a procedural studio of indigo sky,
// a pink-white horizon, softboxes, a ring light behind the camera (the
// round catchlight in every globule) and twinkles that the highs light.

const HEADER = `#version 300 es
precision highp float;
`;

const COMMON = `
const float TAU = 6.2831853;
const float SQN = 4.6; // squircle exponent shared with the other themes
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * .1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
// Thin-film interference, the oil-on-water rainbow of a soap bubble.
vec3 film(float x) {
  return .5 + .5 * cos(TAU * (x * 2. + vec3(0., .33, .67)));
}
// Polynomial smooth minimum: two shapes flow into one within k.
float smin(float a, float b, float k) {
  k = max(k, .001);
  float h = max(k - abs(a - b), 0.) / k;
  return min(a, b) - h * h * k * .25;
}
`;

// The studio every chrome surface reflects. Shared by the scene, the
// droplets and the lyrics, so they all mirror the same room.
const ENV = `
uniform float uEnvRot, uHigh, uBeat, uLowE, uMidE, uTime;
float softBox(vec2 p, vec2 s) {
  vec2 q = abs(p) - s;
  return smoothstep(.05, -.02, max(q.x, q.y));
}
// The backdrop, what you see past the stage: dark aero. Near-black navy
// over a teal horizon, glowing swooshes of light that the mids brighten,
// slow bokeh, and twinkles the highs light. Kept dark so the metal glows
// against it instead of washing out.
vec3 sky(float az, float el, float y) {
  vec3 col = y > 0.
    ? mix(vec3(.012, .05, .075), vec3(.004, .008, .02), smoothstep(0., .45, y))
    : mix(vec3(.01, .04, .06), vec3(.002, .005, .012), smoothstep(0., .25, -y));
  col += vec3(.1, .55, .62) * exp(-abs(y) * 55.) * .55 + vec3(.03, .2, .26) * exp(-abs(y) * 9.) * .5;
  // A glow behind the cover that the bass pumps.
  col += vec3(.15, .75, .85) * exp(-length(vec2(az, el * 1.6)) * 3.) * (.08 + .3 * uLowE);
  // Swooshes: long curved bands of light, a bright core in a soft glow.
  for (int i = 0; i < 3; i++) {
    float fi = float(i);
    float curve = .12 + fi * .09 + (.07 + .03 * fi) * sin(az * (1.3 + fi * .55) + uTime * (.07 + fi * .03) + fi * 2.1);
    float x = (el - curve) / (.012 + .006 * fi);
    float band = exp(-x * x) * .6 + exp(-x * x * .04) * .14;
    float fade = smoothstep(1.6, .2, abs(az + .4 * sin(uTime * .05 + fi)));
    vec3 tint = i == 0 ? vec3(.2, 1., .8) : i == 1 ? vec3(.25, .55, 1.) : vec3(.6, .45, 1.);
    col += tint * band * fade * (.22 + .55 * uMidE + .15 * uBeat);
  }
  // Bokeh drifting up.
  vec2 bg = vec2(az * 5., el * 5. - uTime * .02);
  vec2 bc = floor(bg);
  float bh = hash12(bc + 17.);
  vec2 bo = vec2(hash12(bc + 3.), hash12(bc + 9.)) - .5;
  float bk = step(.82, bh) * smoothstep(.32, .26, length(fract(bg) - .5 - bo * .3));
  col += bk * mix(vec3(.1, .45, .55), vec3(.3, .25, .6), fract(bh * 7.)) * .09 * step(0., y);
  // Twinkles: the highs light them.
  vec2 sg = vec2(az, el) * 24.;
  vec2 cl = floor(sg);
  float h = hash12(cl);
  float tw = step(.972, h) * smoothstep(.24, 0., length(fract(sg) - .5)) * step(0., y);
  col += tw * (.15 + 2.2 * uHigh) * (.55 + .45 * sin(uTime * 6. + h * 40.)) * mix(vec3(.5, 1., .95), vec3(.75, .7, 1.), fract(h * 13.));
  return col;
}
// The studio behind the camera, which only reflections see: the front of
// every surface looks back into it. A bright sky down to a hard horizon,
// dark ground below, strips of light and a ring light: that split is what
// makes the metal read as chrome.
vec3 studio(vec3 d, float az, float el) {
  float y = d.y;
  vec3 col = y > 0.
    ? mix(vec3(.85, 1., 1.), vec3(.25, .55, .8), smoothstep(0., .5, y)) * (1. - .6 * smoothstep(.45, 1., y))
    : mix(vec3(.02, .04, .06), vec3(.06, .12, .18), smoothstep(.05, .7, -y));
  col += vec3(.9, 1.1, 1.15) * exp(-abs(y) * 60.);
  col += vec3(1.) * softBox(vec2(az * .45, el - 1.12), vec2(.55, .1)) * 2.2;
  col += vec3(.35, 1., .9) * softBox(vec2(az - 2.25, el - .3), vec2(.09, .42)) * 2.1;
  col += vec3(.7, .55, 1.) * softBox(vec2(az + 2.25, el - .3), vec2(.09, .42)) * 2.1;
  col += vec3(.6, 1., .4) * softBox(vec2(az - .95, el + .22), vec2(.32, .022)) * .8;
  float ac = acos(clamp(d.z, -1., 1.));
  col += vec3(1.) * smoothstep(.05, 0., abs(ac - .42)) * 1.8;
  return col;
}
vec3 env(vec3 d) {
  float c = cos(uEnvRot), s = sin(uEnvRot);
  d.xz = mat2(c, s, -s, c) * d.xz;
  float az = atan(d.x, -d.z);
  float el = asin(clamp(d.y, -1., 1.));
  vec3 col = sky(az, el, d.y);
  float back = smoothstep(-.35, .45, d.z);
  if (back > 0.) col = mix(col, studio(d, az, el), back);
  return col * (1. + uBeat * .06);
}
`;

export const FULLSCREEN_VS = `${HEADER}
out vec2 vUv;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  vUv = p;
  gl_Position = vec4(p * 2. - 1., 0., 1.);
}`;

// A rectangle of the plane at depth uZ, in rest-screen CSS px (y down).
export const PLANE_VS = `${HEADER}
uniform mat4 uPV;
uniform vec4 uRect;
uniform vec2 uStage;
uniform float uZ, uD;
out vec2 vP;
void main() {
  vec2 c = vec2(gl_VertexID & 1, (gl_VertexID >> 1) & 1);
  vP = mix(uRect.xy, uRect.zw, c);
  float k = (uD - uZ) / uD;
  gl_Position = uPV * vec4((vP.x - uStage.x * .5) * k, (uStage.y * .5 - vP.y) * k, uZ, 1.);
}`;

// The whole stage, raymarched.
//
//   cover    a domed glass pillow holding the art, in a chrome tube bezel;
//            the played arc of the bezel is anodized pink and a liquid
//            bead rides it at the playhead.
//   LOWS     globules riding two orbit rings: they swell with the bass,
//            merge and split as they pass, and kicks fling them outward.
//            A mirror floor with a grid to the horizon; each kick rolls a
//            ripple across it.
//   MIDS     ferrofluid spikes standing off the bezel, one per slice of
//            the mid spectrum, mirrored left and right.
//   HIGHS    thin-film iridescence on every chrome surface; sky twinkles.
//
// Rays are only marched inside a bounding sphere around the cover; the
// floor is a plane, hit analytically. Every hit takes one reflection
// bounce, so chrome mirrors chrome, the floor mirrors the cluster, and
// the globules mirror the cover.
export const SCENE_FS = `${HEADER}${COMMON}${ENV}
in vec2 vUv;
uniform mat4 uInvPV;
uniform vec3 uC;
uniform float uHalf, uTube, uDome, uGoo, uBound, uProg, uIri, uPulse;
uniform float uSpk[64];
uniform float uSpkOn, uSpkReach;
uniform vec4 uBlob[6];
uniform mat3 uRingA, uRingB;
uniform vec4 uRingR;   // radius A, radius B, thickness, on
uniform vec4 uBead;    // center (relative), radius
uniform float uFloorY, uFloorOn, uGrid, uGridGlow, uFlow, uFloorFx, uTrace, uCaustic, uShimmer;
uniform float uFloorSpec[32];
uniform vec4 uWaves[6];
uniform sampler2D uArt, uPrev;
uniform float uMix, uHasArt, uHadArt, uArtLod;
out vec4 frag;

// Distance to a squircle of half-size b, divided through by the metric's
// gradient so it stays close to a true distance at the corners.
float sqDist(vec2 p, float b) {
  vec2 q = abs(p) / b + 1e-4;
  float m = pow(pow(q.x, SQN) + pow(q.y, SQN), 1. / SQN);
  vec2 g = pow(q / m, vec2(SQN - 1.));
  return b * (m - 1.) / length(g);
}
// Where the bezel's center line crosses the direction d (unit).
float bezelR(vec2 d) {
  vec2 a = abs(d) + 1e-4;
  return uHalf * 1.06 / pow(pow(a.x, SQN) + pow(a.y, SQN), 1. / SQN);
}
float taper(vec3 p, vec3 a, vec3 b, float r1, float r2) {
  vec3 pa = p - a, ba = b - a;
  float h = clamp(dot(pa, ba) / dot(ba, ba), 0., 1.);
  return length(pa - ba * h) - mix(r1, r2, h);
}
// Ferrofluid: 64 spikes around the bezel, leaning a little toward the
// camera. Only the three nearest the point's angle can reach it.
float spikes(vec3 p) {
  float i0 = floor(atan(p.x, p.y) / TAU * 64.);
  float d = 1e5;
  for (int k = -1; k <= 1; k++) {
    float i = i0 + float(k);
    float a = (i + .5) / 64. * TAU;
    vec2 dir = vec2(sin(a), cos(a));
    float L = uSpk[int(mod(i + 64.5, 64.))];
    float rb = bezelR(dir);
    vec3 A = vec3(dir * (rb - uTube * .3), 0.);
    vec3 B = vec3(dir * (rb + uTube * .8 + L), L * .32);
    d = min(d, taper(p, A, B, uTube * .8, max(1.2, uTube * .1)));
  }
  return d;
}

// Distance, and material: 1 chrome, 2 the cover, 3 the playhead bead.
// The expensive parts are skipped where a cheap bound shows they can't be
// the nearest: a smooth union only changes anything within k.
vec2 mapM(vec3 p) {
  float lp = length(p);
  float ch = length(vec2(sqDist(p.xy, uHalf * 1.06), p.z)) - uTube;
  float kS = uTube * 1.25 * uGoo;
  if (uSpkOn > .5 && lp - uSpkReach < ch + kS) ch = smin(ch, spikes(p), kS);
  float bead = length(p - uBead.xyz) - uBead.w;
  ch = smin(ch, bead, uTube * .7);

  float rest = 1e5;
  if (uRingR.w > .5) {
    vec3 a = uRingA * p;
    vec3 b = uRingB * p;
    rest = min(length(vec2(length(a.xz) - uRingR.x, a.y)), length(vec2(length(b.xz) - uRingR.y, b.y))) - uRingR.z;
  }
  float bl = 1e5;
  for (int i = 0; i < 6; i++) {
    vec4 B = uBlob[i];
    if (B.w <= 0.) continue;
    bl = smin(bl, length(p - B.xyz) - B.w, uHalf * .38 * uGoo);
  }
  rest = smin(rest, bl, uHalf * .12 * uGoo);
  ch = smin(ch, rest, uHalf * .24 * uGoo);

  // The cover: a squircle slab whose front is domed.
  float slab = 1e5;
  if (lp - uHalf * 1.4 - uDome < ch) {
    float hc = uHalf * .97;
    float r2 = clamp(dot(p.xy, p.xy) / (hc * hc), 0., 1.);
    float front = uTube * .4 + uDome * (1. - r2);
    float back = -uTube * .5;
    vec2 w = vec2(sqDist(p.xy, hc), abs(p.z - (front + back) * .5) - (front - back) * .5);
    slab = min(max(w.x, w.y), 0.) + length(max(w, 0.));
  }
  float m = slab < ch ? 2. : (bead < ch + uTube * .2 ? 3. : 1.);
  return vec2(min(slab, ch), m);
}

float trace(vec3 ro, vec3 rd, float t, float tmax, int steps) {
  for (int i = 0; i < 120; i++) {
    if (i >= steps) break;
    float d = mapM(ro + rd * t - uC).x;
    if (d < .0012 * t + .15) return t;
    t += d * .8;
    if (t > tmax) break;
  }
  return -1.;
}

vec3 calcN(vec3 p, float t) {
  float e = max(.25, t * .0008);
  vec2 k = vec2(1., -1.);
  return normalize(k.xyy * mapM(p + k.xyy * e).x + k.yyx * mapM(p + k.yyx * e).x
                 + k.yxy * mapM(p + k.yxy * e).x + k.xxx * mapM(p + k.xxx * e).x);
}

float calcAO(vec3 p, vec3 n) {
  float o = 0.;
  for (int i = 1; i <= 3; i++) {
    float h = uHalf * .05 * float(i);
    o += (h - mapM(p + n * h).x) / h / float(i);
  }
  return clamp(1. - o * .35, .35, 1.);
}

vec2 sphereHit(vec3 ro, vec3 rd, vec3 c, float r) {
  vec3 oc = ro - c;
  float b = dot(oc, rd);
  float h = b * b - dot(oc, oc) + r * r;
  if (h < 0.) return vec2(-1.);
  h = sqrt(h);
  return vec2(-b - h, -b + h);
}

float floorT(vec3 ro, vec3 rd) {
  if (uFloorOn < .5 || rd.y > -1e-4) return -1.;
  float t = (uFloorY - ro.y) / rd.y;
  return t > 0. ? t : -1.;
}

// Slope of the floor's surface: a ripple per kick, plus a slow liquid
// shimmer so it never reads as glass.
vec2 ripple(vec2 xz) {
  vec2 rel = xz - uC.xz;
  float r = length(rel) + 1e-3;
  float g = 0.;
  for (int i = 0; i < 6; i++) {
    vec4 w = uWaves[i];
    if (w.y <= 0.) continue;
    float x = (r - w.x) / (uHalf * .4);
    g += -2. * x * exp(-x * x) * w.y;
  }
  vec2 sh = vec2(sin(xz.x * .012 + uTime * 1.3 + sin(xz.y * .01)), cos(xz.y * .016 - uTime * 1.1 + xz.x * .004)) * (.03 + .05 * uShimmer);
  return rel / r * g * .32 + sh;
}

// No cover: a holographic disc.
vec3 holo(vec2 q) {
  float r = length(q);
  float a = atan(q.y, q.x);
  vec3 c = film(a * .32 + r * 1.3 + uTime * .05) * (.55 + .2 * sin(r * 160.));
  c = mix(vec3(.75, .78, .86), c, smoothstep(.17, .2, r));
  c *= smoothstep(.06, .08, r);
  return c * smoothstep(1.02, .96, r);
}

vec3 coverColor(vec3 p, vec3 n, vec3 rd, vec3 refl) {
  vec2 q = p.xy / (uHalf * .97);
  // The dome is a lens: the picture swims a little under it.
  vec2 uv = vec2(q.x, -q.y) * .5 + .5 + vec2(-n.x, n.y) * .05;
  float sweep = clamp(uMix * 2.4 - length(q) * 1.3, 0., 1.);
  vec3 cur = uHasArt > .5 ? textureLod(uArt, uv, uArtLod).rgb : holo(q);
  vec3 prev = uHadArt > .5 ? textureLod(uPrev, uv, uArtLod).rgb : holo(q);
  vec3 alb = mix(prev, cur, sweep);
  float ct = clamp(dot(n, -rd), 0., 1.);
  float F = .04 + .96 * pow(1. - ct, 5.);
  vec3 col = alb * (.8 + .28 * ct) + refl * (F * .9 + .05);
  col += vec3(.8, .9, 1.) * sweep * (1. - sweep) * 2.2;
  return col;
}

vec3 chromeColor(vec3 p, vec3 n, vec3 rd, vec3 refl, float m) {
  float ct = clamp(dot(n, -rd), 0., 1.);
  float played = step(length(p.xy), uHalf * 1.24) * step(fract(atan(p.x, p.y) / TAU + 1.), uProg);
  vec3 F0 = mix(vec3(.9, .92, .97), vec3(1., .6, .88), played * .7);
  if (m > 2.5) F0 = vec3(1., .55, .85);
  vec3 F = F0 + (1. - F0) * pow(1. - ct, 5.);
  float thick = .3 + .22 * sin(dot(p, vec3(.011, .014, .009)) + uTime * .6);
  vec3 iri = film(thick + (1. - ct) * .6);
  float k = clamp(uIri * (.18 + .82 * pow(1. - ct, 1.3)), 0., 1.);
  vec3 col = refl * F * mix(vec3(1.), iri * 1.55, k);
  if (m > 2.5) col += vec3(1., .35, .75) * (.22 + .6 * uPulse);
  return col;
}

// The floor is a stage of its own, never still:
//   - the grid glides toward you, faster as the music gets busier;
//   - a polar equalizer of tiles fans out from under the cover (the whole
//     spectrum, lows at the front, mirrored left and right);
//   - each kick's ripple lights the tiles and lines it crosses;
//   - light tracers run along the grid lines, more as the highs rise;
//   - caustics swim across it with the mids, as under water.
vec3 floorShade(vec3 p, vec3 rd, vec3 n, vec3 refl, vec2 aa) {
  float ct = clamp(dot(-rd, n), 0., 1.);
  float F = .3 + .7 * pow(1. - ct, 3.);
  vec3 col = refl * F * vec3(.7, .85, .95);
  vec2 rel = p.xz - uC.xz;
  float far = length(rel) / uHalf;
  float fade = exp(-far * .1);

  vec2 g = rel / uGrid + vec2(0., uFlow) + n.xz * 2.;
  vec2 dist = abs(fract(g + .5) - .5);
  vec2 l2 = 1. - smoothstep(vec2(0.), aa * 1.2 + .012, dist);
  float line = max(l2.x, l2.y);

  // Kick ripples, lit.
  float rw = 0.;
  for (int i = 0; i < 6; i++) {
    vec4 w = uWaves[i];
    if (w.y <= 0.) continue;
    float x = (length(rel) - w.x) / (uHalf * .3);
    rw += exp(-x * x) * w.y;
  }

  vec3 gc = mix(vec3(.3, .9, 1.), vec3(.55, .5, 1.), .5 + .5 * sin(far * .25 - uTime * .6));
  col += gc * line * (.12 + .7 * uGridGlow + .9 * rw) * fade;

  if (uFloorFx > .5) {
    // Polar equalizer: each tile reads the bin for its angle and lights
    // if it lies within that bin's reach.
    vec2 cell = floor(g);
    vec2 f = fract(g) - .5;
    vec2 cc = (cell + .5 - vec2(0., uFlow)) * uGrid;
    float r = length(cc) / uGrid;
    float fb = abs(atan(cc.x, cc.y)) / 3.14159 * 31.;
    int b0 = int(fb);
    float level = mix(uFloorSpec[b0], uFloorSpec[min(b0 + 1, 31)], fract(fb));
    float r0 = uHalf * 1.25 / uGrid;
    float reach = r0 + .4 + level * 8.;
    float lit = smoothstep(reach + .3, reach - .3, r) * step(r0, r);
    float tip = lit * exp(-pow((r - reach + .5) / .7, 2.));
    float tile = smoothstep(.5, .36, max(abs(f.x), abs(f.y)));
    vec3 tc = mix(vec3(.15, 1., .8), vec3(.4, .5, 1.), clamp((r - r0) / 8., 0., 1.));
    tc = mix(tc, vec3(1., .5, .9), step(.7, level) * tip);
    col += tc * tile * (lit * (.1 + .28 * level) + tip * .55 + lit * rw * .6) * fade;

    // Tracers along the grid lines, each line its own speed.
    float ix = floor(g.x + .5);
    float hx = hash12(vec2(ix, 7.3));
    float sx = fract(g.y * .07 - uTime * (.25 + hx * .5) + hx * 13.);
    float tz = step(1. - uTrace, hx) * pow(sx, 10.) * l2.x;
    float iy = floor(g.y - uFlow + .5);
    float hy = hash12(vec2(iy, 3.1));
    float dir = hy > .5 ? 1. : -1.;
    float sy = fract(g.x * .07 * dir - uTime * (.2 + hy * .4) + hy * 7.);
    float tx = step(1. - uTrace * .7, fract(hy * 9.)) * pow(sy, 10.) * l2.y;
    col += (vec3(.4, 1., .9) * tz + vec3(.75, .6, 1.) * tx) * 2.2 * exp(-far * .07);

    // Caustics.
    vec2 q = rel / (uHalf * .8);
    float c1 = sin(q.x * 2.1 + uTime * .7 + sin(q.y * 1.7 - uTime * .5)) + sin(q.y * 2.6 - uTime * .6 + sin(q.x * 1.3 + uTime * .4));
    float c2 = sin(q.x * 3.7 - uTime * .9 + sin(q.y * 2.9 + uTime * .3)) + sin(q.y * 3.3 + uTime * .8 + sin(q.x * 2.2));
    float caus = pow(clamp(1. - abs(c1) * .5, 0., 1.), 7.) + pow(clamp(1. - abs(c2) * .5, 0., 1.), 9.) * .6;
    col += vec3(.15, .75, .8) * caus * uCaustic * exp(-far * .3);
  }

  // A soft contact shadow under the cluster.
  col *= 1. - .45 * exp(-dot(rel, rel) / (uHalf * uHalf * 4.));
  return col;
}

// One bounce: what a reflected ray sees. Shaded without a further bounce.
vec3 bounce(vec3 ro, vec3 rd) {
  vec2 s = sphereHit(ro, rd, uC, uBound);
  float to = -1.;
  if (s.y > 0.) to = trace(ro, rd, max(s.x, 0.), s.y, 48);
  float tf = floorT(ro, rd);
  if (to > 0. && (tf < 0. || to < tf)) {
    vec3 p = ro + rd * to - uC;
    float m = mapM(p).y;
    vec3 n = calcN(p, to);
    vec3 r = env(reflect(rd, n));
    if (m > 1.5 && m < 2.5) return coverColor(p, n, rd, r);
    return chromeColor(p, n, rd, r, m) * .92;
  }
  if (tf > 0.) {
    vec3 p = ro + rd * tf;
    return floorShade(p, rd, vec3(0., 1., 0.), env(reflect(rd, vec3(0., 1., 0.))), vec2(.06));
  }
  return env(rd);
}

void main() {
  vec2 ndc = vUv * 2. - 1.;
  vec4 a = uInvPV * vec4(ndc, -1., 1.);
  vec4 b = uInvPV * vec4(ndc, 1., 1.);
  vec3 ro = a.xyz / a.w;
  vec3 rd = normalize(b.xyz / b.w - ro);

  // The floor's grid footprint, taken in uniform control flow.
  float tf = floorT(ro, rd);
  vec3 pf = ro + rd * max(tf, 0.);
  vec2 aa = min(fwidth((pf.xz - uC.xz) / uGrid), vec2(.5));

  vec2 s = sphereHit(ro, rd, uC, uBound);
  float to = -1.;
  if (s.y > 0.) to = trace(ro, rd, max(s.x, 0.), s.y, 110);

  vec3 col;
  if (to > 0. && (tf < 0. || to < tf)) {
    vec3 p = ro + rd * to - uC;
    float m = mapM(p).y;
    vec3 n = calcN(p, to);
    vec3 refl = bounce(p + uC + n * (2. + to * .004), reflect(rd, n));
    if (m > 1.5 && m < 2.5) col = coverColor(p, n, rd, refl);
    else col = chromeColor(p, n, rd, refl, m) * calcAO(p, n);
  } else if (tf > 0.) {
    vec2 sl = ripple(pf.xz);
    vec3 n = normalize(vec3(-sl.x, 1., -sl.y));
    col = floorShade(pf, rd, n, bounce(pf + n, reflect(rd, n)), aa);
    float fog = 1. - exp(-tf / (uHalf * 90.));
    col = mix(col, env(normalize(vec3(rd.x, -.015, rd.z))), fog);
  } else {
    col = env(rd);
  }
  frag = vec4(col, 1.);
}`;

// Droplets, bubbles and star glints: one instanced quad each, facing the
// camera, placed in world space.
export const PARTICLE_VS = `${HEADER}
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec4 aPart; // world x, y, z, radius
layout(location = 2) in vec4 aLook; // alpha, type, spin, seed
uniform mat4 uPV;
out vec2 vQ;
out vec4 vLook;
void main() {
  vQ = aCorner * 2.;
  vLook = aLook;
  float reach = aLook.y > 1.5 ? 2.6 : 1.; // a star's rays reach past its core
  gl_Position = uPV * vec4(aPart.xyz + vec3(aCorner * 2. * aPart.w * reach, 0.), 1.);
}`;

export const PARTICLE_FS = `${HEADER}${COMMON}${ENV}
in vec2 vQ;
in vec4 vLook;
out vec4 frag;
void main() {
  float a = vLook.x;
  float r2 = dot(vQ, vQ);
  if (vLook.y < .5) {
    // A chrome droplet: a sphere, mirroring the studio.
    if (r2 > 1.) discard;
    vec3 n = vec3(vQ, sqrt(1. - r2));
    float edge = smoothstep(1., .86, r2);
    vec3 col = env(reflect(vec3(0., 0., -1.), n));
    frag = vec4(col * a * edge, a * edge);
  } else if (vLook.y < 1.5) {
    // A soap bubble: clear in the middle, a rainbow at the rim, a window
    // of light on its shoulder.
    if (r2 > 1.) discard;
    float ct = sqrt(1. - r2);
    vec3 n = vec3(vQ, ct);
    float rim = pow(1. - ct, 2.2);
    vec3 col = film(vLook.w + ct * .9 + uTime * .1) * rim * 1.3 + env(reflect(vec3(0., 0., -1.), n)) * rim * .45;
    float spot = smoothstep(.24, .06, length(vQ - vec2(-.36, .42)));
    col += spot * 1.3;
    float edge = smoothstep(1., .9, r2);
    frag = vec4(col * a * edge, clamp(rim * .5 + spot * .7, 0., 1.) * a * edge);
  } else {
    // A four-point star, added.
    float c = cos(vLook.z), s = sin(vLook.z);
    vec2 q = mat2(c, s, -s, c) * vQ;
    vec2 aq = abs(q);
    float arms = exp(-aq.y * 24.) * pow(max(0., 1. - aq.x), 2.) + exp(-aq.x * 24.) * pow(max(0., 1. - aq.y), 2.);
    float diag = (exp(-abs(q.x - q.y) * 34.) + exp(-abs(q.x + q.y) * 34.)) * max(0., 1. - length(q) * 2.2) * .5;
    float core = exp(-r2 * 60.);
    vec3 tint = mix(vec3(.72, .95, 1.), vec3(1., .66, .95), vLook.w);
    frag = vec4((tint * (arms + diag) + core * 1.6) * a, 0.);
  }
}`;

// Lyrics as chrome lettering: the shared lyrics layer renders offscreen;
// its blurred coverage is the height of a pillowed letter, and the
// letter mirrors the studio. A plate (a blurrier mip) darkens behind.
export const LYRIC_FS = `${HEADER}${COMMON}${ENV}
in vec2 vP;
uniform sampler2D uText;
uniform vec2 uStage;
uniform float uIri;
out vec4 frag;
float H(vec2 uv, float lod) { return textureLod(uText, uv, lod).a; }
void main() {
  vec2 uv = vec2(vP.x / uStage.x, 1. - vP.y / uStage.y);
  vec4 t = textureLod(uText, uv, 0.);
  vec2 e = vec2(1.5 / uStage.x, 0.);
  vec2 f = vec2(0., 1.5 / uStage.y);
  float hx = H(uv + e, 1.) - H(uv - e, 1.);
  float hy = H(uv + f, 1.) - H(uv - f, 1.);
  float bx = H(uv + e * 4., 3.) - H(uv - e * 4., 3.);
  float by = H(uv + f * 4., 3.) - H(uv - f * 4., 3.);
  vec3 n = normalize(vec3(-(hx * .8 + bx * .6), -(hy * .8 + by * 1.8), 1.));
  vec3 ch = env(reflect(vec3(0., 0., -1.), n));
  float cov = t.a;
  float peak = max(t.r, max(t.g, t.b));
  float lum = peak / max(cov, 1e-3);
  vec3 tint = t.rgb / max(peak, 1e-3);
  // Mostly the line's own brightness, so it reads; the chrome rides on
  // top as a sheen and a horizon through the strokes.
  float sheen = clamp(dot(ch, vec3(.3, .5, .2)), 0., 1.6);
  vec3 col = tint * lum * (.62 + .45 * sheen) + ch * .18 * lum;
  float edge = clamp(length(vec2(hx, hy)) * 2., 0., 1.);
  col += film(vP.x * .004 + vP.y * .002 + uTime * .1) * edge * uIri * .3 * lum;
  float plate = H(uv, 4.);
  frag = vec4(col * cov, clamp(max(cov, plate * 1.7), 0., .86));
}`;

// Kick shockwaves that refract the frame, a liquid lens on big hits, a
// chromatic split, bloom tinted like a hologram, cross-star flares off
// every hot highlight (the highs), a flash, vignette and a soft shoulder
// that keeps the cover's colors.
export const COMPOSITE_FS = `${HEADER}${COMMON}
in vec2 vUv;
uniform sampler2D uScene;
uniform vec2 uRes, uCenter; // cover in buffer px, y up
uniform vec4 uWaves[6];     // x: radius (buffer px), y: strength
uniform float uBloom, uFlash, uAberr, uStar, uHolo, uLens, uTime;
out vec4 frag;

vec3 hot(vec2 uv) {
  return max(textureLod(uScene, uv, 1.).rgb - 1.05, vec3(0.));
}

void main() {
  float scale = uRes.y / 900.;
  vec2 px = vUv * uRes;
  vec2 rel = px - uCenter;
  float r = length(rel) + 1e-3;
  vec2 dir = rel / r;
  vec2 off = vec2(0.);
  for (int i = 0; i < 6; i++) {
    vec4 w = uWaves[i];
    if (w.y <= 0.) continue;
    float x = (r - w.x) / (38. * scale);
    off += dir * (-2. * x * exp(-x * x)) * w.y * 16. * scale;
  }
  off -= rel * uLens * exp(-r * r / (uRes.y * uRes.y * .1));
  vec2 uv = (px + off) / uRes;

  vec2 ca = (uv - uCenter / uRes) * uAberr;
  vec3 col = vec3(texture(uScene, uv + ca).r, texture(uScene, uv).g, texture(uScene, uv - ca).b);

  vec3 bloom = textureLod(uScene, uv, 2.).rgb * .3 + textureLod(uScene, uv, 3.5).rgb * .35 + textureLod(uScene, uv, 5.).rgb * .5;
  bloom = max(bloom - vec3(.3), vec3(0.));
  bloom *= mix(vec3(1.), film(uv.x * .7 + uv.y * .4 + uTime * .05) * 1.4, uHolo);
  col += bloom * uBloom;

  if (uStar > .001) {
    vec3 st = vec3(0.);
    vec2 tx = 7. * scale / uRes;
    for (int k = 1; k <= 6; k++) {
      float fk = float(k);
      vec2 dx = vec2(tx.x * fk, 0.);
      vec2 dy = vec2(0., tx.y * fk);
      vec2 d1 = tx * fk * .55;
      vec2 d2 = vec2(d1.x, -d1.y);
      st += (hot(uv + dx) + hot(uv - dx) + hot(uv + dy) + hot(uv - dy)) * exp(-fk * .42);
      st += (hot(uv + d1) + hot(uv - d1) + hot(uv + d2) + hot(uv - d2)) * exp(-fk * .7) * .35;
    }
    col += st * uStar;
  }

  vec2 q = (vUv - .5) * vec2(uRes.x / uRes.y, 1.);
  col += vec3(.92, .86, 1.) * uFlash * .3 * smoothstep(1.2, 0., length(q));
  col *= mix(1., smoothstep(1.3, .3, length(q)), .45);
  col = col / (1. + max(col - .75, 0.) * .9);
  col += (hash12(gl_FragCoord.xy + fract(uTime) * 91.) - .5) / 255.;
  frag = vec4(col, 1.);
}`;
