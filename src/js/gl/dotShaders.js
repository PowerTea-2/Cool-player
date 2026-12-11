// GLSL for the dot theme. Every layer is a plane of round LEDs placed in 3D;
// the LEDs of the far panel, the equalizer, the cover and its rings are
// instanced so each can rise off its plane toward the camera.
//
// Plane coordinates are "rest-screen" CSS pixels (y down): where a point
// lands on screen when the camera is at rest. PLANE_VS scales each plane
// by its depth so that holds, which keeps every layout number in plain
// screen terms while the camera swings the planes apart.
//
// Monochrome: white light, LEDs that are off still faintly visible, and
// red only for accents (peaks, the beat, hats, the playhead).

const HEADER = `#version 300 es
precision highp float;
`;

// Shared by vertex and fragment shaders.
const DOT_COMMON = `
const vec3 RED = vec3(1., .16, .12);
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
const DOT = `${DOT_COMMON}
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
const DOT_VS = `
uniform mat4 uPV;
uniform vec2 uStage;
uniform float uZ, uD;
out vec2 vQ;    // offset from the dot's centre, rest px
out vec3 vCol;
out float vRad;
// This vertex's corner of a dot at rest-screen c, raised h toward the camera.
void place(vec2 c, float rad, float h, vec3 col) {
  vec2 corner = vec2(gl_VertexID & 1, (gl_VertexID >> 1) & 1) * 2. - 1.;
  vQ = corner * (rad + 1.5);
  vRad = rad;
  vCol = col;
  vec2 p = c + vQ;
  float k = (uD - uZ) / uD;
  gl_Position = uPV * vec4((p.x - uStage.x * .5) * k, (uStage.y * .5 - p.y) * k, uZ + h, 1.);
}
// Collapses the quad outside the clip volume: nothing is drawn.
void hide() {
  vQ = vec2(0.);
  vRad = 0.;
  vCol = vec3(0.);
  gl_Position = vec4(2., 2., 2., 1.);
}
`;

// Every instanced dot: a round LED, a touch brighter at its centre so a
// raised one reads as a bead.
export const DOTS_FS = `${HEADER}${DOT}
in vec2 vQ;
in vec3 vCol;
in float vRad;
out vec4 frag;
void main() {
  float aa = aaWidth(vQ);
  float d = length(vQ);
  float cov = smoothstep(vRad + aa, vRad - aa, d);
  float u = d / max(vRad, 1e-3);
  float bead = .78 + .4 * (1. - u * u);
  frag = vec4(vCol * cov * bead, 0.);
}`;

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
    float x = (r - w.x) / (uPitch * 1.4);
    float xl = (r - w.x) / (uPitch * 3.6);
    float back = xl + 1.9;
    float swell = exp(-xl * xl) - .4 * exp(-back * back);
    v += (exp(-x * x) + max(swell, 0.) * .22) * w.y;
    lift += swell * w.y;
  }
  float mound = uBass * .45 * exp(-r * r / (uHalf * uHalf * 10.));
  v += mound;
  lift += mound * 1.3;
  // Rare blinks, like a panel that's switched on.
  float blink = step(.9975, hash12(cell + floor(uTime * 1.5) * 17.)) * .22;
  v += blink;
  lift += blink * .8;
  vec2 ck = clockCell(icell - ivec2(uClockAt));
  v += ck.x * uClock;
  lift += (ck.x * uClock + ck.y * uColon) * .45;
  float red = ck.y * uColon;
  vec2 cd = max(uAvoid.xy - c, c - uAvoid.zw);
  float calm = mix(.3, 1., clamp(max(cd.x, cd.y) / 90., 0., 1.));
  v *= calm;
  float rad = uPitch * (.15 + .13 * clamp(v, 0., 1.4) + .12 * red);
  place(c, rad, uLift * lift * calm, vec3(min(v, 1.5)) + RED * red * 1.5);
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
uniform float uMids[32];
uniform float uPeaks[32];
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
  bool up = ry < rows;
  float row = float(up ? ry : ry - rows);
  vec2 c = uCenter + vec2(side == 0 ? off : -off, (up ? -1. : 1.) * (row + .5) * uPitch);
  float u = dx / uSpan;
  float f = clamp(u, 0., 1.) * 31.;
  int i0 = int(f);
  int i1 = min(31, i0 + 1);
  float edge = smoothstep(1.3, .96, u);
  float level = mix(uMids[i0], uMids[i1], fract(f)) * edge;
  float peak = mix(uPeaks[i0], uPeaks[i1], fract(f)) * edge;
  float n = level * uRows;
  float lit = step(row + .5, n);
  float cap = lit * step(n - 1., row);
  float pk = (1. - lit) * step(abs(row - floor(peak * uRows)), .5) * step(.05, peak);
  float pl = 0.;
  for (int k = 0; k < 4; k++) {
    float x = (dx - uPlucks[k].x) / (uPitch * 2.5);
    pl += exp(-x * x) * uPlucks[k].y * (1. - row / uRows);
  }
  float mirror = up ? 1. : .3;
  float v = (.045 + lit * (.5 + .5 * cap) + pl * .8) * mirror;
  float red = pk * mirror;
  vec2 cd = max(uAvoid.xy - c, c - uAvoid.zw);
  float calm = mix(.25, 1., clamp(max(cd.x, cd.y) / 70., 0., 1.));
  float rad = uPitch * (.15 + .17 * lit + .07 * cap + .12 * min(pl, 1.) + .1 * pk);
  float h = lit * (.3 + .7 * level) + cap * .12 + pk * (.4 + .6 * peak) + min(pl, 1.) * .55;
  place(c, rad, uLift * h * calm, (vec3(v) + RED * red * 1.4) * calm);
}`;

// The cover's backing: an opaque squircle, so the planes behind don't show
// through the halftone's gaps.
export const COVER_BACK_FS = `${HEADER}${DOT}
in vec2 vP;
uniform vec2 uCenter;
uniform float uHalf;
out vec4 frag;
void main() {
  float aa = aaWidth(vP) / uHalf;
  float body = sqMetric((vP - uCenter) / uHalf);
  frag = vec4(0., 0., 0., smoothstep(1. + aa + .02, 1. - aa - .02, body));
}`;

// The cover as a halftone relief: dot area follows brightness and so does
// height, so the picture stands off its backing like a pressed print. A
// new cover sweeps in from the middle outward on a raised wave.
export const COVER_VS = `${HEADER}${DOT_COMMON}${DOT_VS}
uniform vec2 uCenter;
uniform float uHalf, uPitch, uLift;
uniform int uN;          // cells either side of the center
uniform sampler2D uArt, uPrev;
uniform float uMix, uHasArt, uHadArt;
uniform float uFlash;

