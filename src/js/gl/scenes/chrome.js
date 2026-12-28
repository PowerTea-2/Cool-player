// Chrome: liquid silver in a black studio. Everything on the stage is one
// polished metal, raymarched, and all there is to see in it is the room:
// three white softboxes and the dark around them. No colour but the cover's.
//
//   field      a pool of dark metal standing behind the stage; each kick
//              rolls a swell across it, seen only as the lights bending
//   equalizer  rods rising out of a stream of metal, by the mids, each with
//              a droplet holding its peak
//   cover      the picture under glass in a poured bezel
//   progress   a wire that thickens where the track has been, a bead of
//              mercury on its end
//   crown      ferrofluid: spikes the lows pull out of a ring of metal
//   lace       two fine wires that shiver with the highs
//   edge       a bead of the metal lying along the window's frame. The wave
//              is how much of it there is: it gathers into bulges that run
//              round, and its skin draws it smooth
//
// The pointer is a magnet: the spikes, the rods and the droplets nearest it
// are drawn out toward it, and the pool swells under it.

import { ART, DOT_COMMON, FULL_VS, HEADER, LAYER_FS, RAY_HEAD, SLOTS, Z, createBands, createLayer, eqSlot, setArt, setRay, textures } from "./common.js";
import { EDGE_BAND_VS, PLANE_VS } from "../stageShaders.js";
import { EDGE } from "../edges.js";
import { HAND } from "../hand.js";

/**
 * The studio, for a direction with y up: how bright the room is that way.
 * One wide softbox overhead, a tall strip to the left, a broader and weaker
 * panel to the right, a low kicker behind the camera. Everything else is
 * black, which is what makes the metal read as polished.
 */
export const STUDIO = `
uniform float uKey;
// blur: how much of the room one pixel of a small or distant piece takes in.
float softbox(vec3 d, vec3 n, vec2 size, float soft) {
  float k = dot(d, n);
  if (k <= .02) return 0.;
  vec3 u = normalize(cross(vec3(0., 1., .001), n));
  vec2 p = vec2(dot(d, u), dot(d, cross(n, u))) / k;
  vec2 e = smoothstep(size + soft, size - soft, abs(p));
  // Hotter in the middle, where the lamp is.
  return e.x * e.y * (.66 + .34 * exp(-dot(p / size, p / size) * 1.4)) * smoothstep(.02, .2, k);
}
float studio(vec3 d, float blur) {
  // Black felt, and the little the lamps leave on the ceiling and the walls.
  float c = .012 + .13 * smoothstep(-.1, .95, d.y) + .09 * smoothstep(.4, 1., abs(d.x)) + .05 * smoothstep(.2, -1., d.y);
  c += 1.7 * softbox(d, vec3(0., .8, .6), vec2(1.7, .5), .06 + blur);
  c += 1.45 * softbox(d, vec3(-.9285, .0928, .3595), vec2(.42, 1.3), .05 + blur);
  c += .8 * softbox(d, vec3(.8842, .1965, .4237), vec2(.55, 1.), .2 + blur);
  c += .55 * softbox(d, vec3(.1, -.7, .7071), vec2(1.3, .16), .06 + blur);
  return c * uKey;
}
float studio(vec3 d) { return studio(d, 0.); }
`;

