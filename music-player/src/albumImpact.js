// Album art "impact" — doc §28's replacement for the earlier sparks idea:
// implied force (camera/lens artifacts) instead of a literal prop, and it
// converges inward with everything else instead of flying outward.
//
// A brief RGB-channel split (chromatic aberration, via an SVG filter —
// there's no native CSS chromatic-aberration filter) plus a short blur +
// growing drop-shadow "punch", gated by beat tier: a small aberration
// flicker on ordinary beats (driven by treble — highs read as sharp/fast
// per §27's per-band roles), the full punch reserved for real peaks (the
// shared big-hit pulse from bigHit.js).
//
// Deliberately only touches #art-sharp's `filter` and `box-shadow` — never
// `transform`, which parallax.js already owns on this same element. Two
// modules both writing `transform` here would fight every frame; `filter`/
// `box-shadow` are separate properties, so this composes safely.

const NORMAL_ABERRATION_PX = 1.6;
const BIG_HIT_ABERRATION_PX = 12;
const BIG_HIT_BLUR_PX = 6;
const SHADOW_BASE_BLUR = 60;
const SHADOW_BIG_HIT_BLUR = 80;
const DECAY = 0.85;
const CHANGE_EPSILON = 0.05; // skip a DOM/SVG write if the value moved less than this since last frame

export function initAlbumImpact(getBands, getBigHit) {
  const art = document.getElementById("art-sharp");
  if (!art) return;

  const svgNs = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNs, "svg");
  svg.setAttribute("width", "0");
  svg.setAttribute("height", "0");
  svg.style.position = "absolute";
  svg.innerHTML =
    '<filter id="chromatic-aberration" x="-50%" y="-50%" width="200%" height="200%">' +
    '<feColorMatrix in="SourceGraphic" type="matrix" values="1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0" result="r"/>' +
    '<feOffset in="r" dx="0" dy="0" result="rOff"/>' +
    '<feColorMatrix in="SourceGraphic" type="matrix" values="0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0" result="g"/>' +
    '<feColorMatrix in="SourceGraphic" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0" result="b"/>' +
    '<feOffset in="b" dx="0" dy="0" result="bOff"/>' +
    '<feBlend in="rOff" in2="g" mode="screen" result="rg"/>' +
    '<feBlend in="rg" in2="bOff" mode="screen"/>' +
    "</filter>";
  document.body.appendChild(svg);

  const rOffset = svg.querySelector('feOffset[in="r"]');
  const bOffset = svg.querySelector('feOffset[in="b"]');

  let punch = 0; // decaying "how big was the last hit" driving the full-punch extras
  let lastAberration = -1;
  let lastBlur = -1;
  let lastShadowBlur = -1;
  let lastShadowAlpha = -1;

  function frame() {
    const { treble } = getBands();
    const bigHit = getBigHit ? getBigHit() : 0;

    if (bigHit > punch) punch = bigHit;
    punch *= DECAY;

    // Ordinary flicker scales with treble (small/fast/sharp — its role per
    // §27), full-punch amount added only on real peaks.
    const aberration = NORMAL_ABERRATION_PX * (0.3 + treble * 0.7) + BIG_HIT_ABERRATION_PX * punch;
    // Writing to the SVG filter's dx attributes and #art-sharp's filter/
    // box-shadow every single frame forces WebKitGTK to re-run the whole
    // filter graph and re-blur the shadow 60x/sec, even during the long
    // stretches where punch/treble barely move — real, avoidable cost.
    // Skipping the write when a value hasn't moved meaningfully since last
    // frame keeps the visual identical (still recomputed the moment it
    // actually changes) while cutting most of that idle-frame cost.
    if (Math.abs(aberration - lastAberration) > CHANGE_EPSILON) {
      rOffset.setAttribute("dx", (-aberration).toFixed(2));
      bOffset.setAttribute("dx", aberration.toFixed(2));
      lastAberration = aberration;
    }

    const blur = BIG_HIT_BLUR_PX * punch;
    if (Math.abs(blur - lastBlur) > CHANGE_EPSILON) {
      art.style.filter = `url(#chromatic-aberration) blur(${blur.toFixed(2)}px)`;
      lastBlur = blur;
    }

    const shadowBlur = SHADOW_BASE_BLUR + SHADOW_BIG_HIT_BLUR * punch;
    const shadowAlpha = 0.6 + 0.25 * punch;
    if (
      Math.abs(shadowBlur - lastShadowBlur) > CHANGE_EPSILON ||
      Math.abs(shadowAlpha - lastShadowAlpha) > 0.01
    ) {
      art.style.boxShadow = `0 20px ${shadowBlur.toFixed(0)}px rgba(0, 0, 0, ${shadowAlpha.toFixed(2)})`;
      lastShadowBlur = shadowBlur;
      lastShadowAlpha = shadowAlpha;
    }

    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}
