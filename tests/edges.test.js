// The wave round the window's edge: a closed line, waves that only ever run
// along it, and music that changes how high they are.

import assert from "node:assert/strict";
import { test } from "node:test";
import { EDGE_POINTS as N, MAX_RUNS, createEdgeWave, layLights } from "../src/js/gl/edges.js";
import { MOTION } from "../src/js/gl/motion.js";
import { G, beatAt, height, held, pad, play, repeated } from "./play.js";

const WINDOWS = [[1280, 800], [2560, 1080], [3840, 2160], [390, 844], [900, 600], [300, 200]];
const THEMES = Object.keys(MOTION);

const trace = (w, h) => {
  const { edge } = play({ secs: 0.05, w, h });
  return { path: edge.path, length: edge.length, inset: edge.inset };
};
const at = (path, i) => path.subarray(((i % N) + N) % N * 4, (((i % N) + N) % N) * 4 + 4);

for (const [w, h] of WINDOWS) {
  test(`the line round a ${w}x${h} window is closed, even and smooth`, () => {
    const { path, length, inset } = trace(w, h);
    const step = length / N;
    let turned = 0;
    let bend = null;
    for (let i = 0; i < N; i++) {
      const [x, y, nx, ny] = at(path, i);
      const [x2, y2, nx2, ny2] = at(path, i + 1); // past the last comes the first
      const gone = Math.hypot(x2 - x, y2 - y);
      assert.ok(Math.abs(gone / step - 1) < 0.002, `place ${i}: ${gone} of ${step}`);
      assert.ok(Math.abs(Math.hypot(nx, ny) - 1) < 1e-5);
      // Inward is square to the way it runs: never a step at a corner.
      assert.ok(Math.abs(((x2 - x) * (nx + nx2) + (y2 - y) * (ny + ny2)) / gone) < 0.01);
      const turn = Math.atan2(nx * ny2 - ny * nx2, nx * nx2 + ny * ny2);
      turned += turn;
      if (bend !== null) assert.ok(Math.abs(turn - bend) < 0.02, `place ${i}: its bend jumps`);
      bend = turn;
      assert.ok(x >= inset - 0.01 && x <= w - inset + 0.01 && y >= inset - 0.01 && y <= h - inset + 0.01, "stays inside the window");
      assert.ok(Math.min(x, w - x, y, h - y) < inset + 50, "and by its edge");
    }
    assert.ok(Math.abs(turned - Math.PI * 2) < 1e-4, "once round, to the right");
    // Inward means toward the middle.
    for (const i of [0, N / 4, N / 2, (3 * N) / 4]) {
      const [x, y, nx, ny] = at(path, i);
      assert.ok(nx * (w / 2 - x) + ny * (h / 2 - y) > 0);
    }
  });
}

test("it runs over the top, down the right, back along the foot and up the left", () => {
  const { path } = trace(1280, 800);
  const near = (x, y) => {
    let best = 0;
    for (let i = 0; i < N; i++) if (Math.hypot(path[i * 4] - x, path[i * 4 + 1] - y) < Math.hypot(path[best * 4] - x, path[best * 4 + 1] - y)) best = i;
    return best;
  };
  const [top, right, foot, left] = [near(640, 0), near(1280, 400), near(640, 800), near(0, 400)];
  assert.ok(top < right && right < foot && foot < left, `${top} ${right} ${foot} ${left}`);
});

/** How far round the wave has moved from one picture to the next, in places. */
function shift(from, to, most = 60) {
  let best = 0;
  let like = -Infinity;
  for (let s = -most; s <= most; s++) {
    let sum = 0;
    for (let i = 0; i < N; i += 2) sum += from[i * 4] * to[(((i + s) % N) + N) % N * 4];
    if (sum > like) {
      like = sum;
      best = s;
    }
  }
  return best;
}