const METAL_FS = `${RAY_HEAD}${STUDIO}
uniform float uPixel;             // CSS px per pixel of this pass
uniform float uSpin, uPump, uProgress, uFlash, uRelief, uFlow, uBass;
uniform float uCrown, uLace, uEq;  // 0 leaves the layer out
uniform vec4 uSlot;                // equalizer: offset x, y from the cover, inner, span; half-sizes
uniform float uEqZ;                // its depth, half-sizes
uniform float uEqK;                // its plane's scale
uniform vec4 uPlucks[4];
uniform vec4 uWaves[6];
uniform float uWaveCount;
uniform vec4 uDrops[6];            // droplets: place, radius; half-sizes
uniform vec3 uMagnet;              // the pointer from the cover, y up, half-sizes; its pull
uniform vec2 uMagnetEq;            // from the equalizer's middle line, in its own half-sizes
uniform float uGrip;               // of the spin, what a hand gave it

float smin(float a, float b, float k) {
  float h = max(k - abs(a - b), 0.) / k;
  return min(a, b) - h * h * k * .25;
}
float seg(vec3 p, vec3 a, vec3 b, float ra, float rb) {
  vec3 pa = p - a, ba = b - a;
  float h = clamp(dot(pa, ba) / dot(ba, ba), 0., 1.);
  return length(pa - ba * h) - mix(ra, rb, h * h * (3. - 2. * h));
}

// ---- the stage: bezel, progress, crown, lace. y up.
float gPart;  // 1 polished, less where the metal is left dull
float gLit;   // the played part of the progress: it carries some light itself
float gThick; // about how round it is there: the radius of its smallest curve
// What a kick leaves on the metal at distance r: a front of surface tension
// with smaller ones running behind it.
float tension(float r) {
  float h = 0.;
  for (int i = 0; i < 6; i++) {
    if (float(i) >= uWaveCount) break;
    float x = (r - uWaves[i].x / uHalf) / .5;
    h += cos(x * 5.) * exp(-x * x * (x > 0. ? 3. : .6)) * uWaves[i].y;
  }
  return h;
}
// Both worked out once per pixel: the front where it crosses the metal, and
// whether a droplet is near enough to matter there.
float gSwell;
bool gLoose;
float gRodPull;  // the magnet's pull along this side's rods, 0 on the other
float stageMap(vec3 p) {
  float r = length(p.xy);
  float turn = atan(p.x, p.y);
  float at = fract(turn / TAU);

  // Bezel: a fat poured lip and a fine bead inside it.
  float m = sqMetric(p.xy);
  // Poured, and never quite set: slow bulges travel round it.
  float pour = (sin(turn * 3. + uTime * .5) + .7 * sin(turn * 5. - uTime * .37)) * .009 * uFlow;
  float lip = length(vec2(m - 1.1 - pour * .5, (p.z - .01) * .92)) - (.084 + pour + .016 * gSwell);
  float bead = length(vec2(m - 1.006, p.z - .05)) - .018;
  float d = smin(lip, bead, .035);
  gPart = 1.;
  gLit = 0.;
  gThick = .06;

  // Progress: a wire, thick and bright up to the playhead.
  float past = smoothstep(.004, -.004, at - uProgress);
  float wire = length(vec2(r - PROGRESS_R, p.z)) - mix(.008, .026, past);
  float ha = uProgress * TAU;
  wire = smin(wire, length(p - vec3(sin(ha) * PROGRESS_R, cos(ha) * PROGRESS_R, .035)) - .056, .05);
  if (wire < d) {
    float bead = smoothstep(.09, .06, length(p.xy - PROGRESS_R * vec2(sin(ha), cos(ha))));
    gThick = mix(.02, .05, bead);
    gPart = mix(.3, 1., max(past, bead));
    gLit = max(past, bead);
  }
  d = min(d, wire);

  // Crown: spikes drawn out of a ring of metal.
  if (uCrown > .5) {
    float lap = (turn - uSpin) / TAU;
    float k = floor(lap * 36. + .5);
    float lv = crownBand(fract(k / 36.));
    float ak = (k / 36.) * TAU + uSpin;
    vec2 toHand = vec2(sin(ak), cos(ak)) * 1.55 - uMagnet.xy;
    lv = min(lv + uMagnet.z * exp(-dot(toHand, toHand) * 1.6), 1.25);
    float da = turn - ak;
    vec3 q = vec3(r * sin(da), r * cos(da), p.z);
    float breath = sin(turn * 5. + uTime * .7) * sin(turn * 3. - uTime * .43);
    float base = LOWS_R + .035 + uPump * .05;
    float body = length(vec2(r - base, p.z)) - (.052 + .024 * uBass + .02 * breath * uFlow + .03 * gSwell);
    float pull = lv * (CROWN_R - LOWS_R + .06) * mix(.7, 1.1, clamp(uFlow, 0., 2.) * .5);
    float spike = seg(q, vec3(0., base, 0.), vec3(0., base + .015 + pull, (.02 + lv * .46) * uRelief), .068 + .014 * lv, .017 + .02 * lv);
    // At the end of a long spike a drop is about to let go.
    float drop = length(q - vec3(0., base + .05 + pull * 1.12, (.05 + lv * .58) * uRelief)) - .034 * smoothstep(.45, .8, lv);
    float crown = smin(body, min(spike, drop > 0. || lv > .45 ? drop : 1.), .09);
    // Droplets come off the ring, wander and are taken back: near it, or
    // near each other, the surfaces reach out and join.
    if (gLoose) {
      float loose = 1.;
      for (int i = 0; i < 6; i++) loose = smin(loose, length(p - uDrops[i].xyz) - uDrops[i].w, .12);
      crown = smin(crown, loose, .2);
    }
    if (crown < d) { gPart = 1.; gLit = 0.; gThick = mix(.06, .026, clamp((r - base) * 4., 0., 1.)); }
    d = min(d, crown);
  }

  // Lace: two wires, parted by the highs and shivering with them.
  if (uLace > .5) {
    float k = fract((turn + uSpin * .6 - uGrip * 1.6) / TAU);
    // Smoothed, so the wires bend and never kink.
    float lv = (laceBand(k - .007) + 2. * laceBand(k) + laceBand(k + .007)) * .25;
    float shiver = sin(turn * 84. + uTime * 31.) * lv * lv * .012;
    float away = lv * RING_DOT * 2.6;
    float th = .012 + .012 * lv;
    float a = length(vec2(r - LACE_R - uPump * .03 - away - shiver, p.z - lv * .5 * uRelief)) - th;
    float b = length(vec2(r - LACE_R - uPump * .03 + away - shiver, p.z - lv * .4 * uRelief)) - th;
    float lace = min(a, b);
    if (lace < d) { gPart = .9; gLit = 0.; gThick = th * 1.6; }
    d = min(d, lace);
  }
  return d;
}

// ---- the equalizer: q is in its own plane's half-sizes, x out from the middle.
const float ROD = .225;  // from one rod to the next
float rod(vec3 q, float i) {
  float x = (i + .5) * ROD;
  float u = x / uSlot.w;
  float edge = smoothstep(1.3, .96, u);
  float idle = .05 + .03 * sin(i * .55 - uTime * .9) * uFlow;
  float lv = midBand(u) * edge;
  float pl = 0.;
  for (int k = 0; k < 4; k++) {
    float w = (x - uPlucks[k].x) / .3;
    pl += exp(-w * w) * uPlucks[k].y;
  }
  float hold = (x - uMagnetEq.x) / .42;
  lv = min(lv + pl * .22 + gRodPull * exp(-hold * hold), 1.15);
  float up = idle + lv * (EQ_TALL - .08);
  float fwd = (.06 + lv * .3) * uRelief;
  // A polished pin, upright, standing out of the stream further the louder it is.
  float d = seg(q, vec3(x, -up * .8, fwd), vec3(x, up, fwd), .074, .066);
  float pk = midPeak(u) * edge;
  if (pk > .05) {
    float s = .05 * smoothstep(.05, .15, pk);
    d = min(d, length(q - vec3(x, max(up + .14, pk * EQ_TALL + .06), fwd + .1 * uRelief)) - s);
  }
  return d;
}
float eqMap(vec3 p) {
  gRodPull = uMagnet.z * .75 * exp(-uMagnetEq.y * uMagnetEq.y * .5) * step(0., (p.x - uSlot.x) * uMagnet.x);
  vec3 q = vec3(abs(p.x - uSlot.x) - uSlot.z, p.y - uSlot.y, p.z - uEqZ);
  float i = max(0., floor(q.x / ROD));
  float side = fract(q.x / ROD) < .5 ? -1. : 1.;
  float d = rod(q, i);
  if (i + side >= 0.) d = min(d, rod(q, i + side));
  // The stream they rise from.
  float wave = (sin(q.x * 2.3 - uTime * 1.1) * .03 + sin(q.x * 5.1 + uTime * .8) * .012) * uFlow;
  float fat = .1 + .035 * uBass + .05 * gSwell + .02 * sin(q.x * 3.7 + uTime * .6) * uFlow;
  float stream = length(vec3(q.x - max(q.x, .03), q.y - wave - .05 * gSwell, q.z * .8)) - max(fat, .05);
  return smin(d, stream, .15);
}

bool gEq;
float map(vec3 p) { return gEq ? eqMap(p) : stageMap(p); }
vec3 normalAt(vec3 p, float e) {
  vec2 k = vec2(1., -1.);
  return normalize(k.xyy * map(p + k.xyy * e) + k.yyx * map(p + k.yyx * e) + k.yxy * map(p + k.yxy * e) + k.xxx * map(p + k.xxx * e));
}

vec3 gRo, gRd;
float gPx;  // a pixel's width at distance 1

// Coverage and brightness of the nearest metal between a and b along the ray.
vec2 march(float a, float b, int steps, float careful) {
  float t = a, best = 1e3, at = a;
  for (int i = 0; i < steps; i++) {
    float d = map(gRo + gRd * t);
    float w = d / (gPx * t);
    if (w < best) { best = w; at = t; }
    if (w < .25 || t > b) break;
    t += d * careful;
  }
  if (best > 1.) return vec2(0.);
  float cover = clamp(1.15 - best, 0., 1.);
  vec3 p = gRo + gRd * at;
  vec3 N = normalAt(p, max(.0015, gPx * at * .6));
  float part = 1., thick = .075, lit = 0.;
  if (!gEq) {
    map(p);
    part = gPart;
    thick = gThick;
    lit = gLit;
  }
  // A pixel that spans much of a curve sees that much of the room at once.
  float blur = clamp(gPx * at / thick * 1.1, 0., 1.2);
  vec3 R = reflect(gRd, N);
  float glance = pow(1. - max(dot(N, -gRd), 0.), 5.);
  float light = studio(R, blur);
  // What it mirrors may be more metal: that shows the room a second time.
  if (uDetail > .6) {
    float s = .03;
    float shade = 1.;
    bool hit = false;
    for (int i = 0; i < 14; i++) {
      float d = map(p + N * .012 + R * s);
      shade = min(shade, .35 + 9. * d / s);
      if (d < .002) { hit = true; break; }
      s += max(d, .008);
      if (s > .7) break;
    }
    if (hit) {
      vec3 N2 = normalAt(p + N * .012 + R * s, .004);
      light = studio(reflect(R, N2), blur + .1) * .72;
    } else light *= clamp(shade, .35, 1.);
  }
  light = light * mix(.93, 1.05, glance) * mix(1., part, .85) + .42 * lit;
  // Lit harder on a kick, as if the lamps surged.
  return vec2(light * (1. + .25 * uFlash), cover);
}

void main() {
  gRo = (uEye - uHub) / uHalf;
  gRd = rayDir();
  gPx = uPixel / uHalf / length(gRo);
  float light = 0., alpha = 0.;

  // Behind: the equalizer's slab.
  if (uEq > .5) {
    float zNear = uEqZ + .75 * max(uRelief, .15), zFar = uEqZ - .12;
    float a = (zNear - gRo.z) / gRd.z, b = (zFar - gRo.z) / gRd.z;
    vec3 pa = gRo + gRd * a, pb = gRo + gRd * b;
    vec2 ys = vec2(min(pa.y, pb.y), max(pa.y, pb.y)) - uSlot.y;
    if (ys.x < EQ_TALL + .25 && ys.y > -.85 && max(abs(pa.x - uSlot.x), abs(pb.x - uSlot.x)) > uSlot.z - .1) {
      gEq = true;
      gSwell = tension(max(abs(pa.x - uSlot.x), uSlot.z) / uEqK);
      vec2 hit = march(a, b, int(mix(34., 60., uDetail)), .8);
      vec3 at = gRo + gRd * a;
      vec2 rest = vec2(uCenter.x + at.x * uHalf / uEqK, uCenter.y - at.y * uHalf / uEqK);
      float reflectSide = mix(.55, 1., smoothstep(-.12, .12, ys.y));
      light = hit.x * reflectSide * calm(rest, .16);
      alpha = hit.y;
    }
  }

  // In front: the stage's ring of metal.
  {
    float zNear = .62 * max(uRelief, .15) + .1, zFar = -.1;
    float a = (zNear - gRo.z) / gRd.z, b = (zFar - gRo.z) / gRd.z;
    vec2 pa = (gRo + gRd * a).xy, pb = (gRo + gRd * b).xy;
    float reach = max(length(pa), length(pb));
    vec2 ab = pb - pa;
    float close = length(pa + ab * clamp(-dot(pa, ab) / max(dot(ab, ab), 1e-6), 0., 1.));
    if (close < LACE_R + .2 && reach > .9) {
      gSwell = tension((close + reach) * .5);
      gLoose = false;
      for (int i = 0; i < 6; i++) {
        vec2 to = uDrops[i].xy - pa;
        to -= ab * clamp(dot(to, ab) / max(dot(ab, ab), 1e-6), 0., 1.);
        gLoose = gLoose || dot(to, to) < (uDrops[i].w + .24) * (uDrops[i].w + .24);
      }
      gEq = false;
      vec2 hit = march(a, b, int(mix(44., 84., uDetail)), .72);
      light = mix(light, hit.x, hit.y);
      alpha = max(alpha, hit.y);
    }
  }
  frag = vec4(vec3(light) * alpha, alpha);
}`;

