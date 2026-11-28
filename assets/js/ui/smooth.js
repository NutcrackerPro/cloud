// Smooth, inertial wheel scrolling (the "Lenis" feel) — desktop only. Touch keeps native momentum,
// and nested scroll areas (dialogs, panels, lists) still scroll on their own.
import { tick, damp } from '../lib/ticker.js';

function scrollableInside(el, dy) {
  for (let n = el instanceof Element ? el : null; n && n !== document.body && n !== document.documentElement; n = n.parentElement) {
    if (n.matches?.('.setup-main, .tray-body, .menu, dialog, .viewer, [data-scroll-own]')) {
      if (n.scrollHeight > n.clientHeight + 1) {
        if (dy > 0 && n.scrollTop + n.clientHeight < n.scrollHeight - 1) return true;
        if (dy < 0 && n.scrollTop > 0) return true;
      }
      if (n.matches('dialog, .viewer, .setup-main, .menu')) return true;
    }
    const oy = getComputedStyle(n).overflowY;
    if ((oy === 'auto' || oy === 'scroll') && n.scrollHeight > n.clientHeight + 1) {
      if (dy > 0 && n.scrollTop + n.clientHeight < n.scrollHeight - 1) return true;
      if (dy < 0 && n.scrollTop > 0) return true;
    }
  }
  return false;
}

export const scroller = {
  enabled: false,
  target: 0,
  current: 0,
  moving: false,
  rate: 9,

  init() {
    if (this.enabled) return;
    if (!matchMedia('(pointer: fine)').matches || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    this.enabled = true;
    document.documentElement.classList.add('smooth-scroll');
    this.target = this.current = scrollY;
    addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    addEventListener('scroll', () => { if (!this.moving) this.target = this.current = scrollY; }, { passive: true });
    addEventListener('resize', () => this.clamp());
    tick((dt) => this.step(dt));
  },

  max() { return Math.max(0, document.documentElement.scrollHeight - innerHeight); },
  clamp() { this.target = Math.min(this.max(), Math.max(0, this.target)); },

  onWheel(e) {
    if (e.ctrlKey || e.metaKey || e.defaultPrevented) return;
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    if (document.documentElement.style.overflow === 'hidden') return;
    if (scrollableInside(e.target, e.deltaY)) return;
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 36 : e.deltaMode === 2 ? innerHeight * 0.9 : 1;
    if (!this.moving) this.target = this.current = scrollY;
    this.rate = 9;
    this.target += e.deltaY * unit;
    this.clamp();
    this.moving = true;
  },

  step(dt) {
    if (!this.moving) return;
    this.current += (this.target - this.current) * damp(this.rate, dt);
    if (Math.abs(this.target - this.current) < 0.35) { this.current = this.target; this.moving = false; }
    window.scrollTo(0, this.current);
  },

  to(y, { rate = 5 } = {}) {
    const top = Math.min(this.max(), Math.max(0, y));
    if (!this.enabled) { window.scrollTo({ top, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); return; }
    if (!this.moving) this.current = scrollY;
    this.target = top;
    this.rate = rate;
    this.moving = true;
  },

  toElement(el, offset = 0) {
    if (!el) return;
    this.to(el.getBoundingClientRect().top + scrollY + offset);
  },
};
