// GLSL for the stage every theme shares. Every layer is a plane of round
// or square lights placed in 3D; the lights of the far panel, the
// equalizer, the cover and its rings are instanced so each can rise off
// its plane toward the camera.
//
// Plane coordinates are "rest-screen" CSS pixels (y down): where a point
// lands on screen when the camera is at rest. PLANE_VS scales each plane
// by its depth so that holds, which keeps every layout number in plain
// screen terms while the camera swings the planes apart.
//
// Where things sit and how they move is here, and is the same in every
// theme. What they are made of comes from the theme's look (looks.js),
// which dress() writes into the marked places: constants and a material
// for the lights, the lyrics' lettering, the backdrop and the finish.
//
// Colour is by band: uTone holds the lows', mids' and highs' light, and
// uAccent marks peaks, the beat and the playhead.

import { EDGE } from "./edges.js";
import { HAND } from "./hand.js";

export const HEADER = `#version 300 es
precision highp float;
//@consts
`;

/** Fills a shader's marked places with a theme's look. */
export const dress = (src, look) =>
  src.replace(/\/\/@(\w+)/g, (_, part) => look.glsl[part] ?? "");

// Shared by vertex and fragment shaders.
export const DOT_COMMON = `
uniform vec3 uTone[3];
uniform vec3 uAccent;
// A light of this tone at brightness v; it whitens as it's driven hard.
vec3 lit(vec3 tone, float v) {
  return mix(tone, vec3(1.), .7 * smoothstep(.8, 1.6, v)) * v;
}
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * .1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
// Superellipse "radius": 1.0 on the cover's squircle edge.
float sqMetric(vec2 p) {
  vec2 a = abs(p) + 1e-5;
  return pow(pow(a.x, 4.6) + pow(a.y, 4.6), 1. / 4.6);
}
`;

// Fragment shaders only: derivatives.
export const DOT = `${DOT_COMMON}
// One fragment's footprint in plane units, for antialiasing at any depth.
float aaWidth(vec2 p) {
  vec2 w = fwidth(p);
  return max(w.x, w.y) * .75;
}
// Coverage of a round LED of radius r centered at c.
float led(vec2 p, vec2 c, float r, float aa) {
  return smoothstep(r + aa, r - aa, length(p - c));
}
`;

export const PLANE_VS = `${HEADER}
uniform mat4 uPV;
uniform vec4 uRect;    // rest-screen x0, y0, x1, y1
uniform vec2 uStage;   // stage size, CSS px
uniform float uZ;      // depth: negative is farther
uniform float uD;      // camera distance at rest
out vec2 vP;
void main() {
  vec2 c = vec2(gl_VertexID & 1, (gl_VertexID >> 1) & 1);
  vP = mix(uRect.xy, uRect.zw, c);
  float k = (uD - uZ) / uD;
  gl_Position = uPV * vec4((vP.x - uStage.x * .5) * k, (uStage.y * .5 - vP.y) * k, uZ, 1.);
}`;

// Dots that stand off their plane: one instanced quad per LED. The vertex
// shader decides where the dot sits, how big and bright it is, and how far
// it rises toward the camera; lit dots rise, so a ripple or a bar is a
// ridge in depth that the camera's swing reveals. The lift is along the
// plane's normal in world space, so a raised dot drifts outward and grows
// as perspective has it.
export const DOT_VS = `
uniform mat4 uPV;
uniform vec2 uStage;
uniform float uZ, uD;
uniform float uEcho;    // 0: the dot itself; above: how far down its light column
uniform float uScan;    // SCAN: where the refresh is on its way down, 0..1
out vec2 vQ;    // offset from the dot's centre, rest px, in its own frame
out vec3 vCol;
out float vRad;
flat out vec2 vUp;
vec2 up = vec2(0., -1.); // which way the dot's top points; squares show it
// Collapses the quad outside the clip volume: nothing is drawn.
void hide() {
  vUp = up;
  vQ = vec2(0.);
  vRad = 0.;
  vCol = vec3(0.);
  gl_Position = vec4(2., 2., 2., 1.);
}
// This vertex's corner of a dot at rest-screen c, raised h toward the camera.
// Drawn again with uEcho set, a dot that stands clear of its panel becomes
// a smaller, dimmer bead on the way back down: a column of light.
void place(vec2 c, float rad, float h, vec3 col) {
  rad *= SWELL;
  // Too small to see, and dividing by it in the material would overflow.
  if (rad < .2) {
    hide();
    return;
  }
  if (uEcho > 0.) {
    if (h < rad * 2.5) {
      hide();
      return;
    }
    h *= 1. - uEcho;
    rad *= .62 - .2 * uEcho;
    col *= STEM * (1. - .6 * uEcho);
  }
  // A matrix is lit a row at a time: each is brightest as the refresh
  // reaches it and fades until it comes round again.
  if (SCAN > .5) {
    float since = fract(uScan - c.y / uStage.y);
    col *= .82 + .4 * exp(-since * 7.) + .5 * exp(-since * 90.);
  }
  vec2 corner = vec2(gl_VertexID & 1, (gl_VertexID >> 1) & 1) * 2. - 1.;
  vQ = corner * (rad + 1.5);
  vRad = rad;
  vCol = col;
  vUp = up;
  vec2 p = c + vQ.x * vec2(-up.y, up.x) - vQ.y * up;
  float k = (uD - uZ) / uD;
  gl_Position = uPV * vec4((p.x - uStage.x * .5) * k, (uStage.y * .5 - p.y) * k, uZ + h, 1.);
}
`;