// The pool behind the stage: a sheet of dark metal, nearly still. Its slope
// is worked out here, so it needs no marching.
const POOL_FS = `${HEADER}${DOT_COMMON}${SLOTS}${STUDIO}
in vec2 vP;
uniform vec2 uCenter;
uniform vec3 uFrom;      // the camera from the cover, half-sizes
uniform float uHalf, uTime, uFlow, uBass, uLoud;
uniform vec4 uWaves[6];
uniform float uWaveCount;
uniform vec4 uAvoid;
uniform sampler2D uHistory;
uniform float uHead, uEchoGain, uEchoReach;
out vec4 frag;
${HAND}

// Broad folds, as in poured metal: height at p, half-sizes. They lie round
// the cover and the two sides mirror each other, as the stage's own do.
float folds(vec2 p) {
  float t = uTime * .06;
  float x = sqrt(p.x * p.x + .5);
  float r = length(vec2(p.x * .8, p.y));
  float lean = .7 * sin(x * .55 + p.y * .42 + t) + .4 * sin(p.y * .7 - x * .3 - t * 1.4);
  float h = sin(r * 1.35 + lean * 1.1 - t) * .62 + sin(x * .5 - p.y * .8 + lean + t * .7) * .4;
  return h * (.5 + .5 * uFlow);
}
float ripples(float r) {
  float h = 0.;
  for (int i = 0; i < 6; i++) {
    if (float(i) >= uWaveCount) break;
    float x = (r - uWaves[i].x / uHalf) / .42;
    float back = x + 1.9;
    h += (exp(-x * x) - .4 * exp(-back * back)) * uWaves[i].y;
  }
  return h * .3;
}
float height(vec2 p) {
  float r = length(p);
  float h = folds(p) + ripples(r) + uBass * .16 * exp(-r * r / 10.);
  float age = (r - 1.5) / uEchoReach;
  if (uEchoGain > 0. && age > 0. && age < .96) {
    float bandAt = abs(atan(p.x, p.y)) / 3.1415927;
    float e = textureLod(uHistory, vec2((bandAt * 63. + .5) / 64., uHead - age), 0.).r;
    h += e * e * uEchoGain * smoothstep(0., .06, age) * pow(1. - age, 1.4) * .025;
  }
  return h;
}
void main() {
  vec2 p = (vP - uCenter) / uHalf;
  vec2 e = vec2(.03, 0.);
  vec3 N = normalize(vec3(height(p - e.xy) - height(p + e.xy), -(height(p - e.yx) - height(p + e.yx)), .06 / 1.15));
  // A click's ring and the swell the pointer raises: the lights bend over them.
  vec2 swell = -(vP - uHand.xy) / (uReach * .55) * byHand(vP, .75) * (.45 + .5 * uHand.w) + tapWaves(vP).yz * .9;
  N = normalize(N + vec3(-swell.x, swell.y, 0.) * .55);
  vec3 V = normalize(uFrom - vec3(p.x, -p.y, -6.));
  // The strip light stands on both sides here, so neither half goes dark.
  vec3 R = reflect(-V, N);
  float light = studio(vec3(-abs(R.x), R.yz), .07);
  float r = length(p);
  // Kept low behind the cover, and dying away toward the edges.
  float keep = smoothstep(1., 2.6, r) * exp(-max(r - 2.6, 0.) * .42);
  vec2 cd = max(uAvoid.xy - vP, vP - uAvoid.zw);
  float still = mix(.2, 1., clamp(max(cd.x, cd.y) / 120., 0., 1.));
  frag = vec4(vec3(light * (.3 + .6 * light) * keep * still * (.25 + .08 * uLoud)), 1.);
}`;

