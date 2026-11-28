// A fluid custom cursor: a dot that tracks exactly, and a hairline ring that follows with a soft lag,
// stretches with your speed like liquid, wraps buttons (with a little magnetic pull), turns into a
// caret over text fields and into a label bubble where a [data-cursor-label] asks for one.
// Desktop / fine pointers only; respects "reduce motion".
import { tick, damp } from '../lib/ticker.js';
import { h, store } from '../lib/util.js';

const INTERACTIVE = 'a[href], button:not(:disabled), [role="button"], summary, label.check, label.lock-remember, select, .tile, .frow, .fcard, .choice, .theme-card, .swatch';
const TEXT = 'input[type="text"], input[type="password"], input[type="search"], input[type="email"], input[type="number"], input:not([type]), textarea, [contenteditable="true"]';

let instance = null;

export function initCursor() {
  if (instance) return instance;
  if (!matchMedia('(pointer: fine)').matches || matchMedia('(prefers-reduced-motion: reduce)').matches) return null;
  if (store.get('nk.cursor', true) === false) return null;

  const label = h('span', { class: 'cur-label' });
  const ring = h('div', { class: 'cur-ring' }, label);
  const dot = h('div', { class: 'cur-dot' });
  const root = h('div', { class: 'cur', 'aria-hidden': 'true' }, ring, dot);
  document.body.append(root);
  document.documentElement.classList.add('has-cursor');

  const mouse = { x: innerWidth / 2, y: innerHeight / 2 };
  const prev = { x: mouse.x, y: mouse.y };
  const d = { x: mouse.x, y: mouse.y };
  const r = { x: mouse.x, y: mouse.y, w: 34, h: 34, rad: 17, s: 1, rot: 0, str: 0 };
  let visible = false;
  let pressed = false;
  let mode = 'default';
  let el = null;
  let magnet = null;
  let labelText = '';
  let opacity = 0;

  const setMode = (m, target) => {
    if (magnet && magnet !== target) { magnet.style.translate = ''; magnet = null; }
    mode = m;
    el = target;
    ring.className = `cur-ring ${m}`;
  };

  addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse') return;
    mouse.x = e.clientX;
    mouse.y = e.clientY;
    if (!visible) { visible = true; d.x = r.x = mouse.x; d.y = r.y = mouse.y; }
    const t = e.target instanceof Element ? e.target : null;
    const txt = t?.closest(TEXT);
    const hit = t?.closest(INTERACTIVE);
    // Just the ring and dot: the ring wraps controls, becomes a caret in text fields, otherwise stays round.
    if (txt) setMode('text', txt);
    else if (hit) setMode('hover', hit);
    else setMode('default', null);
  }, { passive: true });
  addEventListener('pointerdown', () => { pressed = true; }, { passive: true });
  addEventListener('pointerup', () => { pressed = false; }, { passive: true });
  document.addEventListener('pointerleave', () => { visible = false; }, { passive: true });
  addEventListener('blur', () => { visible = false; });
  addEventListener('scroll', () => { if (mode === 'hover' && el && !el.isConnected) setMode('default', null); }, { passive: true });

  tick((dt) => {
    // Dot: nearly instant. Ring: soft lag.
    const kd = damp(45, dt);
    d.x += (mouse.x - d.x) * kd;
    d.y += (mouse.y - d.y) * kd;

    let tx = mouse.x, ty = mouse.y, tw = 34, th = 34, trad = 17;
    if (mode === 'hover' && el?.isConnected) {
      const b = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      const br = parseFloat(cs.borderTopLeftRadius) || 0;
      const pad = b.width > 280 || b.height > 120 ? 4 : 7;
      tw = b.width + pad * 2;
      th = b.height + pad * 2;
      trad = Math.min(th / 2, br + pad);
      // Magnetic pull: small controls lean toward the pointer.
      const small = b.width < 220 && b.height < 80;
      const cx = b.left + b.width / 2, cy = b.top + b.height / 2;
      const mx = small ? (mouse.x - cx) * 0.16 : 0;
      const my = small ? (mouse.y - cy) * 0.22 : 0;
      if (small) { magnet = el; el.style.translate = `${mx.toFixed(2)}px ${my.toFixed(2)}px`; }
      tx = cx + mx;
      ty = cy + my;
    } else if (mode === 'text' && el?.isConnected) {
      const fs = parseFloat(getComputedStyle(el).fontSize) || 15;
      tw = 2.5; th = Math.round(fs * 1.45); trad = 2;
    } else if (mode === 'hover') {
      setMode('default', null);
    }

    const kp = damp(mode === 'hover' ? 22 : 16, dt);
    const ks = damp(14, dt);
    r.x += (tx - r.x) * kp;
    r.y += (ty - r.y) * kp;
    r.w += (tw - r.w) * ks;
    r.h += (th - r.h) * ks;
    r.rad += (trad - r.rad) * ks;

    // Liquid stretch from velocity (default mode only).
    const vx = (mouse.x - prev.x) / Math.max(dt, 1);
    const vy = (mouse.y - prev.y) / Math.max(dt, 1);
    prev.x = mouse.x;
    prev.y = mouse.y;
    const speed = Math.hypot(vx, vy);
    const want = mode === 'default' ? Math.min(0.5, speed * 0.09) : 0;
    r.str += (want - r.str) * damp(10, dt);
    if (speed > 0.05 && mode === 'default') r.rot = Math.atan2(vy, vx);
    r.s += ((pressed ? 0.86 : 1) - r.s) * damp(20, dt);

    opacity += ((visible ? 1 : 0) - opacity) * damp(12, dt);
    root.style.opacity = opacity.toFixed(3);

    ring.style.width = `${r.w.toFixed(2)}px`;
    ring.style.height = `${r.h.toFixed(2)}px`;
    ring.style.borderRadius = `${r.rad.toFixed(2)}px`;
    const sx = r.s * (1 + r.str), sy = r.s * (1 - r.str * 0.55);
    ring.style.transform = `translate3d(${(r.x - r.w / 2).toFixed(2)}px, ${(r.y - r.h / 2).toFixed(2)}px, 0) rotate(${r.rot}rad) scale(${sx.toFixed(4)}, ${sy.toFixed(4)}) rotate(${-r.rot}rad)`;
    const dotScale = mode === 'hover' || mode === 'text' ? 0 : pressed ? 0.6 : 1;
    dot.style.transform = `translate3d(${(d.x - 3.5).toFixed(2)}px, ${(d.y - 3.5).toFixed(2)}px, 0) scale(${dotScale})`;
  });

  instance = {
    destroy() { root.remove(); document.documentElement.classList.remove('has-cursor'); instance = null; },
  };
  return instance;
}

export function setCursorEnabled(on) {
  store.set('nk.cursor', Boolean(on));
  if (on) initCursor(); else instance?.destroy();
}
