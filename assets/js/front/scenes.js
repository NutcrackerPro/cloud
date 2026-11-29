// Scroll-driven scenes on the front door. Each [data-scene] is a tall section with a sticky stage;
// its scroll progress (0 → 1) is written to --p every frame and drives the motion:
//   door     — the artwork recedes into a framed print, the masthead lifts away
//   seal     — the artwork splits into 24 pieces, each flips to ciphertext, then flies into storage
//   ceiling  — storage counts up 15 → 25 → 35 GB… then rolls over to ∞
//   screens  — a strip of devices slides past sideways
import { tick, span, easeInOut, easeOut, clamp01 } from '../lib/ticker.js';
import { $, $$, h } from '../lib/util.js';

const hex = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, '0')).join('');

export function initScenes() {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const scenes = $$('[data-scene]').map((el) => ({ el, kind: el.dataset.scene, top: 0, h: 0, p: -1 }));
  const makers = { door: doorScene, seal: sealScene, ceiling: ceilingScene, screens: screensScene };
  for (const s of scenes) s.run = makers[s.kind]?.(s.el, reduced) || null;

  const measure = () => {
    for (const s of scenes) { s.top = s.el.getBoundingClientRect().top + scrollY; s.h = s.el.offsetHeight; s.p = -1; }
  };
  measure();
  addEventListener('resize', measure);
  addEventListener('load', measure);

  // Keep the lock card above the on-screen keyboard (iPhone/Android): --kb is how much of the
  // screen the keyboard covers.
  const vv = window.visualViewport;
  if (vv) {
    const root = document.documentElement;
    const onViewport = () => {
      const kb = Math.max(0, Math.round(innerHeight - vv.height - vv.offsetTop));
      root.style.setProperty('--kb', `${kb > 80 ? kb : 0}px`);
    };
    vv.addEventListener('resize', onViewport);
    vv.addEventListener('scroll', onViewport);
    onViewport();
  }
  document.fonts?.ready.then(measure);

  if (reduced) {
    for (const s of scenes) s.run?.(s.kind === 'seal' ? 0.45 : s.kind === 'door' ? 0 : 1);
    return;
  }

  const front = document.getElementById('front');
  const nav = $('.topnav');
  // While you're typing in the lock card, hold the door still: on phones the keyboard scrolls the
  // page, which would otherwise fade the card away mid-password.
  const typing = () => {
    const a = document.activeElement;
    return Boolean(a && a.closest?.('.login') && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName));
  };
  tick(() => {
    if (front.hidden) return;
    const y = scrollY;
    const vh = innerHeight;
    const hold = typing();
    for (const s of scenes) {
      if (hold && s.kind === 'door') continue;
      if (y + vh < s.top - vh || y > s.top + s.h + vh) continue;
      const p = clamp01((y - s.top) / Math.max(1, s.h - vh));
      if (Math.abs(p - s.p) < 0.0002) continue;
      s.p = p;
      s.el.style.setProperty('--p', p.toFixed(4));
      s.run?.(p);
    }
    nav?.classList.toggle('solid', y > vh * 0.75);
  });
}

function doorScene(el) {
  const login = $('.login', el);
  return (p) => { login?.classList.toggle('away', p > 0.35); };
}

