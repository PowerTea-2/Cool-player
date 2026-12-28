// Lacquer: a grand piano, taken apart and floating round the cover. Its keys
// are the picture. They are solid, they turn on a pivot at their far end, and
// a spring brings each one back up with the small bounce a real one has.
//
//   field      the open piano: strings running back into the dark under a
//              black lid (the backdrop in looks.js)
//   equalizer  a keyboard either side of the cover, lower register to the
//              left, upper to the right, both ending in the mids at the cover
//   cover      the picture in a black lacquered frame
//   progress   a line of brass inlay with an ivory stud at its end
//   crown      a keyboard bent into a circle, played by the lows
//   lace       two strings round it, sounding with the highs
//   edge       a black lacquer moulding round the window, cut to the wave;
//              what is seen of it is the light gliding along its polish
//
// Which key goes down: the engine measures bands and onsets, not notes, so a
// key stands for a place in the spectrum and never for a pitch. A key is
// struck where the spectrum rises to a peak, stays down while that part of
// the sound lasts, and comes up when it dies away. Only so many can be struck
// in a second, which leaves the air a player would. The key under the pointer
// goes down too.

import { ART, DOT_COMMON, FULL_VS, HEADER, SCENE_HEAD, SLOTS, Z, createBands, createMultisampled, eqSlot, setArt, setPlace, textures } from "./common.js";
import { EDGE_BAND_VS, PLANE_VS } from "../stageShaders.js";
import { EDGE } from "../edges.js";
import { project } from "../mat4.js";

const WHITES = 26; // a side; what runs past the window isn't seen
const ROUND = 56; // white keys in the circle: eight octaves
const ONSETS = 8;
const KINDS = { white: 0, black: 1, rail: 2 };
// Semitone spacing: a black key follows C, D, F, G and A, a little off the
// line between its two neighbours, as on a real keyboard.
const BLACK_AFTER = { 0: -0.13, 1: 0.13, 3: -0.15, 4: 0, 5: 0.15 };
const MAX_STRIKES = 4; // at once
const STRIKES = 11; // a second, on average, at most

/** Every key: where it is and which part of the spectrum it answers to. */
function layOut() {
  const keys = [];
  const add = (bank, side, x, kind, step, left = 0, right = 0) => keys.push({ bank, side, x, kind, step, left, right });
  // The keyboards beside the cover split between a B and a C.
  for (const side of [-1, 1]) {
    const note = (i) => (side > 0 ? i % 7 : 6 - (i % 7));
    // Whether a black key stands after white key i, counted outward.
    const blackOut = (i) => i >= 0 && (side > 0 ? BLACK_AFTER[note(i)] : BLACK_AFTER[note(i + 1)]);
    const has = (i) => (i >= 0 && blackOut(i) !== undefined ? 1 : 0);
    for (let i = 0; i < WHITES; i++) {
      const [inner, outer] = [has(i - 1), has(i)];
      add(0, side, i + 0.5, KINDS.white, i, side > 0 ? inner : outer, side > 0 ? outer : inner);
      add(0, side, i + 0.5, KINDS.rail, i);
      if (has(i) && i < WHITES - 1) add(0, side, i + 1 + side * blackOut(i), KINDS.black, i + 0.5);
    }
  }
  for (let i = 0; i < ROUND; i++) {
    const has = (k) => (BLACK_AFTER[(k + ROUND) % 7] !== undefined ? 1 : 0);
    add(1, 1, i + 0.5, KINDS.white, i, has(i - 1), has(i));
    if (has(i)) add(1, 1, i + 1 + BLACK_AFTER[i % 7], KINDS.black, i + 0.5);
  }
  return keys;
}

