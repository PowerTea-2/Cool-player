// TON 618: the black hole itself. The cover stands before its shadow, and
// what the stage's slots hold is what light does around such a thing:
//
//   field      the stars behind it, each one's light bent on the way past
//   equalizer  the accretion disk, seen almost edge on, running out to both
//              sides; the mids thicken and brighten it at their own radius
//   progress   along the rim of the shadow, 1.27, inside the photon ring
//   crown      the far half of the disk, lifted over the top and under the
//              foot of the hole by its gravity
//   lace       two threads of light just outside it, parted by the highs
//   edge       a thread of the same hot light round the window, seen past
//              small masses that go round with it: each opens it into an eye.
//              A blow sends heavier ones
//
// Light is followed step by step: each ray is pulled toward the hole by the
// bending term of a photon's path round a Schwarzschild mass, and gathers
// what glows and what absorbs wherever it crosses the disk's thickness.
//
// The camera's own lens is far too wide for something this size: its near
// edge would sweep over the whole window. So the rays start from a second eye
// on the same line of sight but much farther off, through the same points of
// the cover's plane, and the hole lines up with the stage at any angle.

import { ART, DOT_COMMON, FULL_VS, HEADER, LAYER_FS, RAY_HEAD, SCENE_HEAD, SLOTS, Z, createBands, createLayer, eqSlot, setArt, setPlace, setRay, textures } from "./common.js";
import { DOT_VS, EDGE_BAND_VS, PLANE_VS } from "../stageShaders.js";
import { EDGE, MAX_RUNS } from "../edges.js";

const SPARKS = 420;
const FAR_EYE = 24; // half-sizes from the hole
const HOLE = `
const float FAR_EYE = ${FAR_EYE}.;
const float RS = .43;      // the horizon; its shadow's rim then falls just outside the progress ring
const float DISK_IN = 1.24;  // about three horizons out, where stable orbits end
uniform float uTilt;
// Into the disk's own frame, whose y is its axis.
vec3 toDisk(vec3 p) {
  float s = sin(uTilt), c = cos(uTilt);
  return vec3(p.x, c * p.y + s * p.z, c * p.z - s * p.y);
}
vec3 fromDisk(vec3 p) {
  float s = sin(uTilt), c = cos(uTilt);
  return vec3(p.x, c * p.y - s * p.z, c * p.z + s * p.y);
}
// Orbits turn faster further in, as they do.
float orbit(float r) { return .95 * pow(DISK_IN / r, 1.5); }
// The gas by its heat, 1 at the inner edge: white, amber, orange, dark red.
vec3 heat(float t) {
  vec3 c = mix(vec3(.32, .022, .004), vec3(1., .2, .028), smoothstep(.05, .42, t));
  c = mix(c, vec3(1., .5, .15), smoothstep(.36, .68, t));
  return mix(c, vec3(1., .86, .68), smoothstep(.66, 1.02, t));
}
`;

