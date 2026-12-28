// From the engine's snapshots to what the visuals are told: every event once,
// nothing on the beat unless one is being followed.

import assert from "node:assert/strict";
import { test } from "node:test";
import { createSignals, inTime } from "../src/js/signals.js";
import { beatAt, held, pad, play, repeated, snapshot } from "./play.js";

/** Everything that may only move on a beat. */
const onBeat = (a) => [a.beatEvent, a.beatPulse, a.beatPhase, a.tempoBpm, inTime(a)];
const still = (a) => assert.deepEqual(onBeat(a), [0, 0, 0, 0, 0]);

for (const fps of [30, 60, 144]) {
  test(`an event is seen once at ${fps} frames a second`, () => {
    let hits = 0;
    let onsets = 0;
    let beats = 0;
    play({
      secs: 8,
      fps,
      music: (t) => {
        const hit = repeated(t, 0.5, 0.7);
        return { hits: [hit, 0, 0], onsets: [hit * 255, 0, 0, 0, 0, 0, 0, 0], ...beatAt(t, 120) };
      },
      each: ({ audio }) => {
        if (audio.hitEvents[0]) hits++;
        if (audio.onsetEvents[0]) onsets++;
        if (audio.beatEvent) beats++;
      },
    });
    assert.deepEqual([hits, onsets, beats], [16, 16, 16]);
  });
}

test("an event ends with its frame when no new snapshot comes", () => {
  const seen = [];
  play({
    secs: 0.2,
    music: (t) => (t < 0.01 ? { hits: [0.8, 0, 0], ...beatAt(t, 120) } : null),
    each: ({ audio }) => seen.push([audio.hitEvents[0], audio.beatEvent]),
  });
  assert.equal(seen.filter(([hit]) => hit > 0).length, 1);
  assert.equal(seen.filter(([, beat]) => beat > 0).length, 1);
});

test("a hit on the tail of another is a hit of its own", () => {
  let hits = 0;
  play({ secs: 0.5, music: (t) => ({ hits: [Math.max(held(t, 0.1, 0.5), held(t, 0.15, 0.6)), 0, 0] }), each: ({ audio }) => (hits += audio.hitEvents[0] > 0) });
  assert.equal(hits, 2);
});

test("a blow given in two parts adds up to one", () => {
  let sum = 0;
  let most = 0;
  play({
    secs: 0.5,
    music: (t) => ({ impact: Math.max(held(t, 0.1, 0.5), held(t, 0.13, 0.9)) }),
    each: ({ audio }) => {
      sum += audio.bigHitEvent;
      most = Math.max(most, audio.bigHit);
    },
  });
  assert.ok(most > 0.8 && most <= 0.9, `${most}`);
  assert.ok(sum < 1.25, `the parts add up to ${sum}`);
});

test("silence moves nothing", () => {
  play({
    secs: 3,
    each: ({ audio }) => {
      still(audio);
      assert.deepEqual([...audio.hitEvents, ...audio.hitPulse, audio.bigHit, audio.bigHitEvent, audio.energy, audio.swell, audio.change], new Array(11).fill(0));
    },
  });
});

test("a tempo is not a beat", () => {
  // Whatever else a snapshot says, without the lock there is no beat in it.
  play({ secs: 6, music: (t) => ({ ...pad(t), ...beatAt(t, 120, 0.45), beat_locked: false }), each: ({ audio }) => still(audio) });
});

test("a pad is felt without an event", () => {
  const swell = [];
  play({
    secs: 20,
    music: pad,
    each: ({ audio }) => {
      still(audio);
      assert.equal(audio.hitEvents[0] + audio.hitEvents[1] + audio.hitEvents[2] + audio.bigHitEvent, 0);
      swell.push(audio.swell);
    },
  });
  const later = swell.slice(300);
  assert.ok(Math.min(...later) > 0.1, "it is there all along");
  assert.ok(Math.max(...later) - Math.min(...later) > 0.08, "and follows the pad up and down");
});