const KEY_VS = `${HEADER}${SLOTS}
layout(location = 0) in vec3 aAt;      // on a unit box: across -1..1, along 0..1, up 0..1
layout(location = 1) in vec3 aFace;    // which way this face looks, same frame
layout(location = 2) in vec4 aKey;     // bank, side, place along the keyboard, kind
layout(location = 3) in vec2 aNear;    // black keys to its left and right
layout(location = 4) in vec2 aMove;    // how far down, how much it sounds
uniform mat4 uPV;
uniform vec2 uCenter, uStage;
uniform vec4 uSlot;      // equalizer: middle line px, inner, span px, a white key's width px
uniform float uHalf, uD, uEqZ, uTime, uRelief, uMirror, uPump, uSpin;
out vec3 vAt;            // across, along, up; in white-key widths
out vec3 vPos;
out vec2 vRest;
flat out vec3 vX, vF, vN; // the key's own axes in the world: right, front, up
flat out vec3 vFace;
flat out vec3 vSize;
flat out vec2 vNear, vMove;
flat out float vKind, vBank;

void main() {
  bool black = aKey.w == 1., rail = aKey.w == 2.;
  bool side = aKey.x < .5;
  float U = side ? uSlot.w : TAU * 1.56 / ${ROUND}. * uHalf;
  float L = (side ? 1.36 * uHalf : .37 * uHalf) / U;         // a white key's length, in widths
  float w = black ? .3 : rail ? .5 : .485;
  vec3 size = black ? vec3(w, L * .63, side ? .62 : .5) : rail ? vec3(w, .16, .5) : vec3(w, L, side ? .8 : .45);
  float low = black ? -.2 : rail ? -.35 : -size.z;
  vec3 p = vec3(aAt.x * size.x, aAt.y * size.y, low + aAt.z * size.z);
  // A black key leans in toward its top and slopes at its front.
  if (black) { p.x *= mix(1., .8, aAt.z); p.y -= aAt.z * aAt.y * .28; }
  if (rail) p.y -= .2;
  vAt = p;
  // Down on its pivot, which lies behind the part that shows.
  float drop = rail ? 0. : aMove.x * (side ? .5 : .34);
  p.z -= drop * (p.y + L * .25) / (L * 1.25);
  p.y *= uMirror;                                            // seen in the fallboard

  vec3 X, F, N, base;
  float k = 1., z = 0.;
  if (side) {
    k = (uD - uEqZ) / uD;
    z = uEqZ;
    float tilt = .62;
    F = vec3(0., -cos(tilt), sin(tilt));
    N = vec3(0., sin(tilt), cos(tilt));
    X = vec3(1., 0., 0.);
    float x = aKey.z + p.x * aKey.y;                         // outward, in widths
    float u = x * U / uHalf;
    // The keyboards curve round toward you as they run out, and ride on air.
    float bow = u * u * .035 * uRelief;
    float air = sin(uTime * .5 + aKey.y * (uSlot.y / uHalf + u) * .4) * .016;
    base = vec3(aKey.y * (uSlot.y + x * U), 0., 0.) + vec3(0., (.46 + air + u * u * .012) * uHalf, bow * uHalf);
    base.x += uCenter.x - uStage.x * .5;
    base.y += uStage.y * .5 - uSlot.x;
    p.x = 0.;
    X = normalize(vec3(1., 0., aKey.y * u * .07 * uRelief));
    N = normalize(cross(F, X));
  } else {
    float a = aKey.z / ${ROUND}. * TAU + uSpin;
    vec2 dir = vec2(sin(a), cos(a));
    float tilt = .3 * uRelief;                               // the circle opens toward you like a bowl
    F = vec3(dir * cos(tilt), sin(tilt));
    N = vec3(-dir * sin(tilt), cos(tilt));
    X = vec3(dir.y, -dir.x, 0.);
    float r = LOWS_R - .005 + uPump * .03;
    p.x *= (r * uHalf + p.y * U) / (1.56 * uHalf);           // wedges, wider outward
    base = vec3(dir * r * uHalf, .05 * uHalf * uRelief);
    base.xy += vec2(uCenter.x - uStage.x * .5, uStage.y * .5 - uCenter.y);
  }
  vec3 world = base + (X * p.x + F * p.y + N * p.z) * U;
  vRest = vec2(world.x + uStage.x * .5, uStage.y * .5 - world.y);
  world.xy *= k;
  world.z = world.z * k + z;
  vPos = world;
  vX = X; vF = F; vN = N;
  vFace = aFace;
  vSize = vec3(size.x, size.y, low + size.z);
  vNear = aNear;
  vMove = aMove;
  vKind = aKey.w;
  vBank = aKey.x;
  gl_Position = uPV * vec4(world, 1.);
}`;