function sealScene(el, reduced) {
  const grid = $('.seal-grid', el);
  const COLS = 6, ROWS = 4;
  const tiles = [];
  for (let i = 0; i < COLS * ROWS; i++) {
    const r = Math.floor(i / COLS), c = i % COLS;
    const front = h('div', { class: 'face front', style: `background-position:${((c / (COLS - 1)) * 100).toFixed(3)}% ${((r / (ROWS - 1)) * 100).toFixed(3)}%` });
    const back = h('div', { class: 'face back' }, h('span', null, hex(3)), h('span', null, hex(3)), h('span', null, hex(3)));
    const el2 = h('div', { class: 'seal-tile' }, front, back);
    grid.append(el2);
    tiles.push({ el: el2, r, c, jx: Math.random() - 0.5, jy: Math.random() - 0.5, jr: Math.random() - 0.5, order: (c + r * 0.55) / (COLS - 1 + (ROWS - 1) * 0.55) });
  }
  const lines = $$('.seal-line', el);
  const pieceEl = $('[data-seal-piece]', el);
  const nonceEl = $('[data-seal-nonce]', el);
  const binEl = $('.seal-bin', el);
  let lastPiece = -1;

  return (p) => {
    const split = easeOut(span(p, 0.03, 0.3));
    const flipAll = span(p, 0.24, 0.62);
    const flyAll = span(p, 0.6, 0.97);
    for (const t of tiles) {
      const flip = easeInOut(clamp01((flipAll - t.order * 0.55) / 0.45));
      const fly = easeInOut(clamp01((flyAll - (1 - t.order) * 0.45) / 0.55));
      const x = t.jx * 18 * split + (t.c - (COLS - 1) / 2) * 10 * split + fly * (innerWidth * 0.42 + t.r * 12);
      const y = t.jy * 18 * split + (t.r - (ROWS - 1) / 2) * 10 * split - Math.sin(fly * Math.PI) * (60 + t.c * 8);
      const rot = t.jr * 8 * split * (1 - fly);
      const sc = 1 - fly * 0.72;
      // Swap faces at the half-way point of the flip (more reliable than 3D back-faces everywhere).
      const back = flip > 0.5;
      if (back !== t.back) { t.back = back; t.el.classList.toggle('b', back); }
      t.el.style.transform = `perspective(900px) translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) rotate(${rot.toFixed(2)}deg) rotateY(${(flip * 180).toFixed(1)}deg) scale(${sc.toFixed(3)})`;
      t.el.style.setProperty('--o', (1 - Math.max(0, fly - 0.7) / 0.3).toFixed(3));
    }
    const step = p < 0.3 ? 0 : p < 0.62 ? 1 : 2;
    lines.forEach((l, i) => l.classList.toggle('on', i === step));
    const piece = Math.min(24, Math.max(1, Math.round(flipAll * 24)));
    if (piece !== lastPiece && pieceEl) {
      lastPiece = piece;
      pieceEl.textContent = `Piece ${String(piece).padStart(2, '0')} / 24`;
      if (nonceEl) nonceEl.textContent = `nonce ${hex(6)}`;
    }
    binEl?.classList.toggle('filling', flyAll > 0.05);
    if (!reduced) binEl?.style.setProperty('--fill', flyAll.toFixed(3));
  };
}

function ceilingScene(el) {
  const num = $('[data-ceil-num]', el);
  const unit = $('[data-ceil-unit]', el);
  const items = $$('.providers-list li', el);
  let shown = '';
  return (p) => {
    let val, stage;
    if (p < 0.2) { val = Math.round(easeInOut(span(p, 0.02, 0.2)) * 15); stage = 0; }
    else if (p < 0.4) { val = 15 + Math.round(easeInOut(span(p, 0.2, 0.4)) * 10); stage = 1; }
    else if (p < 0.6) { val = 25 + Math.round(easeInOut(span(p, 0.4, 0.6)) * 10); stage = 2; }
    else { val = Infinity; stage = 3; }
    const text = val === Infinity ? '∞' : String(val);
    if (text !== shown) {
      shown = text;
      num.textContent = text;
      num.classList.toggle('inf', val === Infinity);
      unit.textContent = val === Infinity ? 'no limit' : 'GB';
    }
    items.forEach((li, i) => { li.classList.toggle('on', i <= stage); li.classList.toggle('now', i === stage); });
    el.style.setProperty('--rise', span(p, 0.55, 0.8).toFixed(3));
  };
}

function screensScene(el) {
  const track = $('.screens-track', el);
  let shift = 0;
  const measure = () => { shift = Math.max(0, track.scrollWidth - track.parentElement.clientWidth); };
  measure();
  addEventListener('resize', measure);
  document.fonts?.ready.then(measure);
  return (p) => { track.style.transform = `translate3d(${(-easeInOut(p) * shift).toFixed(1)}px, 0, 0)`; };
}