const HOLE_FS = `${RAY_HEAD}${HOLE}
uniform sampler2D uNoise, uHistory;
uniform float uLens, uBeaming, uStars;
uniform float uEdge;         // how far out the disk runs
uniform vec2 uSpan;          // the equalizer's slot: inner, span
uniform float uBass, uLoud, uFlash, uMidsOn, uCrown;
uniform float uHead, uEchoGain;
uniform vec4 uWaves[6];
uniform float uWaveCount;
uniform vec4 uPlucks[4];
uniform float uHighNow;       // the highs: flares in the gas
uniform float uSky;          // the sky has turned this far
uniform float uFlow;         // the gas' own clock, which the mids hurry
uniform float uGrip;         // how far the disk has been turned by hand

float noise(vec2 p) { return textureLod(uNoise, p / 256., 0.).r; }

// Gas at radius r and angle a: streaks drawn out along the orbit. Each
// turns at its own radius' speed, so a pattern would wind up without end;
// two copies are wound a little and swapped, one fading while it starts over.
float streaks(float r, float a, float y) {
  float sum = 0.;
  for (int i = 0; i < 2; i++) {
    float ph = fract(uFlow * .055 + float(i) * .5);
    float w = 1. - abs(ph * 2. - 1.);
    float turn = a + orbit(r) * (ph - .5) * 18. + float(i) * 2.1;
    float lap = turn / 6.2831853;
    float n = noise(vec2(lap * 256., r * 34. + y * 26.)) * .5
            + noise(vec2(lap * 512. + 91., r * 92. - y * 40.)) * .3
            + noise(vec2(lap * 1024. + 17., r * 210.)) * .2;
    sum += n * w;
  }
  return sum;
}

float gAhead;  // the mids at this radius
float gShock;  // the kicks' fronts at this radius
float gAngle;  // where round the disk this is
// A kick goes out through the disk as a pressure front: steep and hot ahead,
// thinned out behind. No orbit is even, so neither is the front.
float shocks(float r, float a) {
  float h = 0.;
  gShock = 0.;
  for (int k = 0; k < 6; k++) {
    if (float(k) >= uWaveCount) break;
    float x = (r - uWaves[k].x / uHalf * (1. + .07 * sin(a * 3. + float(k) * 2.4) + .04 * sin(a * 7. - uFlow))) / .34;
    float front = x > 0. ? exp(-x * x * 5.) : exp(-x * x * .7);
    gShock += front * uWaves[k].y;
    h += sin(x * 2.2) * exp(-x * x * .5) * uWaves[k].y;
  }
  return h;
}
// Density and temperature of the disk at q (its own frame).
vec2 gas(vec3 q, float r) {
  float u = (r - uSpan.x) / uSpan.y;
  float m = u > -.15 ? midBand(max(u, 0.)) * smoothstep(-.15, .03, u) * uMidsOn : 0.;
  for (int k = 0; k < 4; k++) {
    float w = (r - uSpan.x - uPlucks[k].x) / .32;
    m += exp(-w * w) * uPlucks[k].y * .7;
  }
  gAhead = m;
  float a = gAngle = atan(q.z, q.x) - uGrip;
  // The gas rides up over a front, and the whole disk is a little warped.
  float lift = shocks(r, a) * .075 * min(r - DISK_IN, 1.4);
  q.y -= lift + .035 * (r - DISK_IN) * sin(a - uFlow * .07);
  // Thin at the inner edge, flaring outward, and puffed up by the mids.
  float tall = (.012 + .013 * (r - DISK_IN)) * (1. + .5 * uBass) + .05 * m * smoothstep(1.4, 2.2, r);
  tall = min(tall, .2);
  float h = q.y / tall;
  if (abs(h) > 2.6) return vec2(0.);
  float n = streaks(r, a, q.y);
  // More bass, more contrast in the gas: it tears into lanes.
  n = smoothstep(.37 + .05 * uBass - .1 * gShock, .7 - .04 * uBass, n);
  // Wide lanes, swept clear by what orbits there, give the disk its depth.
  float lanes = noise(vec2((r - uFlow * .004) * 21., 9.)) * .6 + noise(vec2(r * 58., 77. + a * 1.5)) * .4;
  n *= mix(.35, 1.25, smoothstep(.34, .62, lanes));
  float edge = smoothstep(DISK_IN * .97, DISK_IN * 1.12, r) * smoothstep(uEdge, uEdge * .62, r);
  float d = exp(-h * h * 1.3) * edge * (.05 + 1.7 * n * n);
  return vec2(d, pow(DISK_IN / r, .74) * (.7 + .42 * n) + .07 * m + .22 * gShock);
}

vec3 stars(vec3 d) {
  vec3 col = vec3(0.);
  // The plane of a galaxy, far off: a haze with dust in it.
  float band = d.y * .82 + d.x * .34 + .18;
  float dust = noise(d.xy * 90. + d.z * 40.) * .6 + noise(d.yx * 260. + d.z * 90.) * .4;
  col += mix(vec3(.05, .026, .018), vec3(.03, .034, .05), dust) * exp(-band * band * 16.) * smoothstep(.3, .75, dust) * .5;
  for (int i = 0; i < 3; i++) {
    float s = 60. * pow(1.8, float(i));
    vec3 p = d * s;
    vec3 id = floor(p), f = fract(p) - .5;
    float h = hash12(id.xy + id.z * 37.1 + float(i) * 9.7);
    if (h < .87 - .24 * exp(-band * band * 14.)) continue;
    float h2 = fract(h * 713.3);
    vec3 off = (vec3(h2, fract(h2 * 91.7), fract(h2 * 317.3)) - .5) * .5;
    float r = length(f - off);
    float bright = pow(fract(h2 * 23.1), 5.);
    float size = .065 + .045 * float(i) + .1 * bright;
    float twinkle = .8 + .2 * sin(uTime * (1. + h2 * 3.) + h2 * 40.);
    vec3 tint = mix(vec3(1., .82, .62), vec3(.86, .92, 1.), fract(h2 * 7.7));
    col += tint * smoothstep(size, 0., r) * twinkle * (.5 + 3.4 * bright);
  }
  return col;
}

void main() {
  vec3 ro = (uEye - uHub) / uHalf;
  vec3 dir = rayDir();
  vec3 at = ro - dir * ro.z / dir.z;        // where this pixel meets the cover's plane
  vec3 far = normalize(ro) * FAR_EYE;
  vec3 v = toDisk(normalize(at - far));
  vec3 p = toDisk(far);

  float quiet = calm(vUv * vec2(1., -1.) * uStage + vec2(0., uStage.y), .22);

  // Straight on until the hole's reach.
  float R = uEdge + 1.;
  float b = dot(p, v);
  float c = dot(p, p) - R * R;
  float disc = b * b - c;
  vec3 col = vec3(0.);
  float through = 1.;
  bool caught = false;
  if (disc > 0.) {
    p += v * (-b - sqrt(disc));
    vec3 L = cross(p, v);
    float h2 = dot(L, L);
    int steps = int(mix(70., 150., uDetail));
    float j = hash12(gl_FragCoord.xy + fract(uTime) * 53.);
    for (int i = 0; i < steps; i++) {
      float r2 = dot(p, p);
      float r = sqrt(r2);
      if (r < RS * uLens) { caught = true; break; }
      if (r > R + .01 && dot(p, v) > 0.) break;
      float flat_ = length(p.xz);
      // Long strides through emptiness, short ones near the gas and the hole.
      float gap = abs(p.y) - (.06 + .1 * flat_);
      float fine = flat_ < uEdge && flat_ > DISK_IN * .9 ? max(gap, .035 + .022 * flat_) : .3 + .12 * r;
      float dt = min(fine, .05 + .13 * r);
      if (i == 0) dt *= j;
      // The pull is taken halfway along the step: rays that start a little
      // apart then still end together, and a star stays one star. It dies out
      // toward R, or it would matter where the last step happens to fall.
      vec3 m = p + v * dt * .5;
      float m2 = dot(m, m);
      vec3 turned = v - 1.5 * RS * uLens * h2 * m / (m2 * m2 * sqrt(m2)) * dt * smoothstep(R, R * .75, sqrt(m2));
      p += (v + turned) * dt * .5;
      v = turned;
      flat_ = length(p.xz);
      if (gap < .3 && flat_ > DISK_IN * .95 && flat_ < uEdge) {
        vec2 g = gas(p, flat_);
        if (g.x > .002) {
          // The side coming toward us is brighter.
          vec3 way = normalize(vec3(-p.z, 0., p.x));
          float beam = 1. + uBeaming * 1.5 * dot(way, -normalize(v)) * sqrt(DISK_IN / flat_);
          beam *= beam;
          float age = (flat_ - DISK_IN) / (uEdge * 1.1);
          float e = textureLod(uHistory, vec2((clamp(1. - age, 0., 1.) * 40. + 2.5) / 64., uHead - age * .8), 0.).r;
          // The bass burns nearest the hole, the mids where their band falls.
          float power = .42 + 1.6 * gAhead + .35 * uLoud + 1.1 * uBass * exp(-(flat_ - DISK_IN) * 1.5) + 1.7 * gShock + .7 * e * e * uEchoGain;
          // The highs are flares: knots of the brightest streaks, let go.
          float knot = smoothstep(.62, .9, noise(vec2(gAngle * 41. + uFlow * orbit(flat_) * 41., flat_ * 47.)));
          power += knot * uHighNow * 5.;
          vec3 light = heat(g.y + .3 * knot * uHighNow) * (.1 + 1.5 * g.y * g.y * g.y) * power * beam;
          // Behind the hole or folded round it, this is the crown.
          float crown = mix(1., uCrown, step(dot(p, vec3(0., 0., 1.)), 0.));
          float a = 1. - exp(-g.x * dt * 9.);
          col += through * light * a * crown;
          through *= 1. - a * .8;
          if (through < .02) break;
        }
      }
    }
  }
  if (!caught && through > .02) {
    // The sky turns slowly behind the hole, so stars are always on their way
    // past it: drawn out into arcs, parted in two, let go again.
    vec3 d = fromDisk(normalize(v));
    float cs = cos(uSky), sn = sin(uSky);
    d = vec3(cs * d.x - sn * d.y, sn * d.x + cs * d.y, d.z);
    col += stars(d) * uStars * through;
  }
  frag = vec4(col * quiet, 1.);
}`;