const KEY_FS = `${HEADER}${DOT_COMMON}
in vec3 vAt;
in vec3 vPos;
in vec2 vRest;
flat in vec3 vX, vF, vN;
flat in vec3 vFace;
flat in vec3 vSize;
flat in vec2 vNear, vMove;
flat in float vKind, vBank;
uniform vec3 uEye;
uniform vec2 uCenter;
uniform float uHalf, uLoud, uMirror;
uniform vec4 uAvoid;
out vec4 frag;

// The hall as the lacquer sees it: one warm lamp above the player, its light
// on the ceiling, a row of small lamps far off, and the dark.
vec3 hall(vec3 d) {
  float lamp = smoothstep(.72, .96, dot(d, normalize(vec3(-.25, .75, .62))));
  float ceiling = smoothstep(-.1, 1., d.y) * .1;
  float row = exp(-pow((d.y - .16) / .05, 2.)) * pow(.5 + .5 * cos(atan(d.x, d.z) * 26.), 10.) * .55;
  float window = smoothstep(.06, 0., abs(d.x - .62) - .1) * smoothstep(.5, .1, abs(d.y - .3)) * .28;
  return vec3(1., .86, .66) * (lamp * 1.25 + row) + vec3(.95, .9, .82) * ceiling + vec3(.8, .88, 1.) * window;
}

void main() {
  bool black = vKind == 1., rail = vKind == 2.;
  vec3 n = vFace;
  // Rounded edges: near one, the face turns toward the next.
  float bevel = black ? .13 : .07;
  if (n.z > .5) {
    float ex = smoothstep(vSize.x * (black ? .8 : 1.) - bevel, vSize.x * (black ? .8 : 1.), abs(vAt.x));
    float ey = smoothstep(vSize.y - (black ? .28 : 0.) - bevel, vSize.y - (black ? .28 : 0.), vAt.y);
    n += vec3(sign(vAt.x) * ex * .9, ey * .9, 0.);
  } else if (black) n.z += .35 + .5 * smoothstep(-.1, vSize.z, vAt.z);
  n = normalize(n);
  vec3 N = normalize(vX * n.x + vF * n.y * uMirror + vN * n.z);
  vec3 V = normalize(uEye - vPos);
  float facing = max(dot(N, V), 0.);
  float fresnel = pow(1. - facing, 5.);
  vec3 seen = hall(reflect(-V, N));
  float lamp = max(dot(N, normalize(vec3(-.25, .75, .62))), 0.);

  // The lamp hangs over the cover: keys further out stand in less of it.
  float out_ = abs(vRest.x - uCenter.x) / uHalf;
  float light = (vBank < .5 ? 1.3 * exp(-max(out_ - 2., 0.) * .2) : 1.25) * (.72 + .4 * uLoud);

  vec3 col;
  float down = vMove.x, sounding = vMove.y;
  if (rail) {
    // The felt behind the keys and the brass strip over it.
    float strip = smoothstep(.0, .06, vAt.z) * step(.5, n.z + n.y);
    col = mix(vec3(.05, .006, .008), uTone[1] * .5 + .1, strip) * (.25 + lamp) + seen * .12;
  } else if (black) {
    // Ebony under lacquer: nothing of its own, all reflection.
    col = vec3(.011, .01, .0095) * (1. + lamp) + seen * (.05 + .5 * fresnel) * 1.2;
    col += vec3(1., .9, .74) * pow(max(dot(N, normalize(V + vec3(-.25, .75, .62))), 0.), 40.) * .22;
    col += uTone[1] * sounding * .035;
  } else {
    vec3 ivory = vec3(.9, .83, .71);
    // Grain, barely there, along the key.
    ivory *= 1. - .035 * hash12(floor(vec2(vAt.x * 26., vAt.y * 1.6)));
    float shade = .2 + .8 * lamp;
    if (vFace.z > .5) {
      // The shadow of the black keys beside it, and of its neighbours when
      // it is down between them.
      float under = smoothstep(.69, .6, vAt.y / vSize.y);
      float right = vNear.y * smoothstep(.36, .12, vSize.x - vAt.x);
      float left = vNear.x * smoothstep(.62, .2, vSize.x + vAt.x);
      shade *= 1. - .78 * under * max(left, right);
      float side = smoothstep(.3, 0., vSize.x - abs(vAt.x));
      shade *= 1. - min(down, 1.) * (.16 + .42 * side * smoothstep(.1, .8, vAt.y / vSize.y));
      shade *= .55 + .45 * smoothstep(0., .3, vAt.y / vSize.y); // the fallboard's
    } else shade *= .34 + .3 * smoothstep(-.8, 0., vAt.z);
    col = ivory * shade * .92 + seen * (.05 + .55 * fresnel);
    // Held, the key takes a little of the lamp's warmth, as if from the strings.
    col += uTone[1] * sounding * (.05 + .16 * smoothstep(.3, 1., vAt.y / vSize.y)) * shade;
  }
  col *= light;
  // Dim behind the lyrics, and gone into the dark at the far ends.
  vec2 cd = max(uAvoid.xy - vRest, vRest - uAvoid.zw);
  col *= mix(.2, 1., clamp(max(cd.x, cd.y) / 90., 0., 1.));
  float solid = 1.;
  if (uMirror < 0.) {
    // In the fallboard: fainter the further from it.
    solid = smoothstep(.36, .02, vAt.y / vSize.y * (black ? .63 : 1.)) * .34;
    col *= vec3(1., .93, .84);
  }
  frag = vec4(col / 1.6 * solid, uMirror < 0. ? solid * .4 : 1.);
}`;

const LAY_FS = `${HEADER}
in vec2 vUv;
uniform sampler2D uLayer;
out vec4 frag;
void main() {
  vec4 c = texture(uLayer, vUv);
  frag = vec4(c.rgb * 1.6, c.a);
}`;