// Every instanced dot, in the theme's material. The colour is
// premultiplied: alpha 0 adds light, alpha 1 is solid.
export const DOTS_FS = `${HEADER}${DOT}
in vec2 vQ;
in vec3 vCol;
in float vRad;
flat in vec2 vUp;
out vec4 frag;
//@material
void main() {
  if (vRad <= 0.) discard;
  // q: across the dot in its own frame. n: the same, turned to the screen's.
  vec2 q = vQ / vRad;
  vec2 n = q.x * vec2(-vUp.y, vUp.x) - q.y * vUp;
  frag = material(q, n, aaWidth(vQ) / vRad, vCol);
}`;

const CLOCK_CELL = `
// 5x7 digits, one row per entry, bit 4 = leftmost column.
const int FONT[70] = int[70](
  14, 17, 19, 21, 25, 17, 14,   4, 12, 4, 4, 4, 4, 14,
  14, 17, 1, 2, 4, 8, 31,       31, 2, 4, 2, 1, 17, 14,
  2, 6, 10, 18, 31, 2, 2,       31, 16, 30, 1, 1, 17, 14,
  6, 8, 16, 30, 17, 17, 14,     31, 1, 2, 4, 8, 8, 8,
  14, 17, 17, 14, 17, 17, 14,   14, 17, 17, 15, 1, 2, 12);

// Clock cell (white, red) at q from its top-left: "00 : 00", 25 x 7 cells.
vec2 clockCell(ivec2 q) {
  if (q.y < 0 || q.y > 6 || q.x < 0 || q.x > 24) return vec2(0.);
  if (q.x == 12) return vec2(0., (q.y == 2 || q.y == 4) ? 1. : 0.);
  if (q.x == 5 || q.x == 11 || q.x == 13 || q.x == 19) return vec2(0.);
  int slot = q.x < 12 ? q.x / 6 : 2 + (q.x - 14) / 6;
  int col = q.x < 12 ? q.x % 6 : (q.x - 14) % 6;
  int d = uDigits[slot];
  if (d < 0) return vec2(0.);
  return vec2(float((FONT[d * 7 + q.y] >> (4 - col)) & 1), 0.);
}
`;

// Far backdrop (LOWS): off LEDs everywhere, a ripple per kick, the bass
// mound around the cover, and a dot-matrix clock whose colon is the beat.
// A ripple is a swell: its crest rises toward the camera with a shallow
// trough behind it, as on water.
export const FIELD_VS = `${HEADER}${DOT_COMMON}${DOT_VS}
uniform ivec2 uCell0;   // first cell drawn
uniform int uCols;      // cells per row drawn
uniform vec2 uCenter;
uniform float uPitch, uHalf, uTime, uBass, uLift;
uniform vec4 uWaves[6]; // x: radius (px), y: strength
uniform float uWaveCount;
uniform ivec4 uDigits;  // m, m, s, s; -1 leaves the slot dark
uniform vec2 uClockAt;  // the clock's top-left cell
uniform float uClock, uColon;
uniform vec4 uAvoid;    // lyrics column
// The last moments of the spectrum: 64 bands across, time down, written as
// a ring. It rolls outward from the cover, lows at the foot of the circle
// and highs at the crown, the same on both sides.
uniform sampler2D uHistory;
uniform float uHead;     // the newest row, 0..1
uniform float uEchoGain; // 0 turns it off
uniform float uEchoFrom, uEchoReach; // radius it starts at, and how far it runs

${HAND}
${CLOCK_CELL}
void main() {
  ivec2 icell = uCell0 + ivec2(gl_InstanceID % uCols, gl_InstanceID / uCols);
  vec2 cell = vec2(icell);
  vec2 c = (cell + .5) * uPitch;
  float r = length(c - uCenter);
  float v = .05;
  float lift = 0.;
  for (int i = 0; i < 6; i++) {
    if (float(i) >= uWaveCount) break;
    vec4 w = uWaves[i];
    float at = (floor(w.x / uPitch) + .5) * uPitch; // on from cell to cell
    float x = (r - at) / (uPitch * 1.4);
    float xl = (r - at) / (uPitch * 3.6);
    float back = xl + 1.9;
    float swell = exp(-xl * xl) - .4 * exp(-back * back);
    v += (exp(-x * x) + max(swell, 0.) * .22) * w.y;
    lift += swell * w.y;
  }
  float mound = uBass * .45 * exp(-r * r / (uHalf * uHalf * 10.));
  v += mound;
  lift += mound * 1.3;
  float age = (r - uEchoFrom) / uEchoReach;
  if (uEchoGain > 0. && age > 0. && age < .96) {
    vec2 d = c - uCenter;
    float band = abs(atan(d.x, d.y)) / 3.1415927;
    float e = textureLod(uHistory, vec2((band * 63. + .5) / 64., uHead - age), 0.).r;
    e = e * e * uEchoGain * smoothstep(0., .06, age) * pow(1. - age, 1.4);
    v += e * .42;
    lift += e * .5;
  }
  // The pointer writes on the panel: lights it has passed go out one step at
  // a time, those drawn with the button down in red. A click runs outward.
  vec2 ink = drawn(c, 1.5 * uPitch / uReach);
  float ring_ = max(tapWaves(c).x, 0.);
  float by = ink.x * .8 + byHand(c, .5) * (.22 + .3 * uHand.w) + ring_ * .8;
  v += by * (1. - .6 * step(.12, ink.y));
  lift += by * .55;
  // A light has so many levels and nothing between them.
  v = .05 + floor((v - .05) * 14. + .5) / 14.;
  // Rare blinks, like a panel that's switched on.
  float blink = step(.9975, hash12(cell + floor(uTime * 1.5) * 17.)) * .22;
  v += blink;
  lift += blink * .8;
  vec2 ck = clockCell(icell - ivec2(uClockAt));
  v += ck.x * uClock;
  lift += (ck.x * uClock + ck.y * uColon) * .45;
  float red = ck.y * uColon + floor(ink.y * 6. + .5) / 6. * .8;
  vec2 cd = max(uAvoid.xy - c, c - uAvoid.zw);
  float calm = mix(.3, 1., clamp(max(cd.x, cd.y) / 90., 0., 1.));
  v *= calm;
  float rad = uPitch * min(REST + .13 * clamp(v, 0., 1.4) + .12 * red, FULL);
  place(c, rad, uLift * lift * calm, lit(uTone[0], min(v, 1.5)) + uAccent * red * 1.5);
}`;