// Sparks thrown up from the disk, on their own orbits. They are placed
// through the same far eye, so they keep to the disk as the camera turns.
const SPARK_VS = `${HEADER}${DOT_COMMON}${SLOTS}${HOLE}${DOT_VS}
uniform vec2 uCenter;
uniform vec3 uLook;    // toward the far eye
uniform float uHalf, uFlow, uEdge, uHigh, uFlash, uDot, uGrip;
uniform float uHighs[20];
uniform vec4 uAvoid;
vec3 wide(vec2 s) { return vec3(hash12(s), hash12(s + 17.3), hash12(s + 41.9)); }
void main() {
  float id = float(gl_InstanceID);
  vec3 r3 = wide(vec2(id, 5.1));
  float lv = uHighs[gl_InstanceID % 20];
  float r = mix(1.75, uEdge * .92, pow(r3.x, 1.3));
  float a = r3.y * TAU - uFlow * orbit(r) * 1.1 + uGrip;
  // They leap with their band and fall back.
  float leap = (r3.z - .5) * (.12 + .1 * r + (.35 + .5 * r3.x) * lv);
  vec3 p = fromDisk(vec3(cos(a) * r, leap, sin(a) * r));
  vec3 far = uLook * FAR_EYE;
  vec3 ray = p - far;
  vec3 at = far + ray * (-far.z / ray.z);
  float rad = length(at.xy);
  if (p.z < 0. && rad < 1.5 || rad < 1.05) { hide(); return; }
  vec2 c = uCenter + vec2(at.x, -at.y) * uHalf;
  vec2 cd = max(uAvoid.xy - c, c - uAvoid.zw);
  float calm = mix(.15, 1., clamp(max(cd.x, cd.y) / 70., 0., 1.));
  float power = (.12 + 1.5 * lv * lv + .5 * uFlash * r3.z) * calm;
  // A streak along the orbit: the material draws it long.
  place(c, uDot * (.55 + .7 * r3.z + .9 * lv), 0., heat(1.15 - r / uEdge) * power);
}`;

