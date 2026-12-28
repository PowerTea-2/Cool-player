// The camera and the cover: they answer what is heard, never a tempo.

import assert from "node:assert/strict";
import { test } from "node:test";
import { SHAKES_FROM, sweepOn } from "../src/js/gl/camera.js";
import { MOTION } from "../src/js/gl/motion.js";
import { beatAt, held, pad, play, reach, repeated, turns } from "./play.js";

const THEMES = Object.keys(MOTION);
const STILL = ["lacquer", "chrome", "phosphor"]; // no blow shakes these

/** Plays it and keeps where the camera and the cover were at every frame. */
function film(theme, secs, music, more = {}) {
  const f = { shake: [], dolly: [], yaw: [], roll: [], cover: [] };
  play({
    theme,
    secs,
    music,
    ...more,
    each: ({ camera, cover }) => {
      f.shake.push(Math.hypot(camera.shakeX.x, camera.shakeY.x));
      f.dolly.push(camera.dolly.x);
      f.yaw.push(camera.yaw.x);
      f.roll.push(camera.roll.x);
      f.cover.push(cover);
    },
  });
  return f;
}

for (const theme of THEMES) {
  test(`${theme}: in silence only the slow drift is left`, () => {
    const f = film(theme, 20, () => ({}));
    assert.equal(reach(f.shake), 0);
    assert.equal(reach(f.dolly), 0);
    assert.equal(reach(f.roll), 0);
    assert.deepEqual([Math.min(...f.cover), Math.max(...f.cover)], [1, 1]);
    assert.ok(reach(f.yaw) > 0.01, "it wanders");
  });

  test(`${theme}: a pad moves it, slowly and never in time`, () => {
    // The engine takes 120 BPM for likely, but not for a beat.
    const f = film(theme, 40, (t) => ({ ...pad(t), ...beatAt(t, 120, 0.45), beat_locked: false }));
    assert.equal(reach(f.shake), 0);
    assert.equal(reach(f.roll), 0);
    const dolly = f.dolly.slice(300);
    const cover = f.cover.slice(300);
    const [low, high] = [Math.min(...dolly), Math.max(...dolly)];
    assert.ok(low > 0 && high - low > low * 0.2, `leans in with the sound: ${low} to ${high}`);
    // The pad has 3.3 swells in this time, a beat would have had 70.
    assert.ok(turns(dolly, (high - low) * 0.05) <= 8, "leans no oftener than the pad swells");
    assert.ok(turns(cover, 1e-4) <= 8);
    const quickest = Math.max(...dolly.slice(1).map((x, i) => Math.abs(x - dolly[i])));
    assert.ok(quickest < 0.0005, `never jumps: ${quickest}`);
  });

  test(`${theme}: steady kicks don't shake it, followed or not`, () => {
    // Kicks that belong to the playing settle at an impact of 0.2 to 0.3.
    const kicks = (t) => ({ bands: [0.5, 0.3, 0.3], hits: [repeated(t, 0.5, 0.9), 0, 0], impact: repeated(t, 0.5, 0.3) });
    assert.equal(reach(film(theme, 8, kicks).shake), 0);
    assert.equal(reach(film(theme, 8, (t) => ({ ...kicks(t), ...beatAt(t, 120) })).shake), 0);
  });

  test(`${theme}: one blow is answered once, and by its size`, () => {
    const blow = (strength) => film(theme, 4, (t) => ({ hits: [held(t, 1, strength), 0, 0], impact: held(t, 1, strength) }));
    const [soft, hard] = [blow(0.55), blow(0.95)];
    if (STILL.includes(theme)) {
      assert.equal(reach(hard.shake), 0);
    } else {
      assert.ok(reach(soft.shake) > 0);
      assert.ok(reach(hard.shake) > 2 * reach(soft.shake));
      assert.ok(reach(hard.shake.slice(0, 59)) === 0, "not before it");
      assert.ok(reach(hard.shake.slice(150)) < 0.02 * reach(hard.shake), "over within a second and a half");
    }
    assert.ok(reach(hard.dolly) > reach(soft.dolly) && reach(soft.dolly) > 0);
    assert.ok(reach(hard.dolly.slice(180)) < 0.1 * reach(hard.dolly));
  });

  test(`${theme}: hits lean it in further on a followed beat`, () => {
    const kicks = (t) => ({ hits: [repeated(t, 0.5, 0.8), 0, 0] });
    const alone = reach(film(theme, 6, kicks).dolly);
    const sure = reach(film(theme, 6, (t) => ({ ...kicks(t), ...beatAt(t, 120, 0.95) })).dolly);
    const unsure = reach(film(theme, 6, (t) => ({ ...kicks(t), ...beatAt(t, 120, 0.35) })).dolly);
    assert.ok(sure > 2 * alone, `${sure} against ${alone}`);
    assert.ok(unsure < sure && unsure > alone, "by how sure of it the engine is");
  });

  test(`${theme}: losing the beat ends what moved on it`, () => {
    const f = film(theme, 12, (t) => (t < 6 ? { ...beatAt(t, 120) } : { ...beatAt(t, 120, 0.2), beat_locked: false }));
    assert.ok(reach(f.dolly.slice(60, 360)) > 0.0005);
    assert.ok(Math.max(...f.cover.slice(60, 360)) > 1.0005);
    assert.ok(reach(f.dolly.slice(480)) < 0.02 * reach(f.dolly), "at rest two seconds later");
    assert.equal(Math.max(...f.cover.slice(480)) < 1.0001, true);
  });
}