// The clock alone, for scenes whose far panel isn't made of lights.
export const CLOCK_VS = `${HEADER}${DOT_COMMON}${DOT_VS}
uniform float uPitch, uLift, uClock, uColon;
uniform ivec4 uDigits;
uniform vec2 uClockAt;
${CLOCK_CELL}
void main() {
  ivec2 q = ivec2(gl_InstanceID % 25, gl_InstanceID / 25);
  vec2 ck = clockCell(q);
  if (ck.x + ck.y <= 0. || uClock <= 0.) {
    hide();
    return;
  }
  vec2 on = ck * vec2(uClock, uColon);
  place((uClockAt + vec2(q) + .5) * uPitch, uPitch * .3, uLift * (on.x + on.y), lit(uTone[0], on.x) + uAccent * on.y);
}`;

// MIDS: a mirrored dot-matrix equalizer either side of the cover. Columns
// read the 32 mid bins from the cover outward; peaks hold in red; a mid hit
// sweeps a pluck outward along the horizon. Lit columns stand forward of
// the panel by their level, the red peaks float ahead of them, and the
// reflection below the horizon follows at the same depth.
export const EQ_VS = `${HEADER}${DOT_COMMON}${DOT_VS}
uniform vec2 uCenter;   // horizon center
uniform float uPitch, uRows, uSpan, uLift;
uniform float uInner;   // the columns start this far out from the center
uniform int uCols;      // columns per side
uniform int uStart;     // first column's cell, counted from the center
${HAND}
uniform float uMids[32];
uniform float uPeaks[32];
uniform float uGlow[32];  // where the lit rows have only just gone out
uniform vec4 uPlucks[4]; // x: radius (px), y: strength
uniform vec4 uAvoid;

void main() {
  int rows = int(uRows);
  int perCol = rows * 2;
  int perSide = uCols * perCol;
  int side = gl_InstanceID / perSide;
  int rem = gl_InstanceID - side * perSide;
  int col = rem / perCol;
  int ry = rem - col * perCol;
  float off = (float(uStart + col) + .5) * uPitch;
  float dx = off - uInner;
  if (dx < 0.) {
    hide();
    return;
  }
  // Row 0 is the first above the horizon; below it is the reflection.
  bool above = ry < rows;
  float row = float(above ? ry : ry - rows);
  vec2 c = uCenter + vec2(side == 0 ? off : -off, (above ? -1. : 1.) * (row + .5) * uPitch);
  float u = dx / uSpan;
  float f = clamp(u, 0., 1.) * 31.;
  int i0 = int(f);
  int i1 = min(31, i0 + 1);
  float edge = smoothstep(1.3, .96, u);
  float level = mix(uMids[i0], uMids[i1], fract(f)) * edge;
  float peak = mix(uPeaks[i0], uPeaks[i1], fract(f)) * edge;
  float n = level * uRows;
  float on = step(row + .5, n);
  float cap = on * step(n - 1., row);
  // What is left of a light that went out: less the longer ago it was.
  float after = (1. - on) * step(row + .5, mix(uGlow[i0], uGlow[i1], fract(f)) * edge * uRows) * exp(-(row + .5 - n) * .55) * .5;
  float pk = (1. - on) * step(abs(row - floor(peak * uRows)), .5) * step(.05, peak);
  float pl = 0.;
  for (int k = 0; k < 4; k++) {
    float x = (dx - uPlucks[k].x) / (uPitch * 2.5);
    pl += exp(-x * x) * uPlucks[k].y * (1. - row / uRows);
  }
  // Under the pointer the panel swells toward it.
  float by = byHand(c, .42) * (.6 + .5 * uHand.w);
  float mirror = above ? 1. : MIRROR;
  float v = (.045 + by * .3 + on * (.5 + .5 * cap) + after + pl * .8) * mirror;
  float red = pk * mirror;
  vec2 cd = max(uAvoid.xy - c, c - uAvoid.zw);
  float calm = mix(.25, 1., clamp(max(cd.x, cd.y) / 70., 0., 1.));
  float rad = uPitch * min(REST + .17 * on + .1 * after + .07 * cap + .12 * min(pl, 1.) + .1 * pk, FULL);
  float h = on * (.3 + .7 * level) + cap * .12 + pk * (.4 + .6 * peak) + min(pl, 1.) * .55 + by * .8;
  place(c, rad, uLift * h * calm, (lit(mix(uTone[1], uTone[2], .6 * row / uRows), v) + uAccent * red * 1.4) * calm);
}`;

