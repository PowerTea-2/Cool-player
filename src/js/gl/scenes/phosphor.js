// Phosphor: a laboratory oscilloscope built round the stage. One beam draws
// everything that moves, on a coating that goes on glowing after it has
// passed: a trace isn't replaced by the next one, it fades under it.
//
//   field      the far tube: a graticule, and on it the stereo figure, left
//              against right, one for each band, the lows' the widest
//   equalizer  two sweep units, the left channel's and the right's, with a
//              trace each for highs, mids and lows; the mids' spectrum is
//              the envelope around them
//   cover      the main tube, the picture as its raster
//   progress   the dial round it, 120 divisions and a pointer
//   crown      the waveform bent round the tube, left channel on the left
//              and right on the right, on strokes the lows drive outward
//   lace       a fine trace the highs shake
//   edge       a trace that follows the border of the glass. Two beams go
//              round it, half a lap apart, and write the wave as it stands
//              where they pass; between them it is only what still glows
//
// The pointer is a magnet held to the glass: every trace bends toward it. It
// also steers a beam of its own, bright while the button is down, and a click
// triggers all the sweeps at once.
//
// The traces are the signal itself: the engine's stereo samples under the
// playhead (audio.waveL and waveR), split into bands here. What the coating
// holds is kept in one texture laid out like the stage at rest, a channel
// for each depth, so trails stay put while the camera moves: red the main
// tube's plane, green the sweep units', blue the far tube's, and alpha the
// face of the glass itself, which no camera moves.

import { ART, SCENE_HEAD, Z, createBands, eqSlot, linear, setArt, setPlace, textures, FULL_VS, HEADER, DOT_COMMON, SLOTS, BANDS } from "./common.js";
import { EDGE_BAND_VS, PLANE_VS } from "../stageShaders.js";
import { EDGE, EDGE_POINTS } from "../edges.js";
import { HAND } from "../hand.js";
import { WAVE_SAMPLES } from "../../audioState.js";

const N = WAVE_SAMPLES;
const FIELD_SECS = 1.9; // the raster, top to bottom
const SHOWN = 384; // samples across a sweep; the rest leave room to find the trigger
const MARGIN = 0.25; // the coating runs past the window by this much each way
const LOW_HZ = 150;
const HIGH_HZ = 2500;
const HALF_LAP = EDGE_POINTS / 2; // of the edge's trace; a beam writes one half at a time