// The cover under its glass.
const PICTURE_FS = `${HEADER}${DOT_COMMON}${SLOTS}${ART}${STUDIO}
in vec2 vP;
uniform vec2 uCenter;
uniform vec3 uFrom;
uniform float uHalf;
out vec4 frag;
void main() {
  vec2 q = (vP - uCenter) / uHalf;
  float m = sqMetric(q);
  float w = fwidth(m);
  float inside = smoothstep(1.02 + w, 1.02 - w, m);
  // A shadow round the bezel sets it off from the pool.
  float shadow = exp(-max(m - 1.05, 0.) * 5.) * .85 * smoothstep(1.95, 1.3, length(q));
  vec3 col = cover(clamp(q, -1., 1.)) * mix(1., .5, smoothstep(.86, 1., m));
  // The glass is barely domed: the overhead box shows as a long pale edge.
  vec3 N = normalize(vec3(q.x * .5 * m * m, -q.y * .5 * m * m, 1.));
  float gloss = studio(reflect(-normalize(uFrom - vec3(q.x, -q.y, 0.)), N));
  col = col * .92 + gloss * .035;
  frag = vec4(col * inside, max(inside, shadow));
}`;

// The bead along the window's frame. Its outer side stays by the frame and its
// inner side is the wave, so a crest is a place where more metal has gathered.
const EDGE_FS = `${HEADER}${DOT_COMMON}${EDGE}${STUDIO}
in vec2 vAt, vP, vIn;
in vec4 vWave;
uniform vec2 uStage;
uniform float uTime;
out vec4 frag;
void main() {
  float px = fwidth(vAt.y);
  float outer = 2. * uEdgeUnit - uEdgeLies;
  float wide = vWave.x - outer;
  // Its skin holds it together: however little there is, it never parts.
  float least = 4.5 * uEdgeUnit;
  float held = sqrt(wide * wide + least * least);
  float thick = .5 * (wide + held);
  float swells = vWave.y * .5 * (1. + wide / held);  // how fast it thickens along the way
  float r = thick * .5;
  float x = (vAt.y - outer - r) / r;
  float cov = smoothstep(r + px * .7, r - px * .7, abs(vAt.y - outer - r));
  vec3 col = vec3(0.);
  if (cov > 0.) {
    float nz = sqrt(max(0., 1. - x * x));
    vec2 way = vec2(vIn.y, -vIn.x);
    // Lengthwise it slopes far less than across: told more plainly than it is,
    // so the lights pinch at its necks and pool on its bulges.
    vec2 n = vIn * x - way * swells * (.6 + .4 * x) * 3.2;
    vec3 N = normalize(vec3(n.x, -n.y, max(nz, .04)));
    // Seen from in front of the window's middle, so no two places on the
    // frame hold quite the same piece of the room.
    vec3 V = normalize(vec3((uStage * .5 - vP) * vec2(1., -1.) / uStage.y * .9, 1.));
    vec3 R = reflect(-V, N);
    // Turned toward the frame it lies in the dark between the two.
    float in_shade = mix(.35, 1., smoothstep(-1., -.2, x));
    float light = studio(R, .05 + .4 * px / r);
    col = vec3(min(light * in_shade * (.82 + .3 * uEdgeFeel.x + .25 * vWave.w), 1.7));
  }
  // It stands clear of what is behind it by its shadow.
  float off = max(vAt.y - outer - thick, 0.);
  float shade = exp(-off / (6. * uEdgeUnit)) * .6;
  float shown = min(uEdgeLevel * 1.6, 1.);
  frag = vec4(col * cov, mix(shade, 1., cov)) * shown;
}`;