// The cover's backing: an opaque squircle, so the planes behind don't show
// through the halftone's gaps.
export const COVER_BACK_FS = `${HEADER}${DOT}
in vec2 vP;
uniform vec2 uCenter;
uniform float uHalf;
uniform float uHalo;  // light spilling from behind the cover
out vec4 frag;
void main() {
  float aa = aaWidth(vP) / uHalf;
  float body = sqMetric((vP - uCenter) / uHalf);
  float solid = smoothstep(1. + aa + .02, 1. - aa - .02, body);
  float edge = max(body - 1., 0.);
  float halo = (exp(-edge * 16.) * .5 + exp(-edge * 4.5) * .5) * smoothstep(.95, .3, edge) * uHalo;
  frag = vec4(lit(uTone[0], halo) * (1. - solid), solid);
}`;

// The cover as a halftone relief: dot area follows brightness and so does
// height, so the picture stands off its backing like a pressed print. A
// new cover is written in row by row, from the top.
export const COVER_VS = `${HEADER}${DOT_COMMON}${DOT_VS}
uniform vec2 uCenter;
uniform float uHalf, uPitch, uLift;
uniform int uN;          // cells either side of the center
uniform sampler2D uArt, uPrev;
uniform float uMix, uHasArt, uHadArt;
uniform float uFlash;
${HAND}
uniform float uSheen;    // where the band of reflected light lies, -1..1 across

float lum(vec3 c) { return dot(c, vec3(.299, .587, .114)); }
// Without a cover: grooves, like a record.
float groove(vec2 q) {
  float r = length(q);
  return (.18 + .22 * (.5 + .5 * sin(r * 46.))) * smoothstep(1.05, .35, r) + .5 * smoothstep(.17, .15, r);
}

void main() {
  int side = uN * 2;
  vec2 cell = vec2(gl_InstanceID % side - uN, gl_InstanceID / side - uN);
  vec2 cc = (cell + .5) * uPitch;
  vec2 q = cc / uHalf;
  if (sqMetric(q) >= 1.) {
    hide();
    return;
  }
  vec2 uv = q * .5 + .5;
  float lod = log2(max(1., uPitch / (2. * uHalf) * 512.));
  float g = groove(q);
  float cur = uHasArt > .5 ? lum(textureLod(uArt, uv, lod).rgb) : g;
  float prev = uHadArt > .5 ? lum(textureLod(uPrev, uv, lod).rgb) : g;
  float since = uMix * 1.1 - uv.y;  // rows are written whole
  float sweep = step(0., since);
  float L = pow(mix(prev, cur, sweep), .85);
  float front = sweep * exp(-since * 16.) * smoothstep(1., .9, uMix);
  float rad = max(uPitch * .5 * sqrt(L) * (1. + .35 * uFlash), uPitch * .1);
  // A band of light slides over the relief as the camera swings, strongest
  // on what stands highest; the outermost dots catch it as a rim.
  float across = dot(q, vec2(.86, .5)) - uSheen;
  float sheen = exp(-across * across * 9.);
  float rim = smoothstep(.9, .97, sqMetric(q));
  float h = L * (.75 + .35 * uFlash) + front * .6 + byHand(uCenter + cc, .34) * (.3 + .5 * L) * (1. + uHand.w);
  float glow = sheen * (.1 + .5 * L) + rim * (.1 + .35 * sheen);
  rad = max(rad, uPitch * .17 * rim);
  // As in print, brightness is mostly the size of the dot.
  place(uCenter + cc, rad, uLift * h, vec3(.28 + .85 * L + glow + front * .5));
}`;

