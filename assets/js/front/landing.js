// Front door: the artwork (crossfading if you add more), parallax, bubbles and ripples over the water,
// reveals, the clock, the music toggle and smooth in-page navigation.
import { $, $$, h, LOCALE } from '../lib/util.js';
import { tick, damp } from '../lib/ticker.js';
import { music } from '../ui/music.js';
import { scroller } from '../ui/smooth.js';
import { getLook, setArchiveArt } from '../ui/look.js';

const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export function initLanding(ctx) {
  const cfg = ctx.config || {};
  setupArt(cfg.landing || {});
  setupVault();
  for (const img of $$('img[data-avatar]')) setAvatar(img, cfg.avatar);
  setupClock();
  splitWordmark();
  setupWordmarkWave();
  setupReveal();
  setupParallax();
  setupFx();
  setupMusic();
  setupLinks(ctx);
}

function setupArt(cfg) {
  const host = $('.gate-art');
  if (!host) return;
  const sky = host.querySelector('.sky');
  const images = Array.isArray(cfg.images) && cfg.images.length ? cfg.images : ['assets/img/landing.webp'];
  const loaded = [];
  setArchiveArt(images[0]);
  // The Blue Archive pictures are only fetched once that look is chosen.
  let started = false;
  const load = () => {
    if (started || getLook() !== 'archive') return;
    started = true;
    images.forEach((src, i) => {
      const img = new Image();
      img.alt = '';
      img.decoding = 'async';
      if (i === 0) img.fetchPriority = 'high';
      img.onload = () => {
        loaded.push(img);
        if (loaded.length === 1) { img.classList.add('on'); sky?.classList.remove('on'); }
      };
      img.onerror = () => img.remove();
      img.src = src;
      host.append(img);
    });
  };
  load();
  addEventListener('nk:look', load);
  let idx = 0;
  setInterval(() => {
    if (loaded.length < 2 || document.hidden) return;
    loaded[idx].classList.remove('on');
    idx = (idx + 1) % loaded.length;
    loaded[idx].classList.add('on');
  }, Math.max(4000, cfg.interval || 9000));
  const credit = $('.door-foot .credit');
  if (credit && cfg.credit) credit.textContent = cfg.credit;
}

// Original look: the engraved door is centred on the dial around your picture, so its rings grow out
// of it, and a light catches the engraving under the mouse.
function setupVault() {
  const layer = $('.art-layer');
  const door = $('.door');
  const login = $('.login');
  if (!layer || !door || !login) return;
  const place = () => {
    if (scrollY > 4) return; // measure only at rest; the layers move while you scroll
    const dial = login.querySelector('.dial');
    const a = layer.getBoundingClientRect();
    if (!a.width) return;
    const d = dial?.getBoundingClientRect();
    if (d?.width) {
      layer.style.setProperty('--vx', `${Math.round(d.left + d.width / 2 - a.left)}px`);
      layer.style.setProperty('--vy', `${Math.round(d.top + d.height / 2 - a.top)}px`);
    }
    const size = a.width < 700 ? a.width * 2.1 : Math.min(1500, Math.max(a.height * 1.45, 1000));
    layer.style.setProperty('--vs', `${Math.round(size)}px`);
  };
  const soon = () => requestAnimationFrame(place);
  new ResizeObserver(soon).observe(login);
  new MutationObserver(soon).observe(login, { childList: true, subtree: true });
  addEventListener('resize', soon);
  addEventListener('nk:look', soon);
  setTimeout(place, 1800); // after the card has finished rising into place
  soon();

  const glint = layer.querySelector('.vault-glint');
  if (!glint || reduced() || !window.matchMedia('(pointer: fine)').matches) return;
  door.addEventListener('pointermove', (e) => {
    const r = layer.getBoundingClientRect();
    glint.style.setProperty('--mx', `${Math.round(e.clientX - r.left)}px`);
    glint.style.setProperty('--my', `${Math.round(e.clientY - r.top)}px`);
    glint.classList.add('on');
  }, { passive: true });
  door.addEventListener('pointerleave', () => glint.classList.remove('on'), { passive: true });
}

export function setAvatar(img, src = 'assets/img/avatar.webp') {
  img.addEventListener('error', () => {
    img.replaceWith(h('span', { class: `${img.className} fallback`, 'aria-hidden': 'true' }, 'N'));
  }, { once: true });
  img.src = src || 'assets/img/avatar.webp';
}