// The beam. Every instance is one stretch of a trace, from point(i) to
// point(i + 1); the fragment shader gives it a round, soft spot.
const BEAM_VS = `${HEADER}${DOT_COMMON}${SLOTS}${BANDS}
uniform sampler2D uWave;   // rows: whole signal, lows, mids, highs; r left, g right
uniform int uMode;
uniform vec4 uSheet;       // the coating's rest-screen x, y, w, h
uniform vec2 uCenter;
uniform float uHalf, uSpin, uPump, uSpot, uPower, uTime;
uniform vec4 uLane;        // sweep units: middle line, inner, span, a lane's height
uniform float uRow;        // which row of uWave
uniform float uGain;
uniform int uTrigger;      // the sample the sweep starts on
uniform vec4 uPlucks[4];
uniform vec4 uAvoid;
uniform int uFirst;        // a sweep: the first stretch it covers this frame, -1 for the whole
uniform float uHead;       // and where along it the beam stands at the end of the frame
uniform int uSide;         // stretches to a side of a sweep
uniform float uGrip;       // how far the ring has been turned by hand
uniform vec4 uStroke;      // the pointer's own beam, from and to
uniform vec2 uJoin;        // the border: how far each beam's last stretch ended from the wave there now
${EDGE}${HAND}
out vec2 vAt;              // along and across the stretch, px
flat out float vLen;
flat out float vPower;
flat out float vSpot;

vec2 wave(int i) { return texelFetch(uWave, ivec2(clamp(i, 0, ${N - 1}), int(uRow)), 0).rg; }
vec2 round_(float k, float r) { return uCenter + vec2(sin(k * TAU), -cos(k * TAU)) * r * uHalf; }

float gOn = 1.;     // brightness here
float gRest = 1.;   // the stretch's length when the beam is still

vec2 point(int i, int id) {
  gOn = 1.;
  // 0: the crown's trace. Down the right side with the right channel, then
  // back up the left with the left one; both start at the top.
  if (uMode == 0) {
    bool right = id < 256;
    int j = right ? i : i - 256;
    float t = float(j) / 256.;
    vec2 w = wave(j * 2);
    float s = right ? w.g : w.r;
    float seam = smoothstep(0., .06, t) * smoothstep(1., .94, t);
    float k = t * .5;
    float r = LOWS_R + uPump * .05 + .17 + .12 * crownBand(k) + s * uGain * .17 * seam;
    gRest = r * uHalf * 3.14159 / 256.;
    return round_((right ? k : -k) + uGrip / TAU, r);
  }
  // 1: the crown's strokes, 48 vectors.
  if (uMode == 1) {
    float k = float(id) / 48.;
    float lv = crownBand(k);
    float r = LOWS_R + uPump * .05 + (i > id ? .03 + lv * (CROWN_R - LOWS_R) : 0.);
    gOn = .2 + .5 * lv;
    gRest = 1e4;
    return round_(k + uGrip / TAU, r);
  }
  // 2: one lane of a sweep unit. The time base runs outward from the cover.
  if (uMode == 2) {
    bool right = id < ${SHOWN};
    int j = right ? i : i - ${SHOWN};
    float t = float(j) / ${SHOWN}.;
    vec2 w = wave(j + uTrigger);
    float x = uLane.y + t * uLane.z;
    float edge = smoothstep(0., .015, t);
    gRest = uLane.z / ${SHOWN}.;
    gOn = smoothstep(1.02, .9, t);
    return vec2(uCenter.x + (right ? x : -x), uLane.x - (right ? w.g : w.r) * uGain * uLane.w * edge);
  }
  // 3: the mids' spectrum round them, above and below; 4: its held peaks.
  if (uMode == 3 || uMode == 4) {
    int side = id / 64;
    float t = float(i - side * 64) / 64.;
    float v = uMode == 3 ? midBand(t) : midPeak(t);
    float x = uLane.y + t * uLane.z;
    float way = side < 2 ? -1. : 1.;
    gOn = (uMode == 3 ? .75 : (id % 2 == 0 ? .8 : 0.)) * smoothstep(0., .06, v) * (side < 2 ? 1. : .5);
    gRest = uLane.z / 64.;
    return vec2(uCenter.x + (side % 2 == 0 ? x : -x), uLane.x + way * v * uLane.w);
  }
  // 5: a stereo figure: left against right, turned so that what both
  // channels share stands upright and what parts them spreads sideways.
  if (uMode == 5) {
    vec2 w = wave(i) * uGain;
    vec2 p = vec2(w.g - w.r, w.r + w.g) * .7071;
    p /= max(1., length(p));
    gRest = uLane.w * .03;
    return uCenter + vec2(p.x, -p.y) * uLane.w;
  }
  // 8: the wave round the border of the glass.
  if (uMode == 8) {
    vec4 rest = edgeRest(i), w = edgeWave(i);
    gOn = 1. + .9 * w.w + .35 * w.z;
    gRest = 1e4;
    // The wave has moved on since the beam was last here: it leads over from
    // where it left off, so what it writes has no breaks.
    if (uFirst >= 0) {
      int k = i - uFirst;
      bool second = k >= ${HALF_LAP};
      float t = float(second ? k - ${HALF_LAP} : k) / max(uHead - float(uFirst), 1.);
      w.x += (second ? uJoin.y : uJoin.x) * (1. - t);
    }
    return rest.xy + rest.zw * w.x;
  }
  // 6: the lace, the highs' own trace bent round, a channel to each side.
  if (uMode == 6) {
    bool right = id < 480;
    int j = right ? i : i - 480;
    float t = float(j) / 480.;
    vec2 w = wave(j);
    float lv = laceBand(t * .5);
    float r = LACE_R + uPump * .03 + (right ? w.g : w.r) * uGain * (.02 + .05 * lv) * smoothstep(0., .04, t) * smoothstep(1., .96, t);
    gOn = .5 + .8 * lv;
    gRest = uHalf * LACE_R * 3.14159 / 480.;
    return round_((right ? .5 : -.5) * t + uGrip / TAU, r);
  }
  // 9: what the pointer draws; 10: a click's ring.
  if (uMode == 9) {
    gRest = 1e4;
    return i > id ? uStroke.zw : uStroke.xy;
  }
  if (uMode == 10) {
    vec4 tap = uTaps[id / 64];
    float a = float(i - id / 64 * 64) / 64. * TAU;
    gOn = min(tap.w * 1.6, 1.2);
    gRest = 1e4;
    float shake = wave(${N / 4} + (i % 64) * 4).r * uGain * uHalf * .06;
    return tap.xy + vec2(sin(a), -cos(a)) * (tap.z + shake * smoothstep(0., .1, abs(fract(a / TAU + .5) - .5)));
  }
  // 7: a triggered sweep: the beam run out along the unit, full height.
  int side = id / 4;
  vec4 pl = uPlucks[id % 4];
  float x = uLane.y + pl.x;
  gOn = min(1.2, pl.y) * step(pl.x, uLane.z) * step(.01, pl.y);
  gRest = 1e4;
  return vec2(uCenter.x + (side == 0 ? x : -x), uLane.x + (i > id ? 1. : -1.) * uLane.w);
}

// Drawn toward the magnet, and hardest right beside it.
vec2 bent(vec2 p) {
  return p + (uHand.xy - p) * byHand(p, .46) * (.34 + .3 * uHand.w);
}
void main() {
  int id = gl_InstanceID;
  float lead = 0.;
  if (uFirst >= 0) {
    int at = uFirst + id / 2;
    lead = exp((float(at) - uHead) * .16);
    id = at + (id % 2) * uSide;
  }
  vec2 b = point(id + 1, id);
  vec2 a = point(id, id);
  if (uMode < 8) {
    a = bent(a);
    b = bent(b);
  }
  vec2 d = b - a;
  float len = length(d);
  d = len > 1e-3 ? d / len : vec2(1., 0.);
  // The beam puts out the same light however far it runs: fast is faint.
  float slow = clamp(gRest / max(len, 1e-3), 0., 1.);
  float power = uPower * gOn * mix(.3, 1., sqrt(slow));
  vec2 mid = (a + b) * .5;
  vec2 cd = max(uAvoid.xy - mid, mid - uAvoid.zw);
  power *= mix(.2, 1., clamp(max(cd.x, cd.y) / 60., 0., 1.));
  // Brightest where the beam is now.
  power *= 1. + 1.1 * lead;
  vPower = power;
  vLen = len;
  vSpot = uSpot * (1. + .5 * lead);
  float reach = vSpot * 3.2;
  vec2 c = vec2(gl_VertexID & 1, (gl_VertexID >> 1) & 1);
  vAt = vec2(mix(-reach, len + reach, c.x), (c.y * 2. - 1.) * reach);
  vec2 p = a + d * vAt.x + vec2(-d.y, d.x) * vAt.y;
  vec2 uv = (p - uSheet.xy) / uSheet.zw;
  gl_Position = power < .004 ? vec4(2., 2., 2., 1.) : vec4(uv.x * 2. - 1., 1. - uv.y * 2., 0., 1.);
}`;