// Rings around the cover: the track's progress as 120 small dots with a
// red head that stands proud, and the LOWS' ring: 48 dots that light with
// the low bands and stack outward, glyph style, as they get louder. Each
// stacked dot also rises, so a loud ring is a crown leaning toward you.
export const RINGS_VS = `${HEADER}${DOT_COMMON}${DOT_VS}
uniform vec2 uCenter;
uniform float uLift;
uniform float uLows[16];
uniform float uHighs[20];
uniform float uLaceR;     // 0 leaves the lace out
uniform float uRingR, uRingDot, uSpin, uRingOn;
uniform float uGrip;      // of the spin, what a hand gave it
uniform float uProgress, uProgR;
uniform float uFlash;

const float TAU = 6.2831853;

void main() {
  int id = gl_InstanceID;
  if (id < 120) {
    float n = 120.;
    float k = float(id);
    float ak = k / n * TAU;
    up = vec2(sin(ak), -cos(ak));
    vec2 pc = up * uProgR;
    bool head = id == int(mod(floor(uProgress * n + .5), n));
    float past = step(k / n, uProgress);
    float behind = uProgress * n - k;
    // The head draws a short tail after it; the quarters are marked.
    float tail = past * exp(-max(behind, 0.) / 5.);
    float mark = id % 30 == 0 ? 1. : 0.;
    float rr = uRingDot * (head ? .75 : .32 + .2 * tail + .16 * mark);
    float h = head ? .22 : .04 * past + .14 * tail;
    place(uCenter + pc, rr, uLift * h, head ? uAccent * 1.8 : lit(uTone[1], .07 + .45 * past + .5 * tail + .16 * mark));
    return;
  }
  // The lace: two threads of fine dots that part where the highs are loud,
  // turning against the ring.
  if (id >= 360) {
    id -= 360;
    if (uLaceR <= 0.) {
      hide();
      return;
    }
    float k = float(id / 2) / 120.;
    float thread = float(id % 2) * 2. - 1.;
    float t = abs(fract(k * 3.) - .5) * 2.;  // the band runs up and down three times
    float f = t * 19.;
    int i0 = int(f);
    float lv = mix(uHighs[i0], uHighs[min(19, i0 + 1)], fract(f));
    float ak = (k + .25 * (thread * .5 + .5) / 120.) * TAU - uSpin * .6 + uGrip * 1.6;
    float rl = uLaceR + thread * lv * uRingDot * 2.6;
    up = vec2(sin(ak), -cos(ak));
    place(uCenter + up * rl, uRingDot * (.17 + .2 * lv), uLift * lv * (.75 + .3 * thread), lit(uTone[2], .12 + .95 * lv));
    return;
  }
  if (uRingOn < .5) {
    hide();
    return;
  }
  // Each dot keeps its band as the ring spins, so the shape turns with it.
  // Top and bottom carry the deepest bins.
  id -= 120;
  float n = 48.;
  float k = float(id / 5);
  float j = float(id % 5);
  float ak = k / n * TAU + uSpin;
  vec2 dir = vec2(sin(ak), -cos(ak));
  up = dir;
  float t = abs(mod(k / n + .5, 1.) - .5) * 2.; // 0 top, 1 bottom
  float f = (1. - abs(t - .5) * 2.) * 15.;     // bin 0 at top and bottom
  int i0 = int(f);
  float lv = mix(uLows[i0], uLows[min(15, i0 + 1)], fract(f));
  float stack = floor(lv / .2);
  if (j > 0. && j > stack) {
    hide();
    return;
  }
  float gap = uRingDot * 2.7;
  vec2 pc = dir * (uRingR + j * gap);
  float bright = j == 0. ? .14 + .86 * smoothstep(.04, .45, lv) : .55 + .45 * lv;
  bool tip = j >= 3. && j == min(stack, 4.); // red only when it's loud
  float rr = uRingDot * (j == 0. ? .55 + .6 * lv : .72) * (1. + .45 * uFlash);
  float h = .3 * lv + .3 * j + .15 * uFlash * step(.04, lv);
  place(uCenter + pc, rr, uLift * h, tip ? uAccent * 1.6 : lit(mix(uTone[0], uTone[1], j * .2), bright * (1. + .8 * uFlash)));
}`;