for (const theme of THEMES) {
  test(`${theme}: with no sound at all it still flows, shallow and clockwise`, () => {
    const { edge } = play({ theme, secs: 1 });
    const was = Float32Array.from(edge.wave);
    const { most } = height(edge);
    assert.ok(most > 1 && most < 15, `${most} px`);
    // A third of a second on: the same waves, further round.
    const audio = play({ secs: 0.1 }).audio;
    for (let i = 0; i < 20; i++) edge.step(1 / 60, audio, G, 1280, 800, 1);
    assert.ok(shift(was, edge.wave) >= 2, `moved ${shift(was, edge.wave)} places`);
  });

  test(`${theme}: it has no seam and its slope is its own`, () => {
    const { edge } = play({ theme, secs: 3.1, music: (t) => ({ bands: [0.7, 0.7, 0.7], change: 0.4, hits: [repeated(t, 0.5), 0, repeated(t, 0.25)], impact: held(t, 2.6, 0.95) }) });
    const step = edge.length / N;
    for (let i = 0; i < N; i++) {
      const [before, , , ] = at(edge.wave, i - 1);
      const [, slope] = at(edge.wave, i);
      const [after] = at(edge.wave, i + 1);
      assert.ok(Math.abs((after - before) / (2 * step) - slope) < 0.06, `place ${i}`);
      assert.ok(Math.abs(after - before) < 2 * step * 1.5, `place ${i}: too steep to be a wave`);
    }
  });

  test(`${theme}: bass swells the wave that is there, and it settles again`, () => {
    const heights = [];
    play({ theme, secs: 5, music: (t) => ({ hits: [held(t, 1, 0.9), 0, 0] }), each: ({ edge }) => heights.push(height(edge).rms) });
    const rest = heights[55];
    const most = Math.max(...heights.slice(60, 90));
    assert.ok(most > 1.5 * rest, `${rest} to ${most}`);
    assert.ok(heights[61] < 0.9 * most, "it rises, it doesn't jump");
    assert.ok(heights[299] < 1.15 * rest && heights[299] > 0.6 * rest, "back where it was");
    // Down all the way, no second swell.
    const peak = heights.indexOf(most);
    assert.ok(heights[peak + 60] < most && heights[peak + 120] < heights[peak + 30]);
  });

  test(`${theme}: held sound keeps it fuller, beat or no beat`, () => {
    const quiet = play({ theme, secs: 12 }).edge;
    const full = play({ theme, secs: 12, music: () => ({ bands: [0.6, 0.7, 0.5], change: 0.3 }) }).edge;
    assert.ok(height(full).rms > 1.3 * height(quiet).rms);
    assert.ok(full.feel.hold > 0.4 && full.feel.lifted === 0 && full.feel.low === 0);
  });
}

test("a pad moves it without a single swell on a beat", () => {
  const holds = [];
  play({
    secs: 40,
    music: (t) => ({ ...pad(t), ...beatAt(t, 120, 0.45), beat_locked: false }),
    each: ({ edge }) => {
      assert.equal(edge.feel.lifted, 0);
      assert.equal(edge.feel.low, 0);
      assert.equal(edge.runs.some((x, i) => i % 4 === 1 && x > 0), false);
      holds.push(edge.feel.hold);
    },
  });
  const later = holds.slice(600);
  assert.ok(Math.max(...later) > 1.2 * Math.min(...later), "it follows the pad");
});

test("a followed beat lifts it on every beat, and a lost one stops", () => {
  const lifts = [];
  play({
    secs: 12,
    music: (t) => (t < 8 ? beatAt(t, 120) : { ...beatAt(t, 120, 0.25), beat_locked: false }),
    each: ({ edge }) => lifts.push(edge.feel.lifted),
  });
  let rises = 0;
  for (let i = 61; i < 480; i++) if (lifts[i] > 0.3 && lifts[i - 1] <= 0.3) rises++;
  assert.equal(rises, 14, "seven seconds of two a second");
  assert.ok(Math.max(...lifts.slice(510)) < 0.02);
});

test("a kick on the beat is one swell, not two", () => {
  const most = (music) => {
    let m = 0;
    play({ secs: 6, music, each: ({ t, edge }) => t > 2 && (m = Math.max(m, height(edge).rms)) });
    return m;
  };
  const kick = most((t) => ({ hits: [repeated(t, 0.5, 0.8), 0, 0] }));
  const both = most((t) => ({ hits: [repeated(t, 0.5, 0.8), 0, 0], ...beatAt(t, 120) }));
  assert.ok(both < 1.1 * kick, `${both} against ${kick}`);
});

test("a blow sends waves both ways along the line, and nowhere else", () => {
  const seen = [];
  play({
    secs: 4,
    music: (t) => ({ impact: held(t, 1, 0.9) }),
    each: ({ t, edge }) => {
      const on = [];
      for (let i = 0; i < MAX_RUNS; i++) if (edge.runs[i * 4 + 1] > 0.02) on.push(Array.from(edge.runs.subarray(i * 4, i * 4 + 4)));
      seen.push({ t, on, length: edge.length });
      for (const [place] of on) assert.ok(place >= 0 && place <= edge.length);
    },
  });
  const during = seen.filter((s) => s.on.length);
  assert.ok(during[0].t >= 1 && during.at(-1).t < 3, `from ${during[0].t} to ${during.at(-1).t}`);
  for (const s of during) assert.deepEqual(s.on.map((r) => r[2]).sort(), [-1, 1]);
  // They part from one place at the same speed.
  const { on, length } = during[30];
  const first = during[0].on;
  const gone = on.map(([place], i) => {
    const d = (place - first[i][0]) * on[i][2];
    return ((d % length) + length) % length;
  });
  assert.ok(Math.abs(gone[0] - gone[1]) < 1 && gone[0] > 300, `${gone}`);
  // And die out as they go.
  const strengths = during.map((s) => s.on[0][1]);
  assert.ok(strengths.at(-1) < 0.1 * Math.max(...strengths));
});