const BEAM_FS = `${HEADER}
in vec2 vAt;
flat in float vLen, vPower, vSpot;
out vec4 frag;
void main() {
  float x = vAt.x - clamp(vAt.x, 0., vLen);
  float d = length(vec2(x, vAt.y)) / vSpot;
  frag = vec4(vPower * (exp(-d * d) + .07 * exp(-d * .9)));
}`;

// The coating between frames: bright light goes fast, the last of it slowly.
const DECAY_FS = `${HEADER}
in vec2 vUv;
uniform sampler2D uSheetTex;
uniform float uFade;
out vec4 frag;
void main() {
  vec4 v = texture(uSheetTex, vUv);
  v = max(v * exp(-uFade * (.55 + 2.2 * v)) - uFade * .0025, 0.);
  if (!(dot(v, vec4(1.)) < 40.)) v = vec4(0.);
  frag = v;
}`;

const TUBE = `
uniform sampler2D uSheetTex;
uniform vec4 uSheet;
in vec2 vP;
vec4 coating() { return texture(uSheetTex, vec2(vP.x - uSheet.x, uSheet.w - (vP.y - uSheet.y)) / uSheet.zw); }
// Light of strength v: the trail's deep hue, the trace's own, a pale core.
vec3 glow(float v) {
  return mix(uTone[1], uTone[0], smoothstep(.02, .45, v)) * min(v, 1.6) + (uAccent - uTone[0] * .5) * smoothstep(.55, 1.35, v);
}
// A line every "every" px, one px wide or as thin as this pixel allows.
float rule(float x, float every, float wide) {
  float d = abs(fract(x / every + .5) - .5) * every;
  float w = max(wide, fwidth(x) * .7);
  return smoothstep(w * 1.5, w * .4, d) * min(1., wide / w + .35);
}
`;

// The far tube: its graticule, lit by what crosses it.
const FAR_FS = `${SCENE_HEAD}${TUBE}
uniform float uGrid, uHead, uEchoGain, uEchoReach, uBass, uLoud;
uniform vec4 uWaves[6];
uniform float uWaveCount;
uniform sampler2D uHistory;
void main() {
  vec2 p = vP - uCenter;
  float r = length(p);
  float div = uHalf * .5;
  float v = 0.;
  if (uGrid > 0.) {
    float major = max(rule(p.x, div, .9), rule(p.y, div, .9));
    // The axes carry the fine scale, five to a division.
    float axis = max(rule(p.x, div * .2, .8) * smoothstep(div * .11, div * .09, abs(p.y)), rule(p.y, div * .2, .8) * smoothstep(div * .11, div * .09, abs(p.x)));
    float cross_ = rule(p.x, div, 1.2) * rule(p.y, div, 1.2);
    float light = .05 + .05 * uBass * exp(-r * r / (uHalf * uHalf * 10.));
    for (int i = 0; i < 6; i++) {
      if (float(i) >= uWaveCount) break;
      float x = (r - uWaves[i].x) / (uHalf * .28);
      light += exp(-x * x) * uWaves[i].y * .5;
    }
    float age = (r - uHalf * 1.5) / uEchoReach;
    if (uEchoGain > 0. && age > 0. && age < .96) {
      float at = abs(atan(p.x, p.y)) / 3.1415927;
      float e = textureLod(uHistory, vec2((at * 63. + .5) / 64., uHead - age), 0.).r;
      light += e * e * uEchoGain * smoothstep(0., .06, age) * pow(1. - age, 1.4) * .42;
    }
    v = (major * .8 + axis * .8 + cross_ * 1.6) * light * uGrid;
  }
  float m = sqMetric(p / uHalf);
  v += coating().b * smoothstep(1., 1.3, m) * .62;
  // The glass itself is never quite black.
  vec3 col = glow(v) + uTone[1] * (.012 + .02 * uLoud) * exp(-r * r / (uHalf * uHalf * 14.));
  frag = vec4(col * calm(vP, .3), 0.);
}`;

