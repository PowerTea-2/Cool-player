// How the stage's camera and its cover answer the pointer and the music.
//
// Three things move them, and they are kept apart:
//
//   the sound      always, beat or no beat. The camera leans in as the music
//                  swells and wanders quicker the more the sound changes; the
//                  cover breathes with the lows. All of it slow and continuous.
//   single blows   in proportion to how far they stand out. Only a real one
//                  shakes the camera, and one is enough: it takes no rhythm.
//   the beat       only while the engine is following one, and by how sure of
//                  it it is. Without that, hits are accents: they still lean
//                  the camera, by a third as much.
//
// Nothing here is worked out from the tempo. A number of beats a minute says
// how fast a beat would be, not that there is one.
//
// It only does sums, so the tests run it as the stage does.

import { inTime } from "../signals.js";
import { spring } from "./spring.js";

// Below this a blow is part of the playing: steady kicks settle at 0.2 or 0.3,
// and a melody's accents seldom go further. From here on the shake grows with
// the square, so it is seen from about 0.6 and is at its full only for the few
// blows a track is remembered by.
export const SHAKES_FROM = 0.45;
const ALONE = 0.3; // what a hit is worth to the camera when it's part of no beat
const SAME_BLOW = 0.05; // seconds in which a hit and the beat it falls on are one push

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const ease = (x, target, rate, dt) => x + (target - x) * (1 - Math.exp(-rate * dt));
const beyond = (x) => (Math.max(0, x - SHAKES_FROM) / (1 - SHAKES_FROM)) ** 2;

/** @param motion one of MOTION, @param random 0..1, which way a jolt goes */
export function createCamera(motion, random = Math.random) {
  const at = () => ({ x: 0, v: 0 });
  const cam = { yaw: at(), pitch: at(), roll: at(), panX: at(), panY: at(), dolly: at(), shakeX: at(), shakeY: at() };
  let idle = 0;
  let drift = 0;
  let pushed = 0; // how hard it has just been pushed in

  return {
    ...cam,
    /**
     * @param g the user's response: overall and per band
     * @param punch how much of the music's push gets through, 0..1
     * @param pointer x, y (-1..1) and whether it is still
     * @param depth how far the pointer turns it, @param reach how far it may slide aside
     */
    step(dt, audio, { g, punch, pointer, depth, reach }) {
      const [kick, mid] = audio.hitEvents;
      const beat = inTime(audio);

      // The pointer orbits it around the cover; after a few still seconds it
      // drifts on its own. Underdamped, so every move overshoots.
      idle = ease(idle, pointer.still ? 1 : 0, pointer.still ? 0.6 : 5, dt);
      drift += dt * motion.drift * (0.6 + 0.5 * audio.swell + 1.1 * audio.change);
      const px = pointer.x + (0.55 * Math.sin(drift * 0.21) - pointer.x) * idle;
      const py = pointer.y + (0.4 * Math.sin(drift * 0.29 + 1.3) - pointer.y) * idle;
      const [stiff, damp] = motion.follow;
      const turn = depth * motion.turn;
      spring(cam.yaw, -px * 0.42 * turn, stiff, damp, dt);
      spring(cam.pitch, -py * 0.3 * turn, stiff, damp, dt);
      spring(cam.panX, -px * 70 * reach * turn, stiff, damp, dt);
      spring(cam.panY, py * 50 * reach * turn, stiff, damp, dt);

      // In: a low hit, or the beat it falls on, whichever is more. The two may
      // come a frame apart, and one stroke is one push.
      const push = Math.max(kick * 0.9 * g.low * (ALONE + (1 - ALONE) * beat), audio.beatEvent * 0.5 * g.I * beat);
      if (push > 0.04) cam.dolly.v += Math.max(0, push - pushed) * punch * motion.kick;
      pushed = Math.max(push, pushed * Math.exp(-dt / SAME_BLOW));
      // Rolled by the mids' hits, one way or the other.
      if (mid > 0.05) cam.roll.v += (random() < 0.5 ? -1 : 1) * mid * 0.35 * g.mid * (ALONE + (1 - ALONE) * beat) * punch * motion.roll;
      // A blow drives it in, and one that stands far enough out shakes it.
      if (audio.bigHitEvent > 0) {
        cam.dolly.v += audio.bigHitEvent * 1.5 * g.I * punch * motion.hit;
        const jolt = (beyond(audio.bigHit) - beyond(audio.bigHit - audio.bigHitEvent)) * 1400 * punch * motion.shake;
        cam.shakeX.v += (random() - 0.5) * jolt;
        cam.shakeY.v += (random() - 0.5) * jolt;
      }

      spring(cam.dolly, 0.03 * audio.swell * g.I * motion.lean * (0.4 + 0.6 * punch), 120, 9, dt);
      cam.dolly.x = clamp(cam.dolly.x, -0.2, 0.35);
      spring(cam.roll, 0, 34, 5, dt);
      spring(cam.shakeX, 0, 220, 12, dt);
      spring(cam.shakeY, 0, 220, 12, dt);
    },
  };
}

/** The size the cover makes for, 1 being its own: it breathes with the lows, swells on a blow and lifts on a followed beat. */
export function coverSize(audio, motion, g, punch) {
  const sound = 0.05 * audio.bands[0] * g.low + 0.02 * audio.swell * g.I;
  const struck = 0.12 * audio.bigHit * g.I + 0.03 * audio.beatPulse * inTime(audio) * g.I;
  return 1 + motion.bounce * (sound + struck) * (0.4 + 0.6 * punch);
}

/**
 * A matrix is refreshed from the top down, over and over. While a beat is
 * followed a sweep takes a whole number of beats and starts on one; otherwise
 * it runs at its own rate. Returns where it stands after `dt`, 0..1.
 */
export function sweepOn(scan, dt, rate, audio) {
  if (!audio.beatLocked) return (scan + dt * rate) % 1;
  const beats = Math.max(1, Math.round(audio.tempoBpm / 60 / rate));
  const off = audio.beatPhase - scan * beats;
  const pull = ((off - Math.round(off)) / beats) * (1 - Math.exp(-dt * 3));
  return (scan + (dt * audio.tempoBpm) / 60 / beats + pull + 1) % 1;
}