const SPARK_FS = `${HEADER}
in vec2 vQ;
in vec3 vCol;
in float vRad;
out vec4 frag;
void main() {
  if (vRad <= 0.) discard;
  float d = length(vQ / vRad);
  frag = vec4(vCol * (smoothstep(.55, .2, d) * 1.6 + exp(-d * d * 4.) * .5) * smoothstep(1.1, .8, d), 0.);
}`;

// Before the hole: the cover, the time on the rim of its shadow, the lace.
const FRONT_FS = `${SCENE_HEAD}${ART}${HOLE}
in vec2 vP;
uniform float uProgress, uSpin, uFlash, uLoud, uLace, uGrip;
void main() {
  vec2 q = (vP - uCenter) / uHalf;
  float r = length(q);
  float px = fwidth(r);
  float turn = atan(q.x, -q.y);
  float at = fract(turn / TAU);
  float m = sqMetric(q);
  float w = fwidth(m);

  // The cover, its edge lit by the disk passing above and below.
  float inside = smoothstep(1. + w, 1. - w, m);
  vec3 col = cover(clamp(q, -1., 1.)) * mix(1., .55, smoothstep(.9, 1., m)) * inside;
  float rim = exp(-pow((m - 1.) / max(.009, w), 2.));
  float lit = .3 + .7 * abs(q.y) + .5 * uLoud;
  col += heat(.62 + .3 * abs(q.y)) * rim * lit * .8;
  // The light it holds back: nothing of the disk shows through the shadow.
  float shade = max(inside, smoothstep(1.2, 1.02, m) * .9);

  // Time: a hair of light on the shadow's rim, white hot at its head.
  float ring = abs(r - PROGRESS_R);
  float past = smoothstep(.002, -.002, at - uProgress);
  float behind = max(uProgress - at, 0.);
  float tail = past * exp(-behind * 16.);
  float fine = max(.0055, px * .8);
  float line = exp(-pow(ring / fine, 2.));
  float q4 = abs(fract(at * 4. + .5) - .5) / 4. * TAU * PROGRESS_R;
  float mark = exp(-pow(q4 / .008, 2.)) * smoothstep(.035, .02, ring);
  col += heat(.45 + .5 * tail) * line * (.1 + .85 * past + 1.3 * tail);
  col += vec3(1., .62, .3) * mark * .5;
  col += heat(.6) * exp(-ring * 26.) * past * .13;
  float ha = uProgress * TAU;
  float head = length(q - PROGRESS_R * vec2(sin(ha), -cos(ha)));
  col += vec3(1., .93, .8) * (smoothstep(.034, .018, head) * 1.9) + heat(.7) * exp(-head * 17.) * (.7 + .5 * uFlash);

  // The lace: two threads drawn round the hole, parted by the highs.
  if (uLace > .5) {
    float k = fract((turn + uSpin * .6 - uGrip * 1.6) / TAU);
    float lv = laceBand(k);
    float glint = .5 + .5 * sin(k * 700. + uTime * 9.);
    for (int i = 0; i < 2; i++) {
      float th = float(i) * 2. - 1.;
      float d = abs(r - LACE_R - th * lv * RING_DOT * 2.6);
      float wide = max(.005 + .006 * lv, px * .8);
      col += heat(.5 + .5 * lv) * exp(-pow(d / wide, 2.)) * (.1 + (1.1 + .9 * glint) * lv);
    }
  }
  col *= mix(calm(vP, .3), 1., inside);
  frag = vec4(col, shade);
}`;