// The moulding round the window. Its inner side is the wave. It has no light of
// its own: a rounded shoulder catches a few long lamps that go slowly round,
// most where the wave turns it to face them.
const EDGE_FS = `${HEADER}${DOT_COMMON}${EDGE}
in vec2 vAt, vP, vIn;
in vec4 vWave;
uniform float uTime;
out vec4 frag;
// n long lights going round, "go" laps a minute.
float lamps(float n, float go, float narrow) {
  return pow(.5 + .5 * cos(6.2831853 * n * (vAt.x / uEdgeLong - uTime * go / 60.)), narrow);
}
void main() {
  float px = fwidth(vAt.y);
  // Px from the moulding's inner side: below 0 is on it.
  float off = (vAt.y - vWave.x) / sqrt(1. + vWave.y * vWave.y);
  float body = smoothstep(px * .7, -px * .7, off);
  float t = -off / uEdgeUnit;
  // The shoulder faces the lamps where the wave leans the right way, which
  // travels with it.
  float lean = vWave.y - .05 * sin(6.2831853 * 2. * vAt.x / uEdgeLong);
  float faces = exp(-lean * lean * 90.);
  float light = lamps(3., 1.9, 5.) + .6 * lamps(2., 1.15, 9.);
  float awake = .5 + .45 * uEdgeFeel.y + .55 * uEdgeFeel.x + .5 * vWave.w;
  float shine = (.15 + light * (.3 + .7 * faces)) * awake * min(uEdgeLevel, 1.2);
  float thin = max(.85, px / uEdgeUnit);
  vec3 lampTint = mix(uTone[0], vec3(1., .9, .74), .5);
  // The line of light on the shoulder, its reflection further round it, and
  // the inlay: a hair of brass let into the flat.
  vec3 col = lampTint * exp(-pow((t - 1.5) / thin, 2.)) * shine * 1.25;
  col += lampTint * exp(-pow((t - 5.2) / 2.4, 2.)) * shine * .13;
  col += uTone[1] * exp(-pow((t - 7.6) / (thin * .7), 2.)) * (.05 + .3 * lamps(2., 1.15, 3.)) * awake * min(uEdgeLevel, 1.);
  col += vec3(.011, .0104, .01) * smoothstep(0., 9., t);
  // A little of it falls on what is beside it.
  float spill = exp(-max(off, 0.) / (7. * uEdgeUnit)) * (1. - body);
  frag = vec4(col * body + lampTint * spill * shine * .05, max(body * .94, spill * .5));
}`;

// In the cover's plane: its shadow, the picture and its frame, the brass
// line, the strings.
const FRONT_FS = `${SCENE_HEAD}${ART}
in vec2 vP;
uniform float uProgress, uFlash, uLoud, uLace, uGrip;
uniform vec2 uTurn;
void main() {
  vec2 q = (vP - uCenter) / uHalf;
  float r = length(q);
  float px = fwidth(r);
  float turn = atan(q.x, -q.y);
  float at = fract(turn / TAU);
  float m = sqMetric(q);
  float w = fwidth(m);
  float inside = smoothstep(1. + w, 1. - w, m);

  vec3 col = cover(clamp(q, -1., 1.)) * mix(1., .72, smoothstep(.93, 1., m));
  // The lid's one long reflection lies on the glass, and moves as you do.
  float gleam = q.x * .8 + q.y * .55 + .62 - uTurn.x * 1.6 + uTurn.y;
  col += vec3(1., .93, .8) * (.05 * smoothstep(.16, 0., abs(gleam)) + .03 * smoothstep(.03, 0., abs(gleam - .3)));
  col *= inside;
  // A black lacquered frame with a brass fillet inside it.
  float frame = smoothstep(1.085 + w, 1.085 - w, m) * (1. - inside);
  float up = -q.y * .8 - q.x * .3;
  float ridge = 1. - abs(m - 1.05) / .035;
  vec3 wood = vec3(.011, .01, .01) + vec3(1., .88, .7) * (pow(max(up, 0.), 2.) * max(ridge, 0.) * .5 + pow(max(-up, 0.), 3.) * max(ridge, 0.) * .06);
  float fillet = smoothstep(.011 + w, .011 - w, abs(m - 1.008));
  wood = mix(wood, uTone[1] * (.35 + .6 * max(up, 0.)), fillet);
  col += wood * frame;
  float solid = max(inside, frame);
  // It floats: its shadow falls down and to the right.
  float drop = sqMetric((q - vec2(.05, .09)) / 1.06);
  float shade = max(solid, .8 * smoothstep(1.34, .95, drop));

  // Time: brass let into the dark, bright as far as the track has come.
  float ring = abs(r - PROGRESS_R);
  float past = smoothstep(.002, -.002, at - uProgress);
  float fine = max(.0075, px);
  float line = smoothstep(fine * 1.5, fine * .4, ring);
  float glance = .55 + .45 * cos(turn + .6);
  col += uTone[1] * line * mix(.07, .5 + .55 * glance, past);
  float quarter = abs(fract(at * 4. + .5) - .5) / 4. * TAU * PROGRESS_R;
  col += uTone[1] * smoothstep(.009, .004, quarter) * smoothstep(.036, .03, ring) * .4;
  float ha = uProgress * TAU;
  vec2 hp = q - PROGRESS_R * vec2(sin(ha), -cos(ha));
  float stud = length(hp) / .036;
  float bead = smoothstep(1. + px / .036, 1. - px / .036, stud);
  float round_ = sqrt(max(0., 1. - stud * stud));
  vec3 ivory = vec3(1., .94, .82) * (.35 + .75 * max(0., dot(vec3(hp / .036, round_), vec3(-.3, -.6, .74))));
  col = mix(col, ivory, bead);
  shade = max(shade, bead);

  // The strings: steel, still until the highs sound them. One that sounds
  // is a blur between the two ends of its swing.
  if (uLace > .5) {
    float wound = fract(at - uGrip / TAU);     // they turn with the ring
    for (int i = 0; i < 2; i++) {
      float th = float(i) * 2. - 1.;
      float lv = laceBand(fract(wound + float(i) * .06));
      float node = abs(sin(wound * TAU * (9. + 3. * float(i))));
      float swing = lv * .034 * node;
      float d = max(abs(r - LACE_R - th * .02) - swing, 0.);
      float wide = max(.0035, px * .8);
      float body = exp(-d * d / (wide * wide)) * wide / (wide + swing * .55);
      float rim = exp(-pow((abs(r - LACE_R - th * .02) - swing) / wide, 2.)) * .5 * step(.003, swing);
      float gleam_ = .35 + .65 * pow(.5 + .5 * cos(turn * 2. - 1.1 + th * .5), 3.);
      col += mix(uTone[2], uTone[0], .4) * (body + rim) * (.09 * gleam_ + .75 * lv);
    }
  }
  col *= mix(calm(vP, .3), 1., solid);
  frag = vec4(col, shade);
}`;