test("steady kicks send no runs", () => {
  play({
    secs: 8,
    music: (t) => ({ hits: [repeated(t, 0.5, 0.9), 0, 0], impact: repeated(t, 0.5, 0.3), ...beatAt(t, 120) }),
    each: ({ edge }) => assert.equal(edge.runs.some((x, i) => i % 4 === 1 && x > 0), false),
  });
});

for (const [w, h] of WINDOWS) {
  test(`in a ${w}x${h} window it stays by the edge however hard it is driven`, () => {
    for (const theme of THEMES) {
      play({
        theme,
        secs: 3,
        fps: 30,
        w,
        h,
        strength: 2,
        music: (t) => ({ bands: [1, 1, 1], change: 1, hits: [repeated(t, 0.2), repeated(t, 0.15), repeated(t, 0.1)], impact: repeated(t, 0.3), ...beatAt(t, 180, 1, 1) }),
        each: ({ edge }) => {
          for (let o = 0; o < N * 4; o += 4) {
            const x = edge.wave[o];
            assert.ok(Number.isFinite(x));
            assert.ok(x > -edge.inset, "past the window's edge");
            assert.ok(x < 40 * edge.unit, `${x} px in, in a window ${h} high`);
          }
        },
      });
    }
  });
}

test("the setting: off is off, and more is more", () => {
  const music = (t) => ({ bands: [0.6, 0.6, 0.5], hits: [repeated(t, 0.5, 0.8), 0, 0], impact: held(t, 1.5, 0.9) });
  const at = (strength) => {
    let sum = 0;
    const { edge } = play({ secs: 3, music, strength, each: (s) => (sum += height(s.edge).rms) });
    return { sum, level: edge.level };
  };
  assert.deepEqual(at(0), { sum: 0, level: 0 });
  const [low, usual, high] = [at(0.3), at(1), at(2)];
  assert.ok(low.sum < 0.6 * usual.sum && usual.sum < 0.8 * high.sum, `${low.sum} ${usual.sum} ${high.sum}`);
  assert.ok(low.level < usual.level && usual.level < high.level);
});

test("it can be switched off and on while a blow is under way", () => {
  const { edge, audio } = play({ secs: 1.3, music: (t) => ({ impact: held(t, 1.1, 0.9) }) });
  assert.ok(edge.runs.some((x, i) => i % 4 === 1 && x > 0));
  edge.step(1 / 60, audio, G, 1280, 800, 0);
  assert.equal(edge.level, 0);
  audio.bigHitEvent = 0;
  edge.step(1 / 60, audio, G, 1280, 800, 1);
  assert.equal(edge.runs.some((x, i) => i % 4 === 1 && x > 0), false, "it doesn't come back with it");
  assert.ok(height(edge).most > 1);
});

test("a new window size lays a new line and keeps the waves whole", () => {
  const edge = createEdgeWave(MOTION.dot.edges);
  const { audio } = play({ secs: 0.1 });
  edge.step(1 / 60, audio, G, 1280, 800, 1);
  const { version, length } = edge;
  edge.step(1 / 60, audio, G, 1280, 800, 1);
  assert.equal(edge.version, version);
  edge.step(1 / 60, audio, G, 1920, 1080, 1);
  assert.ok(edge.version > version && edge.length > length);
  // First and last place meet: a whole number of waves goes round.
  const step = edge.length / N;
  assert.ok(Math.abs(at(edge.wave, 0)[0] - at(edge.wave, -1)[0]) < step * 0.5);
});

test("Dot's lights: a full matrix along the edge, each by its place on the line", () => {
  for (const [w, h] of WINDOWS) {
    const { path, length } = trace(w, h);
    const pitch = 10;
    const rows = 5;
    const lights = layLights(w, h, pitch, rows, path);
    const across = Math.max(2 * rows, Math.round(w / pitch));
    const down = Math.max(2 * rows, Math.round(h / pitch));
    assert.equal(lights.length / 4, across * down - (across - 2 * rows) * (down - 2 * rows));
    for (let o = 0; o < lights.length; o += 4) {
      const [x, y, place, deep] = lights.subarray(o, o + 4);
      assert.ok(Math.min(x, w - x, y, h - y) < rows * Math.max(w / across, h / down));
      const [px, py, nx, ny] = at(path, place);
      // Straight in from its place, as near as the spacing of the places allows.
      const aside = Math.abs((x - px) * ny - (y - py) * nx);
      assert.ok(aside < length / N, `${w}x${h}: ${aside} px beside its place`);
      assert.ok(Math.abs(Math.abs((x - px) * nx + (y - py) * ny) - Math.abs(deep)) < 0.01);
    }
  }
});