// A band along the window's whole edge, for a theme to draw its line in
// (edges.js). It lies on the glass and not in the room, so no camera moves
// it. Straightened out: vAt.x runs along it, vAt.y inward from where the line
// lies at rest.
export const EDGE_BAND_VS = `${HEADER}${EDGE}
uniform vec2 uStage;
uniform vec2 uBand;      // how far it reaches outward and inward, px
out vec2 vAt;
out vec2 vP;             // the place itself, CSS px
out vec2 vIn;            // the way inward there
out vec4 vWave;          // the line: height, slope, liveliness, how much of a run
void main() {
  int i = gl_VertexID >> 1;
  vec4 rest = edgeRest(i);
  // Round a corner the inside is short: no further in than its middle.
  float turn = length(edgeRest(i + 1).zw - edgeRest(i - 1).zw) * float(PLACES) / (2. * uEdgeLong);
  float y = (gl_VertexID & 1) == 0 ? -uBand.x : min(uBand.y, .94 / max(turn, 1e-4));
  vAt = vec2(float(i) / float(PLACES) * uEdgeLong, y);
  vWave = edgeWave(i);
  vIn = rest.zw;
  vP = rest.xy + rest.zw * y;
  gl_Position = vec4(vP.x / uStage.x * 2. - 1., 1. - vP.y / uStage.y * 2., 0., 1.);
}`;

// The plate under Dot's edge lights: what lies behind them is dimmed, so they
// are read against black and not against the field.
export const EDGE_PLATE_FS = `${HEADER}
uniform vec2 uBand;
uniform float uEdgeLevel;
in vec2 vAt;
out vec4 frag;
void main() { frag = vec4(0., 0., 0., .8 * min(uEdgeLevel, 1.) * smoothstep(uBand.y, uBand.y * .35, vAt.y)); }`;

// Dot's: a matrix of its own along the window's edge, a few rows deep. The
// line is the lights it falls on, so it moves by whole lights; those between
// it and the edge glow faintly, and pulses run round it from light to light.
export const EDGE_LIGHTS_VS = `${HEADER}${DOT_COMMON}${DOT_VS}${EDGE}
layout(location = 0) in vec4 aLight;  // x, y; its place on the line; how far in from it, px
uniform float uPitch, uTime;
float row(int i) { return floor(edgeWave(i).x / uPitch + .5); }
void main() {
  int i = int(aLight.z + .5);
  vec4 w = edgeWave(i);
  // The line where the light's cell begins and where it ends: between the two
  // it climbs, and every light on the way is on.
  int side = int(.5 * uPitch / uEdgeLong * float(PLACES) + .5);
  float a = row(i - side), b = row(i + side);
  float at = aLight.w / uPitch;
  float on = smoothstep(.72, .4, max(min(a, b) - at, at - max(a, b)));
  float under = step(at, min(a, b) - .5);
  // Four pulses, always on their way round.
  float round_ = aLight.z / float(PLACES);
  float pulse = pow(.5 + .5 * cos(6.2831853 * (4. * round_ - uTime * .17)), 14.);
  float run = w.w * min(uEdgeLevel, 1.);
  float v = on * (.27 + .24 * uEdgeFeel.y + .5 * uEdgeFeel.x + .5 * pulse + .7 * run);
  v += under * (.03 + .07 * uEdgeFeel.y + .16 * uEdgeFeel.x + .1 * pulse + .3 * run) * exp(-(min(a, b) - at) * .35);
  // The highs glint in it.
  v += on * w.z * .5 * step(.72, hash12(aLight.xy + floor(uTime * 14.)));
  v = .035 + floor(v * uEdgeLevel * 14. + .5) / 14.;
  float red = on * floor(clamp(run * 1.5 - .25, 0., 1.) * 6. + .5) / 6.;
  float rad = uPitch * min(REST + .15 * clamp(v, 0., 1.4) + .08 * red, .44);
  place(aLight.xy, rad, 0., lit(uTone[0], min(v, 1.5)) * (1. - .75 * red) + uAccent * red * 1.5);
}`;

// Lyrics, rendered offscreen by the shared lyrics layer, then set in the
// theme's lettering. A blurred mip of the text darkens what's behind.
export const LYRICS_FS = `${HEADER}${DOT}
in vec2 vP;
uniform sampler2D uText;
uniform vec2 uStage;
uniform float uPitch;   // for lettering made of dots
uniform float uLod;     // mips between the text's pixels and CSS ones
out vec4 frag;
//@lyrics
`;