/** A box with a corner per face, so each face has its own normal; no base. */
function box(gl) {
  const at = [];
  const order = [];
  const face = (n, a, b, c, d) => {
    const from = at.length / 6;
    for (const v of [a, b, c, d]) at.push(...v, ...n);
    order.push(from, from + 1, from + 2, from + 2, from + 1, from + 3);
  };
  face([0, 0, 1], [-1, 0, 1], [1, 0, 1], [-1, 1, 1], [1, 1, 1]);
  face([0, 1, 0], [-1, 1, 1], [1, 1, 1], [-1, 1, 0], [1, 1, 0]);
  face([-1, 0, 0], [-1, 0, 1], [-1, 1, 1], [-1, 0, 0], [-1, 1, 0]);
  face([1, 0, 0], [1, 1, 1], [1, 0, 1], [1, 1, 0], [1, 0, 0]);
  const buffer = (target, data) => {
    const b = gl.createBuffer();
    gl.bindBuffer(target, b);
    gl.bufferData(target, data, gl.STATIC_DRAW);
  };
  buffer(gl.ARRAY_BUFFER, new Float32Array(at));
  for (const i of [0, 1]) {
    gl.enableVertexAttribArray(i);
    gl.vertexAttribPointer(i, 3, gl.FLOAT, false, 24, i * 12);
  }
  buffer(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(order));
  return order.length;
}