const TAU = Math.PI * 2;

export function chromeScene(kit) {
  const { gl, prefs, use, program } = kit;
  const metal = program(FULL_VS, METAL_FS);
  const pool = program(PLANE_VS, POOL_FS);
  const picture = program(PLANE_VS, PICTURE_FS);
  const edge = program(EDGE_BAND_VS, EDGE_FS);
  const lay = program(FULL_VS, LAYER_FS);
  const bands = createBands(kit);
  const layer = createLayer(kit);
  const from = [0, 0, 0];
  const plucks = new Float32Array(16);

  // Droplets. Each keeps a place round the ring and a height over it; the
  // ring pulls it back, a kick throws it off.
  const LOWS = 1.435;
  const drops = Array.from({ length: 6 }, (_, i) => ({ turn: (i / 6) * TAU + (i % 2) * 0.5, speed: (i % 2 ? -1 : 1) * (0.05 + 0.022 * i), out: 0.1, v: 0, drawn: 0, size: 0.06 + 0.011 * ((i * 3) % 5) }));
  const dropAt = new Float32Array(24);
  function pour(dt, kick, flow, relief, mx, my, pull) {
    for (let i = 0; i < drops.length; i++) {
      const d = drops[i];
      if (kick > 0.05 && d.out < 0.2) d.v += (0.5 + 0.9 * kick) * (0.55 + 0.45 * Math.sin(i * 2.4 + d.turn * 3));
      d.v += (-d.out * 2.6 - d.v * 1.1) * dt;
      d.out = Math.max(-0.02, Math.min(0.42, d.out + d.v * dt));
      d.turn += d.speed * (0.4 + 0.6 * flow) * dt;
      const r = LOWS + d.out;
      let x = Math.sin(d.turn) * r;
      let y = Math.cos(d.turn) * r;
      // Those within the magnet's reach come toward it, as far as the lace.
      const near = pull * Math.exp(-((x - mx) ** 2 + (y - my) ** 2) * 1.1);
      d.drawn += (Math.min(0.8, near) - d.drawn) * (1 - Math.exp(-dt * 4));
      x += (mx - x) * d.drawn;
      y += (my - y) * d.drawn;
      const far = Math.max(1, Math.hypot(x, y) / 1.9);
      dropAt[i * 4] = x / far;
      dropAt[i * 4 + 1] = y / far;
      dropAt[i * 4 + 2] = (0.04 + d.out * 0.6) * relief;
      dropAt[i * 4 + 3] = d.size;
    }
  }

  return {
    release: layer.release,
    edge(v) {
      const p = use(edge);
      gl.uniform1f(p.u.uTime, v.time);
      gl.uniform1f(p.u.uKey, prefs.chromeKey);
      kit.edgeBand(p, 40 * kit.edge.unit, 60 * kit.edge.unit);
    },
    draw(v) {
      const { st, half, g, relief } = v;
      const detail = Math.max(0.35, Math.min(1, prefs.sceneDetail));
      bands.update(v);
      const flow = prefs.chromeFlow;

      // The metal first, on a target of its own; it goes over the cover.
      const [W, H] = kit.size();
      layer.begin(Math.max(2, Math.round(W * detail)), Math.max(2, Math.round(H * detail)));
      gl.disable(gl.BLEND);
      let p = use(metal);
      if (!setRay(gl, p, v)) return;
      const slot = eqSlot(st);
      const k = (v.camD - Z.eq) / v.camD;
      textures(gl, [[p.u.uBands, bands.tex]]);
      gl.uniform1f(p.u.uDetail, detail);
      gl.uniform1f(p.u.uPixel, st.w / (W * detail));
      gl.uniform1f(p.u.uKey, prefs.chromeKey);
      gl.uniform1f(p.u.uSpin, v.spin);
      gl.uniform1f(p.u.uPump, v.pump);
      gl.uniform1f(p.u.uProgress, v.progress);
      gl.uniform1f(p.u.uFlash, v.flash);
      gl.uniform1f(p.u.uRelief, relief);
      gl.uniform1f(p.u.uFlow, flow);
      gl.uniform1f(p.u.uBass, Math.min(1.4, kit.audio.bands[0] * g.low));
      gl.uniform1f(p.u.uCrown, prefs.dotRing ? 1 : 0);
      gl.uniform1f(p.u.uLace, prefs.dotLace ? 1 : 0);
      gl.uniform1f(p.u.uEq, prefs.dotEq ? 1 : 0);
      // Its plane lies back from the cover's, so it is drawn that much larger.
      gl.uniform1f(p.u.uEqK, k);
      gl.uniform1f(p.u.uEqZ, Z.eq / half);
      const ox = (st.cx - st.w / 2) * (k - 1);
      const oy = (st.h / 2 - slot.y) * k - (st.h / 2 - st.cy);
      gl.uniform4f(p.u.uSlot, ox / half, oy / half, (slot.inner / half) * k, (slot.span / half) * k);
      for (let i = 0; i < 4; i++) {
        plucks[i * 4] = (v.plucks[i * 4] / half) * k;
        plucks[i * 4 + 1] = v.plucks[i * 4 + 1];
      }
      gl.uniform4fv(p.u.uPlucks, plucks);
      gl.uniform4fv(p.u.uWaves, v.waves);
      gl.uniform1f(p.u.uWaveCount, v.waveCount);
      const { hand } = kit;
      const mx = (hand.at.cover[0] - st.cx) / half;
      const my = (st.cy - hand.at.cover[1]) / half;
      const pull = hand.here * (0.5 + 0.5 * hand.press);
      gl.uniform3f(p.u.uMagnet, mx, my, pull);
      gl.uniform2f(p.u.uMagnetEq, ((Math.abs(hand.at.eq[0] - st.cx) - slot.inner) / half) * k, ((hand.at.eq[1] - slot.y) / half) * k);
      gl.uniform1f(p.u.uGrip, v.grip);
      pour(v.dt, kit.audio.hitEvents[0] * g.low, flow, relief, mx, my, pull);
      gl.uniform4fv(p.u.uDrops, dropAt);
      kit.full();
      kit.toScene();

      const eye = kit.eye(v);
      from[0] = (eye[0] - (st.cx - st.w / 2)) / half;
      from[1] = (eye[1] - (st.h / 2 - st.cy)) / half;
      from[2] = eye[2] / half;
      gl.enable(gl.BLEND);
      if (prefs.chromeWall) {
        p = use(pool);
        gl.uniform2f(p.u.uCenter, st.cx, st.cy);
        gl.uniform3fv(p.u.uFrom, from);
        gl.uniform1f(p.u.uHalf, half);
        gl.uniform1f(p.u.uTime, v.time);
        gl.uniform1f(p.u.uFlow, flow);
        gl.uniform1f(p.u.uKey, prefs.chromeKey);
        gl.uniform1f(p.u.uBass, Math.min(1.4, kit.audio.bands[0] * g.low));
        gl.uniform1f(p.u.uLoud, v.loud);
        gl.uniform4fv(p.u.uWaves, v.waves);
        gl.uniform1f(p.u.uWaveCount, v.waveCount);
        gl.uniform4f(p.u.uAvoid, v.avoid[0], v.avoid[1], v.avoid[2], v.avoid[3]);
        textures(gl, [[p.u.uHistory, v.histTex]]);
        gl.uniform1f(p.u.uHead, v.histHead);
        gl.uniform1f(p.u.uEchoGain, prefs.dotEcho ? g.I : 0);
        gl.uniform1f(p.u.uEchoReach, (v.over * 0.72) / half);
        const m = v.over * 0.8;
        kit.plane(p, Z.field, -m, -m, st.w + m, st.h + m);
      }
      kit.motes(v);
      kit.drawClock(relief);

      p = use(picture);
      setArt(gl, p, v);
      gl.uniform2f(p.u.uCenter, st.cx, st.cy);
      gl.uniform3fv(p.u.uFrom, from);
      gl.uniform1f(p.u.uHalf, half);
      gl.uniform1f(p.u.uKey, prefs.chromeKey);
      const back = half * 1.95;
      kit.plane(p, Z.cover, st.cx - back, st.cy - back, st.cx + back, st.cy + back);

      p = use(lay);
      textures(gl, [[p.u.uLayer, layer.tex]]);
      kit.full();
    },
  };
}