float lum(sampler2D t, vec2 uv, float lod) {
  return dot(textureLod(t, uv, lod).rgb, vec3(.299, .587, .114));
}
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
  float cur = uHasArt > .5 ? lum(uArt, uv, lod) : groove(q);
  float prev = uHadArt > .5 ? lum(uPrev, uv, lod) : groove(q);
  float sweep = clamp(uMix * 2.4 - length(q) * 1.3, 0., 1.);
  float L = pow(mix(prev, cur, sweep), .85);
  float front = sweep * (1. - sweep) * 4.;
  float rad = max(uPitch * .5 * sqrt(L) * (1. + .35 * uFlash), uPitch * .1);
  float h = L * (.75 + .35 * uFlash) + front * .6;
  place(uCenter + cc, rad, uLift * h, vec3(.28 + .85 * L));
}`;

// Rings around the cover: the track's progress as 120 small dots with a
// red head that stands proud, and the LOWS' ring: 48 dots that light with
// the low bands and stack outward, glyph style, as they get louder. Each
// stacked dot also rises, so a loud ring is a crown leaning toward you.
export const RINGS_VS = `${HEADER}${DOT_COMMON}${DOT_VS}
uniform vec2 uCenter;
uniform float uLift;
uniform float uLows[16];
uniform float uRingR, uRingDot, uSpin, uRingOn;
uniform float uProgress, uProgR;
uniform float uFlash;

const float TAU = 6.2831853;

void main() {
  int id = gl_InstanceID;
  if (id < 120) {
    float n = 120.;
    float k = float(id);
    float ak = k / n * TAU;
    vec2 pc = vec2(sin(ak), -cos(ak)) * uProgR;
    bool head = id == int(mod(floor(uProgress * n + .5), n));
    float lit = step(k / n, uProgress);
    float rr = uRingDot * (head ? .75 : .32);
    float h = head ? .22 : .04 * lit;
    place(uCenter + pc, rr, uLift * h, head ? RED * 1.8 : vec3(.07 + .45 * lit));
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
  place(uCenter + pc, rr, uLift * h, tip ? RED * 1.6 : vec3(bright * (1. + .8 * uFlash)));
}`;

// Lyrics, rendered offscreen by the shared lyrics layer, resampled as fine
// dots. The plate (a blurred mip of the text) darkens what's behind.
export const LYRIC_DOTS_FS = `${HEADER}${DOT}
in vec2 vP;
uniform sampler2D uText;
uniform vec2 uStage;
uniform float uPitch;
out vec4 frag;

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
}`;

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
      vec3 tint = mix(vec3(1.), RED, step(.45, hash12(cell + 91.)) * step(.01, g));
      col += tint * on * (core + disc);
    }
  }
  frag = vec4(col, 1.);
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
void main() {
  float d = length(vQ);
  float core = smoothstep(.5, .4, d);
  float glow = exp(-d * d * 5.) * .45;
  frag = vec4(mix(vec3(1.), RED, vRed) * (core + glow) * vB, 1.);
}`;

export const FULLSCREEN_VS = `${HEADER}
out vec2 vUv;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  vUv = p;
  gl_Position = vec4(p * 2. - 1., 0., 1.);
}`;

// Bloom from the scene's mips, a red pulse from the edges on big hits,
// vignette, soft shoulder.
export const COMPOSITE_FS = `${HEADER}${DOT}
in vec2 vUv;
uniform sampler2D uScene;
uniform vec2 uRes;
uniform float uBloom, uFlash;
out vec4 frag;
void main() {
  vec3 col = texture(uScene, vUv).rgb;
  vec3 bloom = textureLod(uScene, vUv, 2.).rgb * .3
             + textureLod(uScene, vUv, 3.5).rgb * .35
             + textureLod(uScene, vUv, 5.).rgb * .45;
  col += max(bloom - vec3(.05), vec3(0.)) * uBloom;
  vec2 q = (vUv - .5) * vec2(uRes.x / uRes.y, 1.);
  col += RED * smoothstep(.4, 1.15, length(q)) * uFlash * .4;
  col *= mix(1., smoothstep(1.25, .25, length(q)), .5);
  col = 1. - exp(-col * 1.15);
  frag = vec4(col, 1.);
}`;