/** The player: decides which keys go down and moves them. */
function createHands(keys) {
  const n = keys.length;
  const arr = () => new Float32Array(n);
  const pos = arr(); // how far down, 1 is the bed
  const vel = arr();
  const aim = arr(); // where it's being pressed to
  const level = arr(); // the sound at its place, eased
  const usual = arr(); // the same over the last second or so
  const heldFor = arr().fill(-1); // since it went down; below 0 it's up
  const struck = arr(); // the level it was struck at
  const rest = arr(); // before it can be struck again
  const wait = arr().fill(-1); // a neighbour's turn is coming
  const waitFor = arr(); // and how hard
  const glow = arr();
  const near = arr(); // where along the spectrum, 0..63
  const playable = keys.map((k, i) => (k.kind === KINDS.rail ? -1 : i)).filter((i) => i >= 0);
  const sides = playable.filter((i) => keys[i].bank === 0);
  const circle = playable.filter((i) => keys[i].bank === 1);
  // Keys next to each other on one keyboard, in order of pitch.
  const order = [...sides].sort((a, b) => keys[a].side * (keys[a].step + 0.5) - keys[b].side * (keys[b].step + 0.5));
  const place = new Int32Array(n).fill(-1);
  order.forEach((i, k) => (place[i] = k));
  let ready = MAX_STRIKES;
  let usable = WHITES;

  /** Whether a finger is already down right beside this key. */
  function crowded(i) {
    for (let d = -2; d <= 2; d++) {
      const j = order[place[i] + d];
      if (d && j !== undefined && (heldFor[j] >= 0 || wait[j] >= 0)) return true;
    }
    return false;
  }
  function press(i, depth) {
    aim[i] = Math.min(1, depth);
    heldFor[i] = 0;
    struck[i] = Math.max(0.12, level[i]);
    wait[i] = -1;
  }
  /** Its neighbours follow, one after another, each a little softer. */
  function ripple(i, depth, way, count) {
    for (let k = 1; k <= count; k++) {
      const j = order[place[i] + way * k * 2];
      if (j === undefined || heldFor[j] >= 0 || wait[j] >= 0 || rest[j] > 0) continue;
      wait[j] = k * 0.062;
      waitFor[j] = depth * (1 - 0.24 * k);
    }
  }

  return {
    pos,
    glow,
    /** @param span how many white keys of a side the window shows */
    place(span) {
      if (span === usable && near[order[0]] > 0) return;
      usable = span;
      for (const i of sides) {
        const u = Math.min(1.15, keys[i].step / span);
        // From the upper lows to the presence of a voice, the mids largest.
        near[i] = keys[i].side > 0 ? 30 + 24 * u : 30 - 21 * u;
      }
      for (const i of circle) {
        // As the crown always has it: deepest at the top and the foot.
        const t = Math.abs((((keys[i].x / ROUND + 0.5) % 1) + 1) % 1 - 0.5) * 2;
        near[i] = (1 - Math.abs(t - 0.5) * 2) * 15;
      }
    },
    /**
     * @param on which keyboards are there and how far the circle has been turned
     * @param finger the key under the pointer, or -1, and how far it's pressed
     */
    step(dt, audio, g, on, finger, weight) {
      const gain = (f) => (f < 16 ? g.low : f < 48 ? g.mid : g.high);
      ready = Math.min(MAX_STRIKES, ready + dt * STRIKES * Math.min(1.4, 0.35 + audio.energy * 2));
      for (const i of playable) {
        const f = near[i];
        const a = Math.floor(f);
        const v = (audio.spectrum[a] + (audio.spectrum[Math.min(63, a + 1)] - audio.spectrum[a]) * (f - a)) * Math.min(1.5, gain(f));
        level[i] += (v - level[i]) * (1 - Math.exp(-(v > level[i] ? 24 : 7) * dt));
        usual[i] += (v - usual[i]) * (1 - Math.exp(-1.5 * dt));
        rest[i] -= dt;
      }

      if (on.sides && audio.playing) {
        // Where the spectrum has climbed to a peak of its own.
        let best = -1;
        let most = 0.05;
        for (let k = 1; k < order.length - 1; k++) {
          const i = order[k];
          if (heldFor[i] >= 0 || rest[i] > 0 || wait[i] >= 0 || keys[i].step > usable) continue;
          const climb = level[i] - usual[i];
          if (level[i] < 0.14 || climb < most || level[i] < level[order[k - 1]] - 0.01 || level[i] < level[order[k + 1]] - 0.01 || crowded(i)) continue;
          most = climb;
          best = i;
        }
        if (best >= 0 && ready >= 1) {
          ready--;
          press(best, 0.5 + most * 1.5);
        }
        // An onset is one key struck for certain, at the loudest place in its
        // eighth of the spectrum, and a short run away from the cover.
        for (let b = 1; b < ONSETS; b++) {
          const hit = audio.onsetEvents[b];
          if (hit < 0.12) continue;
          let at = -1;
          let loud = 0.1;
          for (const i of sides) {
            if (near[i] >= b * 8 && near[i] < b * 8 + 8 && keys[i].step <= usable && heldFor[i] < 0 && rest[i] <= 0 && level[i] > loud && !crowded(i)) {
              loud = level[i];
              at = i;
            }
          }
          if (at < 0) continue;
          const depth = 0.55 + 0.45 * hit * Math.min(1.3, gain(near[at]));
          press(at, depth);
          if (hit > 0.35 && ready >= 1) {
            ready--;
            ripple(at, depth, keys[at].side, 2);
          }
        }
      }
      // The circle leans with the lows and takes a kick as a run of keys, out
      // from the top and the foot to both sides.
      const kick = audio.hitEvents[0];
      if (on.circle && kick > 0.05) {
        for (const i of circle) {
          const turn = keys[i].x / ROUND + on.turned;
          const from = Math.min(Math.abs(turn - Math.round(turn)), Math.abs(turn - 0.5)) * ROUND;
          const reach = 3 + 7 * kick;
          if (from > reach) continue;
          wait[i] = 0.001 + from * 0.022;
          waitFor[i] = (0.4 + 0.6 * kick) * g.low * (1 - from / (reach + 2));
        }
      }

      for (const i of playable) {
        if (wait[i] >= 0 && (wait[i] -= dt) < 0) press(i, waitFor[i]);
        const ring = keys[i].bank === 1;
        let to = ring && on.circle && audio.playing ? Math.max(0, level[i] - 0.25) * 0.4 : 0;
        if (heldFor[i] >= 0) {
          heldFor[i] += dt;
          to = Math.max(to, aim[i] * (0.8 + 0.2 * Math.min(1, level[i] / struck[i])));
          const over = ring ? heldFor[i] > 0.16 : heldFor[i] > 0.13 && (level[i] < struck[i] * 0.72 || heldFor[i] > 1.1);
          if (over) {
            heldFor[i] = -1;
            rest[i] = ring ? 0.05 : 0.3;
          }
        }
        if (i === finger) to = Math.max(to, weight);
        // Down is quick and checked by the bed; up is the key's own weight.
        const stiff = to > pos[i] ? 760 : 330;
        const damp = to > pos[i] ? 34 : 17;
        const steps = Math.max(1, Math.ceil(dt / 0.006));
        const h = dt / steps;
        for (let s = 0; s < steps; s++) {
          vel[i] += ((to - pos[i]) * stiff - vel[i] * damp) * h;
          pos[i] += vel[i] * h;
        }
        if (!(Math.abs(pos[i]) < 2)) pos[i] = vel[i] = 0;
        const sounding = Math.max(heldFor[i] >= 0 ? Math.min(1, level[i] * 1.2) : 0, i === finger ? weight : 0);
        glow[i] += (sounding - glow[i]) * (1 - Math.exp(-(sounding > glow[i] ? 14 : 3) * dt));
      }
    },
  };
}

