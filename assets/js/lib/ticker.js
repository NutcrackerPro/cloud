// One requestAnimationFrame loop for everything that moves (cursor, smooth scroll, scenes, effects).
// rAF fires at the display's native refresh rate — 120 Hz on ProMotion and other high-refresh
// screens — and every subscriber gets the real frame time, so motion is identical at 60/120/144 Hz.

const subs = new Set();
let running = false;
let last = 0;

function frame(now) {
  const dt = last ? Math.min(64, now - last) : 1000 / 60;
  last = now;
  for (const fn of subs) {
    try { fn(dt, now); } catch (e) { console.error(e); }
  }
  if (subs.size) requestAnimationFrame(frame);
  else { running = false; last = 0; }
}

export function tick(fn) {
  subs.add(fn);
  if (!running) { running = true; last = 0; requestAnimationFrame(frame); }
  return () => subs.delete(fn);
}

// Frame-rate-independent easing toward a target: the fraction to move this frame.
// `rate` is "per second" — higher is snappier.
export const damp = (rate, dt) => 1 - Math.exp((-rate * dt) / 1000);

export const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
export const lerp = (a, b, t) => a + (b - a) * t;
// Map p from [a, b] to [0, 1], clamped.
export const span = (p, a, b) => clamp01((p - a) / (b - a));
export const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
export const easeOut = (t) => 1 - (1 - t) ** 3;
