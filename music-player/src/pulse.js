// Bass-driven "beat pulse": a subtle zoom on the background art and the
// now-playing text, envelope-followed (fast attack, slow release) around
// the smoothed bass band — same jump-and-settle idea as the firefly
// bounce, applied to scale instead of height.
//
// Deliberately scoped to #stage and #now-playing only. #transport and
// #library-panel are never touched here, so buttons/seek bar/search stay
// exactly where you expect them to click even while the background pulses.
//
// The optional `getBigHit` layers doc §28's "punch" on top of this same
// ambient zoom (rather than a separate module also touching #stage's
// transform — only one thing may own that per frame, or the two fight).
// Chromatic aberration/blur for the album art itself lives in
// albumImpact.js instead, since `filter` is a separate CSS property that
// doesn't collide with `transform` here.

const SMOOTHING = 0.18;
const ATTACK = 0.35; // fast zoom on a bass hit, but not so fast it tracks every small fluctuation
const RELEASE = 0.07; // slow settle back to resting scale
const MAX_ZOOM = 0.4; // ambient extra scale at full bass — up to 40% bigger
const BIG_HIT_EXTRA_ZOOM = 0.3; // additional punch layered on top, on a real peak only

export function initBeatPulse(getBass, getBigHit) {
  const stage = document.getElementById("stage");
  const nowPlaying = document.getElementById("now-playing");

  let smoothedBass = 0;
  let scale = 1;
  let lastTransform = "";

  function frame() {
    const raw = getBass();
    smoothedBass += (raw - smoothedBass) * SMOOTHING;

    const target = 1 + smoothedBass * MAX_ZOOM;
    const rate = target > scale ? ATTACK : RELEASE;
    scale += (target - scale) * rate;

    const bigHit = getBigHit ? getBigHit() : 0;
    const combinedScale = scale + bigHit * BIG_HIT_EXTRA_ZOOM;

    const transform = `translateZ(0) scale(${combinedScale.toFixed(4)})`;
    if (transform !== lastTransform) {
      if (stage) stage.style.transform = transform;
      if (nowPlaying) nowPlaying.style.transform = transform;
      lastTransform = transform;
    }

    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}
