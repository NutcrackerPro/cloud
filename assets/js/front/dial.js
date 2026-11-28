// The combination dial around your profile picture. It drifts slowly, turns as your cursor circles it,
// spins through a "combination" while your key is being derived, and clicks back to zero on unlock.
import { tick, damp } from '../lib/ticker.js';
import { h } from '../lib/util.js';

function dialSvg() {
  const parts = ['<svg viewBox="-100 -100 200 200" aria-hidden="true"><circle r="99" fill="none" stroke="rgba(243,239,231,.12)" stroke-width="1"/>'];
  for (let i = 0; i < 100; i++) {
    const a = (i * 3.6 * Math.PI) / 180;
    const major = i % 10 === 0;
    const mid = i % 5 === 0;
    const r1 = major ? 85 : mid ? 89 : 92;
    const r2 = 96;
    const s = Math.sin(a), c = -Math.cos(a);
    parts.push(`<line class="t${major ? ' g' : mid ? ' m' : ''}" x1="${(s * r1).toFixed(2)}" y1="${(c * r1).toFixed(2)}" x2="${(s * r2).toFixed(2)}" y2="${(c * r2).toFixed(2)}"/>`);
    if (major) parts.push(`<text x="${(s * 76).toFixed(2)}" y="${(c * 76).toFixed(2)}" transform="rotate(${i * 3.6} ${(s * 76).toFixed(2)} ${(c * 76).toFixed(2)})">${i}</text>`);
  }
  parts.push('</svg>');
  return parts.join('');
}

export function makeDial(avatar) {
  const ring = h('div', { class: 'dial-ring', html: dialSvg() });
  const el = h('div', { class: 'dial' }, ring, h('span', { class: 'dial-mark' }), avatar);
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let rot = 0, target = 0, lastAngle = null, mode = 'idle';

  const onMove = (e) => {
    if (mode !== 'idle' || still) return;
    const r = el.getBoundingClientRect();
    if (!r.width) return;
    const a = (Math.atan2(e.clientY - (r.top + r.height / 2), e.clientX - (r.left + r.width / 2)) * 180) / Math.PI;
    if (lastAngle !== null) {
      let d = a - lastAngle;
      if (d > 180) d -= 360;
      if (d < -180) d += 360;
      const dist = Math.hypot(e.clientX - (r.left + r.width / 2), e.clientY - (r.top + r.height / 2));
      target += d * Math.max(0.12, Math.min(0.6, 260 / Math.max(dist, 1)));
    }
    lastAngle = a;
  };
  addEventListener('pointermove', onMove, { passive: true });

  const stop = tick((dt) => {
    if (!el.isConnected) { stop(); removeEventListener('pointermove', onMove); return; }
    if (still) return;
    if (mode === 'idle') target += dt * 0.0045;
    rot += (target - rot) * damp(mode === 'open' ? 10 : 5, dt);
    ring.style.setProperty('--rot', `${rot.toFixed(2)}deg`);
  });

  return {
    el,
    spin() { mode = 'busy'; el.classList.remove('open'); el.classList.add('spinning'); },
    idle() { mode = 'idle'; el.classList.remove('spinning', 'open'); },
    open() { mode = 'open'; el.classList.remove('spinning'); el.classList.add('open'); target = Math.round(rot / 360) * 360; },
    error() { mode = 'idle'; el.classList.remove('spinning'); target -= 46; },
  };
}