// The sweep units: a scale for each lane and the traces.
const UNIT_FS = `${SCENE_HEAD}${TUBE}
uniform vec4 uLane;    // middle line, inner, span, half height
uniform float uLanes;  // how far apart the lanes are
uniform float uGrid;
void main() {
  float x = abs(vP.x - uCenter.x) - uLane.y;
  float y = vP.y - uLane.x;
  float px = fwidth(vP.x);
  float along = smoothstep(-px, px, x) * smoothstep(uLane.z * 1.3, uLane.z * .8, x);
  float inside = along * smoothstep(uLane.w + px, uLane.w - px, abs(y));
  float v = 0.;
  if (uGrid > 0.) {
    float div = uLane.w * .5;
    // Each lane's zero line, its ticks, and the frame that holds them.
    float lane = min(min(abs(y), abs(y - uLanes)), abs(y + uLanes));
    float zero = smoothstep(px * 1.2, 0., lane) * .16;
    float fine = rule(x, div * .2, .8) * smoothstep(div * .09, div * .07, lane) * .26;
    float wide = rule(x, div, .9) * .09;
    float frame = smoothstep(px * 1.3, 0., abs(abs(y) - uLane.w)) * .3 * along;
    float post = smoothstep(px * 1.3, 0., abs(x)) * step(abs(y), uLane.w) * .42;
    float notch = smoothstep(px * 1.3, 0., abs(abs(y) - uLane.w)) * step(-div * .16, x) * step(x, div * .16) * .7;
    v += (zero + fine + wide) * inside + frame + post + notch;
    v *= uGrid;
  }
  v += coating().g;
  // A faint pane keeps the far tube's figure from tangling with the traces.
  frag = vec4(glow(v) * calm(vP, .25), inside * .42);
}`;

// The main tube: the picture as a raster, the dial, and the traces round it.
const MAIN_FS = `${SCENE_HEAD}${ART}${TUBE}
uniform float uProgress, uFlash, uLoud, uScan, uColor, uGrid;
uniform vec2 uRaster;   // how much of this frame the beam has drawn; how far the new picture has come
const float LINES = 74.;
${HAND}
void main() {
  vec2 q = (vP - uCenter) / uHalf;
  float r = length(q);
  float px = fwidth(r);
  float m = sqMetric(q);
  float w = fwidth(m);
  float inside = smoothstep(1. + w, 1. - w, m);

  // Raster: brightness is the beam's, so dark parts leave gaps between the
  // lines and bright ones close them.
  // The beam draws it line by line, left to right and down. Every spot is as
  // bright as the time since it passed leaves it; a new picture is written
  // over the old one the same way.
  vec2 onTube = q * (1. + .018 * dot(q, q));
  onTube -= (uHand.xy - vP) / uHalf * byHand(vP, .3) * (.3 + .3 * uHand.w);
  float line_ = floor((onTube.y * .5 + .5) * LINES);
  float drawnAt = (line_ + clamp(onTube.x * .5 + .5, 0., 1.)) / LINES;
  float since = fract(uRaster.x - drawnAt);
  vec3 pic = picture(clamp(onTube, -1., 1.), step(drawnAt, uRaster.y));
  float lum = dot(pic, vec3(.299, .587, .114));
  float rows = (onTube.y * .5 + .5) * LINES;
  float cell = abs(fract(rows) - .5) * 2.;
  float crisp = smoothstep(.5, .16, fwidth(rows));
  float beam = mix(1., exp(-pow(cell / (.34 + .62 * sqrt(lum)), 2.) * 1.3) * 1.35, uScan * crisp);
  // What persistence has left of it, and the line being written now.
  float fresh = .4 + .72 * exp(-since * 2.6) + (.9 + .8 * uFlash) * exp(-since * LINES * .9);
  // The coating is a powder, not a film.
  fresh *= .9 + .2 * hash12(floor(vP * 1.5));
  float bright = pow(lum, .92);
  vec3 mono = mix(uTone[1] * 1.15, uTone[0], smoothstep(0., .5, bright)) * bright + (uAccent - uTone[0] * .55) * smoothstep(.55, 1., bright) * .55;
  vec3 col = mix(mono, pic, uColor) * beam * fresh * (1.02 + .1 * uFlash);
  col *= mix(1., .35, smoothstep(.78, 1.02, m));
  col += uTone[1] * .035;
  // The spot itself runs on where the picture is black.
  col += uTone[0] * .22 * exp(-since * LINES * 2.2) * smoothstep(1., .5, cell);
  // A long soft reflection near the top of the glass.
  col += vec3(.05) * smoothstep(.5, 0., abs(q.y + .72 + q.x * q.x * .12) * 6.) * smoothstep(.9, .5, abs(q.x));
  col *= inside;

  // The tube's collar.
  float collar = smoothstep(1.075 + w, 1.075 - w, m) * (1. - inside);
  col += collar * (vec3(.018) + uTone[1] * .16 * (.4 + .6 * uLoud) + uTone[0] * .35 * exp(-pow((m - 1.01) / .012, 2.)));

  // Dial: 120 divisions, the quarters long; what has played is lit.
  float at = fract(atan(q.x, -q.y) / TAU);
  float n = fract(at * 120. + .5) - .5;
  float id = mod(floor(at * 120. + .5), 120.);
  float head = floor(uProgress * 120. + .5);
  float past = step(id, head - .5);
  float tail = past * exp(-(head - id) / 5.);
  bool quarter = mod(id, 30.) < .5, five = mod(id, 10.) < .5;
  float longest = quarter ? .05 : five ? .036 : .022;
  float across = abs(n) / 120. * TAU * r;
  float tw = max(.0045, px * .75);
  float tick = smoothstep(tw * 1.5, tw * .5, across) * smoothstep(longest + px, longest - px, abs(r - PROGRESS_R));
  float v = tick * (.16 * max(uGrid, .5) + .62 * past + .7 * tail + (quarter ? .2 : 0.));
  // The pointer: a bright stroke across the scale, exactly where the track is.
  float ha = uProgress * TAU;
  vec2 hd = vec2(sin(ha), -cos(ha));
  float along = dot(q, hd), off = abs(dot(q, vec2(-hd.y, hd.x)));
  float ptr = exp(-pow(off / max(.007, px), 2.)) * smoothstep(.075, .06, abs(along - PROGRESS_R)) * step(0., along);
  v += ptr * 1.7 + exp(-length(q - hd * PROGRESS_R) * 22.) * .45;
  v += coating().r * (1. - inside);
  col += glow(v);
  // What's behind the tube doesn't show through it.
  float back = max(inside, collar);
  frag = vec4(col * mix(calm(vP, .3), 1., back), max(back, smoothstep(1.3, 1., m) * .75));
}`;