// HIGHS: big out-of-focus dots near the lens. Hats light a fresh handful,
// red and white; the dust drifts up faster as the highs rise. Each pixel
// looks at its neighbors' cells too, so a disc can spill past its own.
export const SPARKLE_FS = `${HEADER}${DOT}
in vec2 vP;
uniform float uPitch, uFlow, uGlint, uSeed, uHigh;
out vec4 frag;

void main() {
  vec2 p = vP + vec2(0., uFlow * 46.);
  vec2 q = p / uPitch;
  // Dots stay within three quarters of a cell of their own centre, so only
  // the cell and its neighbours on this pixel's side can reach it: 2x2
  // cells, not 3x3.
  vec2 base = floor(q) + step(.5, fract(q)) - 1.;
  float aa = aaWidth(p);
  vec3 col = vec3(0.);
  for (int j = 0; j <= 1; j++) {
    for (int i = 0; i <= 1; i++) {
      vec2 cell = base + vec2(i, j);
      float dust = step(.93, hash12(cell + 31.7)) * (.05 + .07 * uHigh);
      float g = step(1. - (.02 + .06 * uGlint), hash12(cell + uSeed * 13.1)) * uGlint;
      float on = dust + g * 1.7;
      if (on <= 0.) continue;
      vec2 jitter = vec2(hash12(cell), hash12(cell + 7.3)) - .5;
      vec2 c = (cell + .5 + jitter * .5) * uPitch;
      float size = uPitch * (.06 + .09 * hash12(cell + 3.1)) * (1. + 1.4 * g);
      float d = length(p - c);
      float core = smoothstep(size + aa, size - aa, d);
      float disc = smoothstep(size * 1.9 + aa, size * 1.4, d) * .22;
      vec3 tint = mix(uTone[2], uAccent, step(.45, hash12(cell + 91.)) * step(.01, g));
      col += tint * on * (core + disc);
    }
  }
  frag = vec4(col, 0.);
}`;

// Particles: round dots, instanced. They fly in depth too: bursts leave
// the ring toward the camera and grow as they come.
export const PARTICLE_VS = `${HEADER}
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec4 aPart;  // x, y (rest-screen px), z (toward the camera), radius
layout(location = 2) in vec2 aLook;  // brightness, red
uniform mat4 uPV;
uniform vec2 uStage;
uniform float uZ, uD;
out vec2 vQ;
out float vB;
out float vRed;
void main() {
  vQ = aCorner;
  vB = aLook.x;
  vRed = aLook.y;
  vec2 p = aPart.xy + aCorner * aPart.w * 2.;
  float k = (uD - uZ) / uD;
  gl_Position = uPV * vec4((p.x - uStage.x * .5) * k, (uStage.y * .5 - p.y) * k, uZ + aPart.z, 1.);
}`;

export const PARTICLE_FS = `${HEADER}${DOT}
in vec2 vQ;
in float vB;
in float vRed;
out vec4 frag;
//@material
void main() {
  float d = length(vQ);
  vec3 tone = mix(mix(uTone[1], vec3(1.), PALE), uAccent, vRed);
  if (SOLID > .5) {
    // Thrown pieces of the ring keep its material as they go.
    vec4 m = material(vQ / .45, vQ / .45, fwidth(vQ.x) / .45, tone * vB);
    float gone = min(1., vB * 1.6);
    frag = m * gone + vec4(tone * exp(-d * d * 9.) * .22 * vB, 0.);
    return;
  }
  float core = smoothstep(.5, .4, d);
  float glow = exp(-d * d * 5.) * .45;
  frag = vec4(tone * (core + glow) * vB, 0.);
}`;

export const FULLSCREEN_VS = `${HEADER}
out vec2 vUv;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  vUv = p;
  gl_Position = vec4(p * 2. - 1., 0., 1.);
}`;

// Motes hanging at every depth behind the stage. Each listens to one of
// the high bands and lights with it; they drift up with the highs.
export const DUST_VS = `${HEADER}${DOT_COMMON}${DOT_VS}
uniform vec4 uRect;      // the box they fill, rest-screen px
uniform float uFlow, uDepth, uDot;
uniform float uHighs[20];
void main() {
  float id = float(gl_InstanceID);
  vec3 r = vec3(hash12(vec2(id, 3.7)), hash12(vec2(id, 17.1)), hash12(vec2(id, 41.9)));
  r.y = fract(r.y - uFlow * (.004 + .008 * r.x));
  float lv = uHighs[gl_InstanceID % 20];
  float edge = smoothstep(0., .1, r.y) * smoothstep(1., .9, r.y);
  place(mix(uRect.xy, uRect.zw, r.xy), uDot * (.5 + r.x + .6 * lv), (r.z - .5) * uDepth, lit(uTone[2], .14 + .8 * lv * lv) * edge);
}`;

// Half resolution, once a frame. rgb: the afterglow, last frame's faded and
// drifted outward from the cover, or what's bright now, whichever is more.
// a: light streaming away from the cover, the blurred scene averaged along
// the line back to it.
export const AIR_FS = `${HEADER}${DOT_COMMON}
in vec2 vUv;
uniform sampler2D uScene, uTrail;
uniform vec2 uMid;       // the cover's centre, 0..1
uniform float uKeep;     // share of the afterglow left after this frame
uniform float uDrift;    // how far it moved
uniform float uShafts;   // 0 or 1
uniform float uTime;
out vec4 frag;
void main() {
  vec3 glow = vec3(0.);
  if (uKeep > 0.) {
    vec3 old = texture(uTrail, uMid + (vUv - uMid) * (1. - uDrift)).rgb;
    vec3 now = max(textureLod(uScene, vUv, 1.).rgb - .3, 0.);
    glow = max(max(old * uKeep - .0015, 0.), min(now, 1.5));
    // One bad pixel would feed on itself and spread, so none gets in.
    if (!(dot(glow, vec3(1.)) < 5.)) glow = vec3(0.);
  }
  float air = 0.;
  if (uShafts > 0.) {
    float j = hash12(gl_FragCoord.xy + fract(uTime) * 61.);
    for (int i = 0; i < 8; i++) {
      float t = (float(i) + j) / 8.;
      air += max(dot(textureLod(uScene, mix(vUv, uMid, t * .72), 3.).rgb, LUMA) - .03, 0.) * (1. - t * .55);
    }
    air *= .125;
  }
  frag = vec4(glow, air);
}`;

