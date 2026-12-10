// Damped spring: overshoot-and-settle instead of a mechanical lerp.
// Semi-implicit Euler in <=4 ms substeps so stiff springs stay stable when
// frames are slow (hidden window, heavy GPU load).
export function spring(s, target, k, c, dt) {
  const steps = Math.ceil(dt / 0.004);
  const h = dt / steps;
  for (let i = 0; i < steps; i++) {
    s.v += ((target - s.x) * k - s.v * c) * h;
    s.x += s.v * h;
  }
  if (!Number.isFinite(s.x) || !Number.isFinite(s.v)) {
    s.x = target;
    s.v = 0;
  }
}