// The border of the glass: the wave as it is, a fine dim line, and what the
// beams have written of it, which stays where it was written and fades there.
const EDGE_FS = `${HEADER}${DOT_COMMON}${EDGE}${TUBE}
in vec2 vAt;
in vec4 vWave;
out vec4 frag;
void main() {
  float off = (vAt.y - vWave.x) / sqrt(1. + vWave.y * vWave.y);
  float fine = max(1.05 * uEdgeUnit, .8 * fwidth(vAt.y));
  float line = exp(-off * off / (fine * fine));
  line *= (.17 + .17 * uEdgeFeel.y + .3 * uEdgeFeel.x + .5 * vWave.w + .2 * vWave.z) * min(uEdgeLevel, 1.5);
  frag = vec4(glow(max(coating().a, line)), 0.);
}`;

export function phosphorScene(kit) {
  const { gl, prefs, use, program, audio } = kit;
  const beam = program(BEAM_VS, BEAM_FS);
  const decay = program(FULL_VS, DECAY_FS);
  const far = program(PLANE_VS, FAR_FS);
  const unit = program(PLANE_VS, UNIT_FS);
  const main = program(PLANE_VS, MAIN_FS);
  const edge = program(EDGE_BAND_VS, EDGE_FS);
  const bands = createBands(kit);

  // The signal and its three bands, L and R, a row each; then what
  // each of the five sweeps is drawing, as it was when it was triggered.
  const float = kit.halfFloat();
  const signal = new Float32Array(N * 4 * 2);
  const signalBytes = float ? signal : new Uint8Array(signal.length);
  const waveTex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, waveTex);
  gl.texImage2D(gl.TEXTURE_2D, 0, float ? gl.RG16F : gl.RG8, N, 9, 0, gl.RG, float ? gl.FLOAT : gl.UNSIGNED_BYTE, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

  const level = new Float32Array(4).fill(0.25); // each row's slow peak, for its gain
  const trigger = new Int32Array(4);

  // A sweep: the beam runs once along its trace, blanks, flies back and
  // waits for the next trigger. What it draws is the stretch of signal that
  // set it off, so the trace is whole although it takes many frames.
  const sweeps = Array.from({ length: 5 }, () => ({ at: 1.2, from: 0, to: 0, trigger: 0, gain: 1, hot: 0 }));
  /**
   * Moves sweep `s` on by a frame, over the signal's `row`; `hit` triggers a
   * new one early. Keeps the whole path short of one sweep a frame.
   */
  function sweep(s, row, secs, count, dt, hit) {
    s.hot *= Math.exp(-dt * 3);
    if (s.at >= 1.12 || (hit > 0.3 && s.at > 0.25)) {
      s.at = 0;
      s.trigger = trigger[row];
      s.gain = 1 / Math.max(0.03, level[row]);
      if (hit > 0.05) s.hot = Math.min(1, hit);
      gl.bindTexture(gl.TEXTURE_2D, waveTex);
      const data = float ? signal : signalBytes;
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, s.row, N, 1, gl.RG, float ? gl.FLOAT : gl.UNSIGNED_BYTE, data, row * N * 2);
    }
    s.from = Math.min(count, Math.floor(s.at * count));
    s.at += Math.min(0.9, (dt / secs) * (1 + 0.6 * s.hot));
    s.to = Math.min(count, Math.floor(s.at * count));
  }

  sweeps.forEach((s, i) => (s.row = 4 + i));

  /** Splits the waveform into bands and finds where each trace should start. */
  function readSignal(dt) {
    const step = audio.waveSecs / N;
    const low = 1 - Math.exp(-2 * Math.PI * LOW_HZ * step);
    const high = 1 - Math.exp(-2 * Math.PI * HIGH_HZ * step);
    for (let ch = 0; ch < 2; ch++) {
      const src = ch ? audio.waveR : audio.waveL;
      // Two poles at each edge. They start on the signal, so there's no
      // step for them to settle from.
      let a = src[0];
      let b = a;
      let c = a;
      let d = a;
      for (let i = 0; i < N; i++) {
        const x = src[i];
        a += (x - a) * low;
        b += (a - b) * low;
        c += (x - c) * high;
        d += (c - d) * high;
        const o = i * 2 + ch;
        signal[o] = x;
        signal[N * 2 + o] = b;
        signal[N * 4 + o] = d - b;
        signal[N * 6 + o] = x - d;
      }
    }
    for (let row = 0; row < 4; row++) {
      const at = row * N * 2;
      let peak = 0;
      let best = 0;
      let climb = 0;
      let was = signal[at] + signal[at + 1];
      for (let i = 1; i < N; i++) {
        const l = signal[at + i * 2];
        const r = signal[at + i * 2 + 1];
        peak = Math.max(peak, Math.abs(l), Math.abs(r));
        // Trigger: the steepest climb through zero, so a steady tone stands still.
        const now = l + r;
        if (i < N - SHOWN && was < 0 && now >= 0 && now - was > climb * 1.05) {
          climb = now - was;
          best = i;
        }
        was = now;
      }
      trigger[row] = best;
      level[row] += (Math.max(peak, 0.02) - level[row]) * (1 - Math.exp(-dt * (peak > level[row] ? 14 : 0.7)));
    }
    let data = signal;
    if (!float) {
      data = signalBytes;
      for (let i = 0; i < signal.length; i++) data[i] = Math.max(0, Math.min(255, signal[i] * 127 + 128));
    }
    gl.bindTexture(gl.TEXTURE_2D, waveTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, N, 4, gl.RG, float ? gl.FLOAT : gl.UNSIGNED_BYTE, data);
  }

  // The coating: two that take turns.
  const sheets = [0, 1].map(() => ({ tex: gl.createTexture(), fbo: gl.createFramebuffer() }));
  let now = 0;
  let sw = 0;
  let sh = 0;
  function sizeSheets(w, h) {
    if (w === sw && h === sh) return;
    sw = w;
    sh = h;
    for (const s of sheets) {
      gl.bindTexture(gl.TEXTURE_2D, s.tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, kit.halfFloat() ? gl.RGBA16F : gl.RGBA8, w, h, 0, gl.RGBA, kit.halfFloat() ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE, null);
      linear(gl, gl.CLAMP_TO_EDGE);
      gl.bindFramebuffer(gl.FRAMEBUFFER, s.fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, s.tex, 0);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
  }

  const sheet = new Float32Array(4);
  const stroke = [0, 0];
  let drawing = false;
  // Where the beams on the border are, in stretches of a half lap.
  const round = { from: 0, to: 0, at: 0, hot: 0, last: [0, 0] };
  let raster = 0; // the picture's frame, 0 at the top, past 1 while it flies back
  let written = 2; // how far down the new picture has been drawn
  let shown = null;

  return {
    release() {
      if (!sw) return;
      sw = sh = 0;
      for (const s of sheets) {
        gl.bindTexture(gl.TEXTURE_2D, s.tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      }
    },
    edge() {
      const p = use(edge);
      textures(gl, [[p.u.uSheetTex, sheets[now].tex]]);
      gl.uniform4fv(p.u.uSheet, sheet);
      kit.edgeBand(p, 30 * kit.edge.unit, 60 * kit.edge.unit);
    },
    draw(v) {
      const { st, half, g } = v;
      const [W, H] = kit.size();
      bands.update(v);
      readSignal(v.dt);
      // A new picture waits for the top of the next frame.
      if (shown !== v.artTex) {
        shown = v.artTex;
        written = -1;
      }
      const was = raster;
      raster = (raster + v.dt / FIELD_SECS) % 1;
      if (written < 0 ? raster < was : written < 1) written = written < 0 || raster >= was ? raster : 2;

      // Four fifths of the stage's pixels, over a sheet half as wide again.
      sizeSheets(Math.max(2, Math.round(W * 0.8 * (1 + 2 * MARGIN))), Math.max(2, Math.round(H * 0.8 * (1 + 2 * MARGIN))));
      sheet[0] = -st.w * MARGIN;
      sheet[1] = -st.h * MARGIN;
      sheet[2] = st.w * (1 + 2 * MARGIN);
      sheet[3] = st.h * (1 + 2 * MARGIN);

      const old = sheets[now];
      now = 1 - now;
      gl.bindFramebuffer(gl.FRAMEBUFFER, sheets[now].fbo);
      gl.viewport(0, 0, sw, sh);
      gl.disable(gl.BLEND);
      let p = use(decay);
      textures(gl, [[p.u.uSheetTex, old.tex]]);
      gl.uniform1f(p.u.uFade, v.dt / Math.max(0.03, prefs.phosphorPersist));
      kit.full();

      // The beam. A new trace takes the place of an old one it crosses only
      // where it's brighter, so brightness doesn't hang on the frame rate.
      gl.enable(gl.BLEND);
      gl.blendEquation(gl.MAX);
      p = use(beam);
      textures(gl, [[p.u.uBands, bands.tex], [p.u.uWave, waveTex]]);
      gl.uniform4fv(p.u.uSheet, sheet);
      gl.uniform2f(p.u.uCenter, st.cx, st.cy);
      gl.uniform1f(p.u.uHalf, half);
      gl.uniform1f(p.u.uSpin, v.spin);
      gl.uniform1f(p.u.uPump, v.pump);
      gl.uniform1f(p.u.uTime, v.time);
      gl.uniform4fv(p.u.uPlucks, v.plucks);
      gl.uniform4f(p.u.uAvoid, v.avoid[0], v.avoid[1], v.avoid[2], v.avoid[3]);
      const thin = Math.max(0.8, Math.min(1.7, half / 105));
      const trace = (mode, count, power, spot, s = null) => {
        gl.uniform1i(p.u.uFirst, s ? s.from : -1);
        if (s) {
          if (s.to <= s.from) return;
          gl.uniform1i(p.u.uSide, count);
          gl.uniform1f(p.u.uHead, s.to);
          count = (s.to - s.from) * 2;
          power *= 1 + 0.5 * s.hot;
        }
        gl.uniform1i(p.u.uMode, mode);
        gl.uniform1f(p.u.uPower, power);
        gl.uniform1f(p.u.uSpot, spot);
        gl.bindVertexArray(kit.vao);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
        kit.stats.drawCalls++;
      };
      const row = (r, gain) => {
        gl.uniform1f(p.u.uRow, r);
        gl.uniform1i(p.u.uTrigger, trigger[r]);
        gl.uniform1f(p.u.uGain, gain / Math.max(0.03, level[r]));
      };
      const heldRow = (s, gain) => {
        gl.uniform1f(p.u.uRow, s.row);
        gl.uniform1i(p.u.uTrigger, s.trigger);
        gl.uniform1f(p.u.uGain, gain * s.gain);
      };
      // As fast as the coating can still show the whole of a sweep.
      const secs = Math.max(0.22, Math.min(0.9, prefs.phosphorPersist * 1.5));
      const [crown, highs, mids, lows, lace] = sweeps;
      const hits = kit.hand.struck > 0.5 ? [1, 1, 1] : audio.hitEvents;
      sweep(crown, 0, secs * 1.35, 256, v.dt, Math.max(audio.bigHitEvent, kit.hand.struck > 0.5 ? 1 : 0));
      sweep(lows, 1, secs * 1.3, SHOWN, v.dt, hits[0]);
      sweep(mids, 2, secs, SHOWN, v.dt, hits[1]);
      sweep(highs, 3, secs * 0.75, SHOWN, v.dt, hits[2]);
      sweep(lace, 3, secs * 1.1, 480, v.dt, 0);

      // Red: round the main tube.
      gl.uniform1f(p.u.uGrip, v.grip);
      kit.hand.set(gl, p, "cover");
      gl.colorMask(true, false, false, false);
      if (prefs.dotRing) {
        heldRow(crown, 0.95 * Math.min(1.4, g.low));
        trace(0, 256, 1.25 + 0.3 * v.flash, thin * 1.1, crown);
        trace(1, 48, 0.95 + 0.4 * v.flash, thin * 1.15);
      }
      if (prefs.dotLace) {
        heldRow(lace, Math.min(1.3, g.high));
        trace(6, 480, 0.8, thin * 0.7, lace);
      }

      // Green: the sweep units.
      const slot = eqSlot(st);
      const tall = half * 0.95;
      const apart = tall * 0.655;
      gl.colorMask(false, true, false, false);
      kit.hand.set(gl, p, "eq");
      if (prefs.dotEq) {
        gl.uniform4f(p.u.uLane, slot.y, slot.inner, slot.span, tall);
        trace(3, 256, 0.34, thin * 0.9);
        trace(4, 256, 0.6, thin);
        if (prefs.phosphorSweep) trace(7, 8, 0.85, thin * 1.1);
        const lane = (s, at, gain, power) => {
          heldRow(s, gain);
          gl.uniform4f(p.u.uLane, slot.y + at, slot.inner, slot.span, tall * 0.3);
          trace(2, SHOWN, power, thin * 1.1, s);
        };
        lane(highs, -apart, 0.9 * Math.min(1.2, g.high), 1.05);
        lane(mids, 0, 0.95 * Math.min(1.2, g.mid), 1.25);
        lane(lows, apart, 0.95 * Math.min(1.2, g.low), 1.2);
      }

      // Blue: the figures on the far tube, the lows' the widest.
      gl.colorMask(false, false, true, false);
      kit.hand.set(gl, p, "field");
      const [hx, hy] = kit.hand.at.field;
      if (kit.hand.here > 0.1) {
        if (!drawing) [stroke[0], stroke[1]] = [hx, hy];
        gl.uniform4f(p.u.uStroke, stroke[0], stroke[1], hx, hy);
        trace(9, 1, kit.hand.here * (0.5 + 1.5 * kit.hand.press), thin * (1.3 + 0.9 * kit.hand.press));
        [stroke[0], stroke[1]] = [hx, hy];
      }
      drawing = kit.hand.here > 0.1;
      row(0, 1);
      trace(10, 6 * 64, 1.1, thin * 1.3);
      if (prefs.phosphorFigures) {
        const figure = (r, size, gain, power, spot) => {
          row(r, gain);
          gl.uniform4f(p.u.uLane, 0, 0, 0, size);
          trace(5, N - 1, power, spot);
        };
        const reach = Math.min(st.h * 0.62, half * 3.4);
        figure(1, reach, 0.8 * Math.min(1.2, g.low), 0.6, thin * 1.7);
        figure(2, reach * 0.84, 0.78 * Math.min(1.2, g.mid), 0.5, thin * 1.4);
        figure(3, reach * 0.66, 0.7 * Math.min(1.2, g.high), 0.28, thin * 1.1);
      }
      // Alpha: the border. The beams write the wave brightly as it stands where
      // they are; all of it leaves a haze where it has just been.
      if (kit.edge.level) {
        gl.colorMask(false, false, false, true);
        kit.hand.set(gl, p, "screen");
        kit.setEdge(p);
        const { feel, level, unit, wave } = kit.edge;
        const height = (place) => wave[(place % EDGE_POINTS) * 4];
        const join = (i, place) => Math.max(-30 * unit, Math.min(30 * unit, round.last[i] - height(place)));
        const spot = 1.15 * unit;
        const up = feel.low + 0.6 * feel.lifted;
        trace(8, EDGE_POINTS, level * (0.045 + 0.03 * feel.hold + 0.04 * up), spot * 1.5);
        round.from = Math.floor(round.at);
        round.at += v.dt * HALF_LAP * (0.42 + 0.16 * feel.hold);
        round.to = Math.min(Math.floor(round.at), round.from + HALF_LAP);
        round.hot = Math.min(1, up);
        if (round.to > round.from) {
          gl.uniform2f(p.u.uJoin, join(0, round.from), join(1, round.from + HALF_LAP));
          trace(8, HALF_LAP, level * (0.62 + 0.3 * feel.hold), spot * 1.2, round);
          round.last = [height(round.to), height(round.to + HALF_LAP)];
        }
        if (round.at >= EDGE_POINTS) round.at -= EDGE_POINTS;
      }
      gl.colorMask(true, true, true, true);
      gl.blendEquation(gl.FUNC_ADD);
      kit.toScene();

      const coated = (prog) => {
        p = use(prog);
        setPlace(gl, p, v);
        gl.uniform4fv(p.u.uSheet, sheet);
        gl.uniform1f(p.u.uGrid, prefs.phosphorGrid ? 1 : 0);
        gl.uniform1f(p.u.uLoud, v.loud);
        gl.uniform1f(p.u.uFlash, v.flash);
      };
      coated(far);
      textures(gl, [[p.u.uSheetTex, sheets[now].tex], [p.u.uHistory, v.histTex]]);
      gl.uniform4fv(p.u.uWaves, v.waves);
      gl.uniform1f(p.u.uWaveCount, v.waveCount);
      gl.uniform1f(p.u.uBass, Math.min(1.4, audio.bands[0] * g.low));
      gl.uniform1f(p.u.uHead, v.histHead);
      gl.uniform1f(p.u.uEchoGain, prefs.dotEcho ? g.I : 0);
      gl.uniform1f(p.u.uEchoReach, v.over * 0.72);
      kit.plane(p, Z.field, sheet[0], sheet[1], sheet[0] + sheet[2], sheet[1] + sheet[3]);
      kit.drawClock(v.relief);

      if (prefs.dotEq) {
        coated(unit);
        textures(gl, [[p.u.uSheetTex, sheets[now].tex]]);
        gl.uniform4f(p.u.uLane, slot.y, slot.inner, slot.span, tall);
        gl.uniform1f(p.u.uLanes, apart);
        const m = tall * 1.3;
        kit.plane(p, Z.eq, sheet[0], slot.y - m, sheet[0] + sheet[2], slot.y + m);
      }

      coated(main);
      kit.hand.set(gl, p, "cover");
      setArt(gl, p, v, [[p.u.uSheetTex, sheets[now].tex]]);
      gl.uniform1f(p.u.uProgress, v.progress);
      gl.uniform1f(p.u.uScan, prefs.phosphorScan);
      gl.uniform1f(p.u.uColor, prefs.phosphorColor ? 1 : 0);
      gl.uniform2f(p.u.uRaster, raster, written);
      const back = half * 2.1;
      kit.plane(p, Z.cover, st.cx - back, st.cy - back, st.cx + back, st.cy + back);
    },
  };
}