function setupClock() {
  const el = $('#clock');
  if (!el) return;
  const run = () => {
    const d = new Date();
    el.textContent = `${d.toLocaleDateString(LOCALE, { weekday: 'short' })} ${d.getDate()} ${d.toLocaleDateString(LOCALE, { month: 'short' })} · ${d.toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' })}`;
  };
  run();
  setInterval(run, 10000);
}

function splitWordmark() {
  const el = $('.gate-word');
  if (!el) return;
  const text = el.textContent.trim();
  el.setAttribute('aria-label', text);
  el.textContent = '';
  [...text].forEach((c, i) => el.append(h('span', { class: 'ch', 'aria-hidden': 'true', style: `--i:${i}` }, c)));
}

// Letters near the cursor swell from hairline to bold (Bodoni's weight axis) and lift a touch,
// then ease back when it moves away — a weight wave that follows the mouse, eased every frame.
function setupWordmarkWave() {
  const word = $('.gate-word');
  const door = $('.door');
  if (!word || !door || reduced() || !window.matchMedia('(pointer: fine)').matches) return;
  const chars = [...word.querySelectorAll('.ch')];
  const st = chars.map(() => ({ w: 400, y: 0, rect: null }));
  let mx = -1e5, my = -1e5, inside = false;
  door.addEventListener('pointermove', (e) => { mx = e.clientX; my = e.clientY; inside = true; }, { passive: true });
  door.addEventListener('pointerleave', () => { inside = false; }, { passive: true });
  const front = $('#front');
  tick((dt) => {
    if (front.hidden) return;
    const fs = parseFloat(getComputedStyle(word).fontSize) || 120;
    const sigma = fs * 0.62;
    // Read every position first, then write — one layout per frame, no thrashing.
    for (let i = 0; i < chars.length; i++) st[i].rect = chars[i].getBoundingClientRect();
    const k = damp(9, dt);
    for (let i = 0; i < chars.length; i++) {
      const s = st[i];
      const cx = s.rect.left + s.rect.width / 2, cy = s.rect.top + s.rect.height * 0.55;
      const d2 = (mx - cx) ** 2 + ((my - cy) * 1.25) ** 2;
      const inf = inside ? Math.exp(-d2 / (2 * sigma * sigma)) : 0;
      const tw = 400 + 500 * inf, ty = -0.07 * inf;
      const nw = s.w + (tw - s.w) * k, ny = s.y + (ty - s.y) * k;
      if (Math.abs(nw - s.w) < 0.05 && Math.abs(ny - s.y) < 0.0001) continue;
      s.w = nw; s.y = ny;
      chars[i].style.fontVariationSettings = `"wght" ${nw.toFixed(1)}`;
      chars[i].style.translate = `0 ${ny.toFixed(4)}em`;
    }
  });
}

function setupReveal() {
  const items = $$('.reveal');
  items.forEach((el, i) => { if (el.classList.contains('spec-row')) el.style.setProperty('--d', `${(i % 9) * 60}ms`); });
  if (!('IntersectionObserver' in window)) { items.forEach((e) => e.classList.add('in')); return; }
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
  }, { rootMargin: '0px 0px -8% 0px', threshold: 0.1 });
  items.forEach((el) => io.observe(el));
}

function setupParallax() {
  const door = $('.door');
  const art = $('.art-layer'); // both looks read --px/--py from here
  if (!door || !art || reduced() || window.matchMedia('(pointer: coarse)').matches) return;
  door.addEventListener('pointermove', (e) => {
    const x = e.clientX / innerWidth - 0.5;
    const y = e.clientY / innerHeight - 0.5;
    art.style.setProperty('--px', `${(-x * 22).toFixed(1)}px`);
    art.style.setProperty('--py', `${(-y * 16).toFixed(1)}px`);
  }, { passive: true });
}