test("the phase runs on between snapshots", () => {
  // The engine answers ten times a second, the screen draws 120.
  const off = [];
  let next = 0;
  play({
    secs: 6,
    fps: 120,
    music: (t) => {
      if (t < next) return null;
      next += 0.1;
      return beatAt(t, 150);
    },
    each: ({ t, audio }) => {
      const d = audio.beatPhase - ((t * 150) / 60);
      off.push(d - Math.round(d));
      assert.ok(audio.beatPhase >= 0 && audio.beatPhase < 1);
    },
  });
  assert.ok(Math.max(...off.map(Math.abs)) < 0.02, `off by ${Math.max(...off.map(Math.abs))} of a beat`);
});

test("another track's phase is taken, not eased toward", () => {
  const { signals, audio } = play({ secs: 2, music: (t) => beatAt(t, 120) });
  const elsewhere = (audio.beatPhase + 0.4) % 1;
  signals.ingest(snapshot({ ...beatAt(0, 90), beat_phase: elsewhere }), 1 / 60);
  assert.deepEqual([audio.tempoBpm, audio.beatPhase], [90, elsewhere]);
  // A hair off is only the engine's clock being coarse: that is eased out.
  signals.ingest(snapshot({ ...beatAt(0, 90), beat_phase: (elsewhere + 0.05) % 1 }), 1 / 60);
  const moved = (audio.beatPhase - elsewhere + 1) % 1;
  assert.ok(moved > 0.005 && moved < 0.03, `${moved}`);
});

test("a beat that is lost stops at once", () => {
  const { signals, audio } = play({ secs: 4, music: (t) => ({ ...beatAt(t, 120), beat: held(t, 3.95) }) });
  assert.ok(audio.beatLocked && audio.beatPulse > 0.5);
  // The engine has let go of it, but goes on telling how sure it still is.
  signals.ingest(snapshot({ beat_confidence: 0.2 }), 1 / 60);
  assert.deepEqual([audio.beatLocked, audio.tempoBpm, audio.beatPhase, audio.beatEvent, inTime(audio)], [false, 0, 0, 0, 0]);
  assert.equal(audio.beatConfidence, 0.2);
  for (let i = 0; i < 15; i++) signals.advance(1 / 60);
  assert.ok(audio.beatPulse < 0.02, "the last pulse is gone in a quarter of a second");
  assert.equal(audio.beatPhase, 0, "and no phase is made up");
});

test("pausing ends the beat", () => {
  const { signals, audio } = play({ secs: 2, music: (t) => beatAt(t, 120) });
  // A paused engine may still hold the last figures.
  signals.ingest(snapshot({ ...beatAt(2, 120), playing: false }), 1 / 60);
  assert.equal(audio.beatLocked, false);
  assert.equal(audio.beatConfidence, 0);
});

test("an engine that stops answering has no beat", () => {
  const { signals, audio } = play({ secs: 2, music: (t) => beatAt(t, 120) });
  signals.disconnect();
  assert.deepEqual([audio.connected, audio.beatLocked, audio.beatConfidence, audio.tempoBpm], [false, false, 0, 0]);
});

test("the mood doesn't need a tempo", () => {
  const loud = { bands: [0.7, 0.6, 0.6], short_term_lufs: -9 };
  const none = play({ secs: 30, music: () => loud }).audio.temperament;
  const slow = play({ secs: 30, music: (t) => ({ ...loud, ...beatAt(t, 70) }) }).audio.temperament;
  const fast = play({ secs: 30, music: (t) => ({ ...loud, ...beatAt(t, 180) }) }).audio.temperament;
  assert.ok(slow < none && none < fast, `${slow} ${none} ${fast}`);
  assert.ok(none > 0.4);
});

test("nothing it is given is kept or changed", () => {
  const signals = createSignals();
  const f = snapshot({ hits: [0.5, 0, 0], ...beatAt(0, 120) });
  const was = JSON.stringify(f);
  signals.ingest(f, 1 / 60);
  signals.spend();
  signals.disconnect();
  assert.equal(JSON.stringify(f), was);
});