export function lacquerScene(kit) {
  const { gl, prefs, use, program, audio } = kit;
  const key = program(KEY_VS, KEY_FS);
  const lay = program(FULL_VS, LAY_FS);
  const front = program(PLANE_VS, FRONT_FS);
  const edge = program(EDGE_BAND_VS, EDGE_FS);
  const bands = createBands(kit);
  const layer = createMultisampled(kit);

  const keys = layOut();
  const hands = createHands(keys);
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  const corners = box(gl);
  const still = new Float32Array(keys.length * 6);
  keys.forEach((k, i) => still.set([k.bank, k.side, k.x, k.kind, k.left, k.right], i * 6));
  const stillBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, stillBuf);
  gl.bufferData(gl.ARRAY_BUFFER, still, gl.STATIC_DRAW);
  for (const [i, size, from] of [[2, 4, 0], [3, 2, 16]]) {
    gl.enableVertexAttribArray(i);
    gl.vertexAttribPointer(i, size, gl.FLOAT, false, 24, from);
    gl.vertexAttribDivisor(i, 1);
  }
  const move = new Float32Array(keys.length * 2);
  const moveBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, moveBuf);
  gl.bufferData(gl.ARRAY_BUFFER, move.byteLength, gl.DYNAMIC_DRAW);
  gl.enableVertexAttribArray(4);
  gl.vertexAttribPointer(4, 2, gl.FLOAT, false, 0, 0);
  gl.vertexAttribDivisor(4, 1);
  gl.bindVertexArray(null);
  const sideKeys = keys.filter((k) => k.bank === 0).length; // they come first
  const on = { sides: true, circle: true, turned: 0 };

  // The key under the pointer: each one's middle line, as the camera sees it,
  // from the fallboard to its front edge. Mirrors KEY_VS.
  const ends = [new Float32Array(2), new Float32Array(2)];
  function keyUnder(v, slot, wide) {
    if (!prefs.dotEq || kit.hand.here < 0.3) return -1;
    const { st, half } = v;
    const [x, y] = kit.hand.at.screen;
    const relief = Math.max(0.1, v.relief);
    const shrink = (v.camD - Z.eq) / v.camD;
    const [sin, cos] = [Math.sin(0.62), Math.cos(0.62)];
    let best = -1;
    for (let i = 0; i < sideKeys; i++) {
      const k = keys[i];
      if (k.kind === KINDS.rail) continue;
      const black = k.kind === KINDS.black;
      if (best >= 0 && !black) continue; // a black key lies over the white ones
      const u = (k.x * wide) / half;
      const air = Math.sin(v.time * 0.5 + k.side * (slot.inner / half + u) * 0.4) * 0.016;
      const wx = st.cx - st.w / 2 + k.side * (slot.inner + k.x * wide);
      const wy = st.h / 2 - slot.y + (0.46 + air + u * u * 0.012) * half;
      const wz = u * u * 0.035 * relief * half;
      const long = 1.36 * half * (black ? 0.63 : 1);
      const lift = black ? 0.42 * wide : 0;
      for (const e of [0, 1]) {
        const p = project(v.PV, wx * shrink, (wy - cos * long * e + sin * lift) * shrink, (wz + sin * long * e + cos * lift) * shrink + Z.eq);
        ends[e][0] = ((p[0] + 1) / 2) * st.w;
        ends[e][1] = ((1 - p[1]) / 2) * st.h;
      }
      const [a, b] = ends;
      const t = (y - a[1]) / (b[1] - a[1]);
      if (t < 0 || t > 1.05) continue;
      if (Math.abs(x - a[0] - (b[0] - a[0]) * t) < wide * (black ? 0.32 : 0.52)) best = i;
    }
    return best;
  }

  return {
    release: layer.release,
    edge(v) {
      const p = use(edge);
      gl.uniform1f(p.u.uTime, v.time);
      kit.edgeBand(p, 90 * kit.edge.unit, 52 * kit.edge.unit);
    },
    draw(v) {
      const { st, half, g, relief } = v;
      const slot = eqSlot(st);
      // White keys as wide as they should be for their length, and a whole
      // number of them to the window.
      const seen = Math.max(5, Math.min(WHITES - 2, Math.round(slot.span / (half * 0.235))));
      const wide = slot.span / seen;
      hands.place(seen);
      on.sides = prefs.dotEq;
      on.circle = prefs.dotRing;
      on.turned = v.spin / (Math.PI * 2);
      hands.step(v.dt, audio, g, on, keyUnder(v, slot, wide), kit.hand.here * (0.45 + 0.55 * kit.hand.press));
      bands.update(v);

      kit.motes(v);
      kit.drawClock(relief);

      if (prefs.dotEq || prefs.dotRing) {
        for (let i = 0; i < keys.length; i++) {
          move[i * 2] = hands.pos[i];
          move[i * 2 + 1] = hands.glow[i];
        }
        gl.bindBuffer(gl.ARRAY_BUFFER, moveBuf);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, move);
        const [W, H] = kit.size();
        layer.begin(W, H);
        const p = use(key);
        gl.uniformMatrix4fv(p.u.uPV, false, v.PV);
        gl.uniform2f(p.u.uCenter, st.cx, st.cy);
        gl.uniform2f(p.u.uStage, st.w, st.h);
        gl.uniform4f(p.u.uSlot, slot.y, slot.inner, slot.span, wide);
        gl.uniform1f(p.u.uHalf, half);
        gl.uniform1f(p.u.uD, v.camD);
        gl.uniform1f(p.u.uEqZ, Z.eq);
        gl.uniform1f(p.u.uTime, v.time);
        gl.uniform1f(p.u.uRelief, Math.max(0.1, relief));
        gl.uniform1f(p.u.uPump, v.pump);
        gl.uniform1f(p.u.uSpin, v.spin);
        gl.uniform1f(p.u.uLoud, v.loud);
        gl.uniform3fv(p.u.uEye, kit.eye(v));
        gl.uniform4f(p.u.uAvoid, v.avoid[0], v.avoid[1], v.avoid[2], v.avoid[3]);
        gl.bindVertexArray(vao);
        const draw = (from, count, mirror) => {
          gl.uniform1f(p.u.uMirror, mirror);
          // Instances from the middle of the buffers: move where they start.
          gl.bindBuffer(gl.ARRAY_BUFFER, moveBuf);
          gl.vertexAttribPointer(4, 2, gl.FLOAT, false, 0, from * 8);
          gl.bindBuffer(gl.ARRAY_BUFFER, stillBuf);
          gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 24, from * 24);
          gl.vertexAttribPointer(3, 2, gl.FLOAT, false, 24, from * 24 + 16);
          gl.drawElementsInstanced(gl.TRIANGLES, corners, gl.UNSIGNED_SHORT, 0, count);
          kit.stats.drawCalls++;
        };
        if (prefs.dotEq) {
          draw(0, sideKeys, 1);
          gl.enable(gl.BLEND);
          draw(0, sideKeys, -1);
          gl.disable(gl.BLEND);
        }
        if (prefs.dotRing) draw(sideKeys, keys.length - sideKeys, 1);
        layer.end();
        kit.toScene();
        gl.enable(gl.BLEND);
        const l = use(lay);
        textures(gl, [[l.u.uLayer, layer.tex]]);
        kit.full();
        kit.stats.bars = seen * 2;
      }

      const p = use(front);
      setArt(gl, p, v, [[p.u.uBands, bands.tex]]);
      setPlace(gl, p, v);
      gl.uniform1f(p.u.uProgress, v.progress);
      gl.uniform1f(p.u.uLoud, v.loud);
      gl.uniform1f(p.u.uLace, prefs.dotLace ? 1 : 0);
      gl.uniform1f(p.u.uGrip, v.grip);
      gl.uniform2f(p.u.uTurn, v.cam.yaw.x, v.cam.pitch.x);
      const back = half * 2.05;
      kit.plane(p, Z.cover, st.cx - back, st.cy - back, st.cx + back, st.cy + back);
    },
  };
}