// Bubbles rising and rings spreading across the water, drawn over the artwork. Tap to make ripples.
function setupFx() {
  const canvas = $('.gate-fx');
  const layer = $('.art-layer');
  if (!canvas || !layer || reduced()) return;
  const ctx = canvas.getContext('2d');
  let w = 0, ht = 0;
  let bubbles = [];
  const resize = () => {
    const dpr = Math.min(1.25, window.devicePixelRatio || 1); // soft bubbles don't need retina pixels; saves GPU memory
    const oldW = w, oldH = ht;
    w = canvas.clientWidth;
    ht = canvas.clientHeight;
    for (const b of bubbles) {
      b.x = oldW > 0 ? (b.x / oldW) * w : Math.random() * w;
      b.y = oldH > 0 ? (b.y / oldH) * ht : Math.random() * ht;
    }
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(ht * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  resize();
  addEventListener('resize', resize);
  const bubble = (initial) => {
    const z = Math.random();
    return { x: Math.random() * w, y: initial ? Math.random() * ht : ht + 24, r: 1.6 + z * 7, z, vy: 0.012 + z * 0.032, ph: Math.random() * 6.3, amp: 3 + z * 10 };
  };
  bubbles = Array.from({ length: innerWidth < 640 ? 10 : 18 }, () => bubble(true));
  const ripples = [];
  let nextAmbient = performance.now() + 1500;
  layer.addEventListener('pointerdown', (e) => {
    const r = canvas.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    const flat = getLook() === 'original' ? 1 : 0.34; // round on the vault door, flat on the water
    ripples.push({ x, y, t: 0, max: 130 + Math.random() * 70, flat, strong: true });
    ripples.push({ x, y, t: -0.18, max: 74, flat, strong: true });
  });
  let visible = true;
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; }).observe(layer);
  const ease = (k) => 1 - (1 - k) ** 3;

  tick((dt, now) => {
    if (!visible || document.hidden || !w) return;
    ctx.clearRect(0, 0, w, ht);
    const vault = getLook() === 'original';
    const ink = vault ? '224,194,136' : '255,255,255';
    if (now > nextAmbient) {
      if (vault) {
        const vx = parseFloat(layer.style.getPropertyValue('--vx')) || w * 0.72;
        const vy = parseFloat(layer.style.getPropertyValue('--vy')) || ht * 0.46;
        ripples.push({ x: vx, y: vy, t: 0, max: Math.max(w, ht) * 0.6, flat: 1 });
      } else ripples.push({ x: w * 0.525, y: ht * 0.34, t: 0, max: Math.min(w, 1100) * 0.42, flat: 0.13 });
      nextAmbient = now + (vault ? 4200 : 2400) + Math.random() * 1800;
    }
    for (let i = ripples.length - 1; i >= 0; i--) {
      const rp = ripples[i];
      rp.t += (rp.strong ? 0.00095 : 0.00045) * dt;
      if (rp.t >= 1) { ripples.splice(i, 1); continue; }
      if (rp.t <= 0) continue;
      const rad = rp.max * ease(rp.t);
      ctx.beginPath();
      ctx.ellipse(rp.x, rp.y, rad, rad * rp.flat, 0, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(${ink},${((1 - rp.t) * (rp.strong ? 0.75 : vault ? 0.22 : 0.3)).toFixed(3)})`;
      ctx.lineWidth = rp.strong ? 1.5 : 1;
      ctx.stroke();
    }
    if (vault) return; // bubbles belong to the water
    for (const b of bubbles) {
      b.y -= b.vy * dt;
      b.ph += 0.0011 * dt;
      if (b.y < -24) Object.assign(b, bubble(false));
      const x = b.x + Math.sin(b.ph) * b.amp;
      const a = 0.16 + b.z * 0.34;
      ctx.beginPath();
      ctx.arc(x, b.y, b.r, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(255,255,255,${a.toFixed(3)})`;
      ctx.lineWidth = 1;
      ctx.stroke();
      const g = ctx.createRadialGradient(x - b.r * 0.35, b.y - b.r * 0.35, 0, x, b.y, b.r);
      g.addColorStop(0, `rgba(255,255,255,${(a * 0.9).toFixed(3)})`);
      g.addColorStop(0.45, `rgba(255,255,255,${(a * 0.1).toFixed(3)})`);
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.fill();
    }
  });
}

function setupMusic() {
  const b = $('#music');
  if (!b) return;
  music.subscribe(() => {
    b.setAttribute('aria-pressed', String(music.playing));
    b.title = music.playing ? 'Pause music' : 'Play music';
  });
  b.addEventListener('click', () => music.toggle());
  music.start();
}

function setupLinks(ctx) {
  document.addEventListener('click', (e) => {
    const a = e.target.closest?.('a[href^="#"]');
    if (!a || !$('#front') || $('#front').hidden) return;
    const id = a.getAttribute('href').slice(1);
    const target = id === 'top' ? document.body : document.getElementById(id);
    if (!target) return;
    e.preventDefault();
    if (id === 'top') scroller.to(0); else scroller.toElement(target, 1);
    if (a.hasAttribute('data-focus-login')) {
      setTimeout(() => ctx.unlock?.focus(), 900);
    }
  });
}
