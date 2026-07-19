// Shared "big hit" detector — the mechanism behind doc §27's core
// principle: tier your beats. A normal beat gets a small, near-subliminal
// reaction; the full version of any effect is reserved for a separate,
// higher threshold (drops, chorus, actual peaks). Multiple effects
// (album-art impact, edge streaks, vignette pulse) all read the *same*
// pulse value from one detector instance, so they fire together on the
// same moments instead of each independently — and inconsistently —
// guessing at what counts as a hit.
//
// Edge-triggered on bass crossing a high threshold, with a cooldown so a
// sustained loud passage doesn't retrigger every frame, and a per-frame
// decay so effects can read a smoothly-fading "how big was the last hit"
// value rather than a bare boolean.

const THRESHOLD = 0.72;
const COOLDOWN_MS = 220;
const DECAY_PER_MS = 0.0065; // ~150ms to fade to near-zero after a hit

export function createBigHitDetector() {
  let wasAbove = false;
  let lastHitAt = -Infinity;
  let pulse = 0;
  let lastFrameAt = null;

  return function update(bass, now) {
    const isAbove = bass > THRESHOLD;
    if (isAbove && !wasAbove && now - lastHitAt > COOLDOWN_MS) {
      pulse = 1.0;
      lastHitAt = now;
    }
    wasAbove = isAbove;

    const dt = lastFrameAt === null ? 16 : now - lastFrameAt;
    lastFrameAt = now;
    pulse = Math.max(0, pulse - DECAY_PER_MS * dt);

    return pulse;
  };
}