/** Smooth noise that repeats every 256 texels, made once from a fixed seed. */
function noiseTexture(gl) {
  const N = 256;
  let seed = 618;
  const rand = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  const raw = Float32Array.from({ length: N * N }, rand);
  const data = new Uint8Array(N * N);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      // A light blur, wrapped, so linear reads have no lattice to show.
      let sum = 0;
      for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) sum += raw[((y + j + N) % N) * N + ((x + i + N) % N)] * (i || j ? (i && j ? 1 : 2) : 4);
      data[y * N + x] = Math.max(0, Math.min(255, (((sum / 16 - 0.5) * 1.9 + 0.5) * 255)));
    }
  }
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, N, N, 0, gl.RED, gl.UNSIGNED_BYTE, data);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  return tex; // repeats: the default wrap
}

// The thread round the window. It is one thin line; all that is odd about it
// is done to its light on the way here. Between it and us masses go round,
// three small ones always and a heavier pair after a blow, and near one the
// light comes from where a lens equation says, not from where it is seen:
// the line parts, runs round the mass on both sides and closes behind it.
const EDGE_FS = `${HEADER}${DOT_COMMON}${SLOTS}${EDGE}${HOLE}
in vec2 vAt, vP, vIn;
in vec4 vWave;
uniform vec2 uStage;
uniform float uTime, uBeaming;
out vec4 frag;
// Bends the light seen at "at" past a mass at "place", whose ring is "ring" px.
vec2 past(vec2 at, float place, float aside, float ring) {
  float x = at.x - place;
  vec2 d = vec2(x - uEdgeLong * floor(x / uEdgeLong + .5), at.y - aside);
  return -d * ring * ring / (dot(d, d) + ring * ring * .02 + .01);
}
void main() {
  float u = uEdgeUnit;
  float px = fwidth(vAt.y);
  vec2 at = vec2(vAt.x, vAt.y - vWave.x);
  vec2 from = at;
  // Small ones, each at its own pace. The lows weigh on them.
  float weigh = (5.5 + 4. * uEdgeFeel.x + 2.5 * uEdgeFeel.y) * u * min(uEdgeLevel, 1.2);
  for (int i = 0; i < 3; i++) {
    float k = float(i);
    float place = uEdgeLong * fract(.13 + k * .37 + uTime * (.0083 + .0026 * k));
    from += past(at, place, 1.5 * u * sin(uTime * .3 + k * 2.), weigh * (.75 + .25 * sin(uTime * .21 + k * 1.7)));
  }
  float heavy = 0.;
  for (int i = 0; i < ${MAX_RUNS}; i++) {
    vec4 m = uEdgeRuns[i];
    if (m.y < .02) continue;
    from += past(at, m.x, 3. * u, 17. * u * sqrt(m.y));
    heavy = max(heavy, vWave.w);
  }
  float d = from.y / sqrt(1. + vWave.y * vWave.y);
  // The side that comes toward us is the brighter one, as on the disk.
  float toward = 1. + uBeaming * 1.4 * (vP.x / uStage.x * 2. - 1.);
  // Gas on the move: never quite even.
  float s = from.x / u;
  float grain = .72 + .3 * sin(s * .045 - uTime * 2.1) * sin(s * .013 - uTime * .7) + .25 * (hash12(vec2(floor(s * .5 - uTime * 40.), 3.)) - .5);
  float power = (.3 + .4 * uEdgeFeel.y + .75 * uEdgeFeel.x + .8 * heavy + .3 * vWave.z) * toward * grain * uEdgeLevel;
  float thin = max(1.05 * u, px * .8);
  float core = exp(-d * d / (thin * thin));
  float body = exp(-abs(d) / (2.6 * u));
  float halo = exp(-abs(d) / (9. * u));
  // Light that has been once round the hole: the same line, thinner, inside it.
  float again = exp(-pow((d - 6.5 * u) / (thin * .8), 2.));
  vec3 col = heat(.62 + .4 * min(power, 1.)) * core * 1.5 + heat(.5) * body * .4 + heat(.28) * halo * .16 + heat(.45) * again * .28;
  frag = vec4(col * power, 0.);
}`;