// Behind everything, for themes that have a room to stand in.
export const BACKDROP_FS = `${HEADER}${DOT_COMMON}
in vec2 vUv;
uniform vec2 uRes;       // CSS px
uniform vec2 uCenter;    // the cover's centre, CSS px, y down
uniform float uHalf, uTime, uBass, uLoud, uFlash, uCover;
uniform vec2 uTurn;      // the camera's turn: yaw, pitch
uniform sampler2D uArt, uHistory;
uniform float uHasArt, uHead, uEchoGain;
uniform float uHighs[20];
uniform vec4 uWaves[6];  // the kicks' ripples, as in the field
uniform float uWaveCount;
uniform vec4 uAvoid;     // the lyrics' column
out vec4 frag;
${HAND}
//@backdrop
void main() {
  frag = vec4(backdrop(vec2(vUv.x, 1. - vUv.y) * uRes), 1.);
}`;

// Bloom from the scene's mips, the afterglow and the air, a pulse of the
// accent from the edges on big hits, vignette, soft shoulder. With LENS,
// each kick's ripple bends the picture as it passes and splits its colours.
export const COMPOSITE_FS = `${HEADER}${DOT}
in vec2 vUv;
uniform sampler2D uScene, uAirTex;
uniform vec2 uRes;
uniform vec2 uMid;
uniform float uBloom, uFlash;
uniform float uGlow, uAir;  // how much of the afterglow and of the air to add
uniform float uTime;
uniform vec4 uWaves[6];     // as in the field, CSS px
uniform float uWaveCount;
uniform float uLens;        // 0 leaves the picture flat
uniform float uPx;          // CSS px per buffer px
uniform float uExtra;       // the look's own finish, 0..
uniform float uHalf;
out vec4 frag;
//@finish
//@bend
void main() {
  vec2 uv = vUv - bend(vec2(vUv.x, 1. - vUv.y) * uRes * uPx) * vec2(1., -1.) / (uRes * uPx);
  vec3 col;
  if (LENS > .5 && uLens > 0.) {
    vec2 rel = (vUv - uMid) * uRes * uPx;
    float r = length(rel) + 1e-3;
    float bend = 0.;
    for (int i = 0; i < 6; i++) {
      if (float(i) >= uWaveCount) break;
      float x = (r - uWaves[i].x) / (26. + uWaves[i].x * .04);
      bend += x * exp(-x * x) * uWaves[i].y;
    }
    vec2 dir = rel / r / (uRes * uPx);
    uv -= dir * bend * 20. * uLens;
    // The split grows toward the edges and where the wave is.
    vec2 ab = dir * (abs(bend) * 5. + 1.6 * smoothstep(.2, 1.1, r / (uRes.y * uPx))) * uLens * SPLIT;
    col = vec3(texture(uScene, uv + ab).r, texture(uScene, uv).g, texture(uScene, uv - ab).b);
  } else {
    col = texture(uScene, uv).rgb;
  }
  vec3 bloom = textureLod(uScene, uv, 2.).rgb * .3
             + textureLod(uScene, uv, 3.5).rgb * .35
             + textureLod(uScene, uv, 5.).rgb * .45;
  col += max(bloom - BLOOM_FROM, vec3(0.)) * uBloom;
  if (uGlow + uAir > 0.) {
    vec4 air = texture(uAirTex, uv);
    // Only what has faded: the light still on is in the scene already.
    col += max(air.rgb - max(textureLod(uScene, uv, 1.).rgb - .3, 0.), 0.) * uGlow;
    vec2 fromMid = (vUv - uMid) * vec2(uRes.x / uRes.y, 1.);
    float haze = exp(-dot(fromMid, fromMid) * 3.2);
    col += uTone[0] * air.a * (.45 + .55 * haze) * uAir * HAZE;
  }
  col = finish(col, uv);
  vec2 q = (vUv - .5) * vec2(uRes.x / uRes.y, 1.);
  col += uAccent * smoothstep(.4, 1.15, length(q)) * uFlash * .4 * EDGE;
  col *= mix(1., smoothstep(1.25, .25, length(q)), .5);
  col = 1. - exp(-col * 1.15);
  // Half a step of noise, so the soft falloffs don't band.
  col += (hash12(gl_FragCoord.xy + fract(uTime) * 97.) - .5) / 255.;
  frag = vec4(col, 1.);
}`;