test("how the themes compare", () => {
  const blow = (t) => ({ hits: [held(t, 1, 0.9), 0, 0], impact: held(t, 1, 0.9) });
  const most = (theme, what) => reach(film(theme, 3, blow)[what]);
  assert.ok(most("ton618", "shake") < 0.3 * most("dot", "shake"));
  for (const theme of THEMES) if (theme !== "lacquer") assert.ok(most("lacquer", "dolly") < most(theme, "dolly"), theme);
});

test("the shake is the same at any frame rate", () => {
  const at = (fps) => reach(film("dot", 3, (t) => ({ impact: held(t, 1, 0.9) }), { fps }).shake);
  const [slow, usual, fast] = [at(30), at(60), at(240)];
  assert.ok(Math.abs(slow / usual - 1) < 0.15 && Math.abs(fast / usual - 1) < 0.15, `${slow} ${usual} ${fast}`);
});

test("a blow in two parts shakes no more than in one", () => {
  const shaken = (impact) => reach(film("dot", 3, (t) => ({ impact: impact(t) }), { fps: 240 }).shake);
  const one = shaken((t) => held(t, 1, 0.9));
  const two = shaken((t) => Math.max(held(t, 1, 0.6), held(t, 1.012, 0.9)));
  // A little more is what the first part has faded by when the second comes.
  assert.ok(two < 1.15 * one, `${two} against ${one}`);
  assert.ok(SHAKES_FROM > 0.3);
});

test("the refresh runs at its own rate without a beat, and on it with one", () => {
  const audio = { beatLocked: false, tempoBpm: 0, beatPhase: 0 };
  let scan = 0;
  for (let i = 0; i < 600; i++) scan = sweepOn(scan, 1 / 60, 0.62, audio);
  assert.ok(Math.abs(scan - ((10 * 0.62) % 1)) < 1e-6);
  // Whatever tempo is said to be likely changes nothing.
  audio.tempoBpm = 97;
  assert.equal(sweepOn(0.25, 1 / 60, 0.62, audio), 0.25 + 0.62 / 60);
  audio.beatLocked = true;
  for (const bpm of [60, 97, 124, 180]) {
    audio.tempoBpm = bpm;
    const starts = [];
    scan = 0.37;
    for (let i = 0; i < 60 * 30; i++) {
      const t = i / 60;
      audio.beatPhase = ((t * bpm) / 60) % 1;
      const was = scan;
      scan = sweepOn(scan, 1 / 60, 0.62, audio);
      if (scan < was && t > 15) starts.push(audio.beatPhase);
    }
    assert.ok(starts.length >= 5, `${bpm}: ${starts.length} sweeps in 15 s`);
    for (const p of starts) assert.ok(Math.min(p, 1 - p) < 0.06, `${bpm}: starts at ${p} of a beat`);
  }
});