export function tonScene(kit) {
  const { gl, prefs, use, program } = kit;
  const hole = program(FULL_VS, HOLE_FS);
  const sparks = program(SPARK_VS, SPARK_FS);
  const front = program(PLANE_VS, FRONT_FS);
  const edge = program(EDGE_BAND_VS, EDGE_FS);
  const lay = program(FULL_VS, LAYER_FS);
  const noise = noiseTexture(gl);
  const bands = createBands(kit);
  const layer = createLayer(kit);
  const plucks = new Float32Array(16);
  let flow = 40;
  let highs = 0;

  return {
    release: layer.release,
    edge(v) {
      const p = use(edge);
      gl.uniform1f(p.u.uTime, v.time);
      gl.uniform1f(p.u.uBeaming, prefs.tonBeaming);
      kit.edgeBand(p, 40 * kit.edge.unit, 74 * kit.edge.unit);
    },
    draw(v) {
      const { st, half, g } = v;
      const { audio } = kit;
      const detail = Math.max(0.35, Math.min(1, prefs.sceneDetail));
      bands.update(v);
      flow += v.dt * (0.8 + 1.5 * audio.bands[1] * g.mid + 0.6 * v.flash);
      const slot = eqSlot(st);
      const inner = (slot.inner || st.half * 1.95) / half;
      const span = Math.max(1.6, slot.span / half);
      const edge = Math.max(3.4, Math.min(8, inner + span * 1.08));
      // It leans over and back so slowly that it's only ever seen to have moved.
      const tilt = ((prefs.tonTilt + 1.6 * Math.sin(v.time * 0.06)) * Math.PI) / 180;
      const now = Math.min(1.2, (audio.bands[2] * 0.5 + audio.hitPulse[2] * 0.8) * g.high);
      highs += (now - highs) * (1 - Math.exp(-(now > highs ? 18 : 3.5) * v.dt));

      const [W, H] = kit.size();
      // Gas is soft: three quarters of the stage's resolution is all of it.
      const part = 0.25 + 0.5 * detail;
      layer.begin(Math.max(2, Math.round(W * part)), Math.max(2, Math.round(H * part)));
      gl.disable(gl.BLEND);
      let p = use(hole);
      if (!setRay(gl, p, v)) return;
      textures(gl, [[p.u.uBands, bands.tex], [p.u.uNoise, noise], [p.u.uHistory, v.histTex]]);
      gl.uniform1f(p.u.uDetail, detail);
      gl.uniform1f(p.u.uTilt, tilt);
      // A kick tightens the hole's grip for a moment.
      gl.uniform1f(p.u.uLens, prefs.tonLens * (1 + 0.035 * v.flash));
      gl.uniform1f(p.u.uBeaming, prefs.tonBeaming);
      gl.uniform1f(p.u.uStars, prefs.tonStars ? 1 : 0);
      gl.uniform1f(p.u.uEdge, edge);
      gl.uniform2f(p.u.uSpan, inner, span);
      gl.uniform1f(p.u.uBass, Math.min(1.4, audio.bands[0] * g.low));
      gl.uniform1f(p.u.uLoud, v.loud);
      gl.uniform1f(p.u.uFlash, v.flash);
      gl.uniform1f(p.u.uMidsOn, prefs.dotEq ? 1 : 0);
      gl.uniform1f(p.u.uCrown, prefs.dotRing ? 1 : 0.35);
      gl.uniform1f(p.u.uHead, v.histHead);
      gl.uniform1f(p.u.uEchoGain, prefs.dotEcho ? g.I : 0);
      gl.uniform4fv(p.u.uWaves, v.waves);
      gl.uniform1f(p.u.uWaveCount, v.waveCount);
      for (let i = 0; i < 4; i++) {
        plucks[i * 4] = v.plucks[i * 4] / half;
        plucks[i * 4 + 1] = v.plucks[i * 4 + 1];
      }
      gl.uniform4fv(p.u.uPlucks, plucks);
      gl.uniform1f(p.u.uFlow, flow);
      gl.uniform1f(p.u.uHighNow, highs);
      gl.uniform1f(p.u.uSky, v.time * 0.014 + v.grip * 0.06);
      gl.uniform1f(p.u.uGrip, v.grip);
      kit.full();
      kit.toScene();

      gl.enable(gl.BLEND);
      p = use(lay);
      textures(gl, [[p.u.uLayer, layer.tex]]);
      kit.full();

      if (prefs.dotAir) {
        const eye = kit.eye(v);
        const x = eye[0] - (st.cx - st.w / 2);
        const y = eye[1] - (st.h / 2 - st.cy);
        const far = Math.hypot(x, y, eye[2]);
        p = use(sparks);
        gl.uniform2f(p.u.uCenter, st.cx, st.cy);
        gl.uniform3f(p.u.uLook, x / far, y / far, eye[2] / far);
        gl.uniform1f(p.u.uHalf, half);
        gl.uniform1f(p.u.uTilt, tilt);
        gl.uniform1f(p.u.uFlow, flow);
        gl.uniform1f(p.u.uGrip, v.grip);
        gl.uniform1f(p.u.uEdge, edge);
        gl.uniform1f(p.u.uFlash, v.flash);
        gl.uniform1f(p.u.uDot, Math.max(1, Math.min(2.2, half * 0.012)));
        gl.uniform1fv(p.u.uHighs, v.highSpec);
        gl.uniform4f(p.u.uAvoid, v.avoid[0], v.avoid[1], v.avoid[2], v.avoid[3]);
        kit.dots(p, Z.cover, SPARKS);
        kit.stats.motes = SPARKS;
      } else kit.stats.motes = 0;
      kit.drawClock(v.relief);

      p = use(front);
      setArt(gl, p, v, [[p.u.uBands, bands.tex]]);
      setPlace(gl, p, v);
      gl.uniform1f(p.u.uProgress, v.progress);
      gl.uniform1f(p.u.uSpin, v.spin);
      gl.uniform1f(p.u.uGrip, v.grip);
      gl.uniform1f(p.u.uFlash, v.flash);
      gl.uniform1f(p.u.uLoud, v.loud);
      gl.uniform1f(p.u.uLace, prefs.dotLace ? 1 : 0);
      const back = half * 2.1;
      kit.plane(p, Z.cover, st.cx - back, st.cy - back, st.cx + back, st.cy + back);
    },
  };
}
