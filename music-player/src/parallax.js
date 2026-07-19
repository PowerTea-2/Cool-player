// Pointer-driven parallax on the album art layers.
// Blur layer moves less (background), sharp layer moves more (foreground) -> depth illusion.
export function initParallax() {
  const blur = document.getElementById("art-blur");
  const sharp = document.getElementById("art-sharp");

  let targetX = 0, targetY = 0;
  let curX = 0, curY = 0;

  window.addEventListener("pointermove", (e) => {
    const nx = (e.clientX / window.innerWidth) - 0.5;
    const ny = (e.clientY / window.innerHeight) - 0.5;
    targetX = nx;
    targetY = ny;
  });

  const EASE = 0.06;
  const BLUR_STRENGTH = 20;   // px of travel
  const SHARP_STRENGTH = 45;

  function tick() {
    curX += (targetX - curX) * EASE;
    curY += (targetY - curY) * EASE;

    blur.style.transform =
      `translate3d(-50%, -50%, 0) translate3d(${curX * -BLUR_STRENGTH}px, ${curY * -BLUR_STRENGTH}px, 0)`;
    sharp.style.transform =
      `translate3d(-50%, -50%, 0) translate3d(${curX * SHARP_STRENGTH}px, ${curY * SHARP_STRENGTH}px, 0) rotateY(${curX * 6}deg) rotateX(${curY * -6}deg)`;

    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
}
