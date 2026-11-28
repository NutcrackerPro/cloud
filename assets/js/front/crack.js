// The unlock moment: the lock screen cracks down a jagged line and the two halves fall away,
// revealing the vault underneath.
import { h } from '../lib/util.js';
import { playCrack } from '../ui/sfx.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const POINTS = '52,0 49,11 54,22 47.5,35 53,49 46.5,62 52.5,75 48,88 51,100';

export async function crackOpen(swap) {
  const gate = document.querySelector('.door');
  const canAnimate = gate && scrollY < 40 && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!canAnimate) {
    playCrack();
    await swap();
    return;
  }
  const half = (cls) => {
    const el = h('div', { class: `crack-half ${cls}` });
    const clone = gate.cloneNode(true);
    clone.removeAttribute('id');
    clone.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
    clone.querySelectorAll('.masthead *, .login > *, .gate-word .ch').forEach((n) => { n.style.animation = 'none'; n.style.opacity = '1'; });
    el.append(clone);
    return el;
  };
  const line = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  line.setAttribute('class', 'crack-line');
  line.setAttribute('viewBox', '0 0 100 100');
  line.setAttribute('preserveAspectRatio', 'none');
  line.innerHTML = `<polyline pathLength="1" points="${POINTS}"/>`;
  const overlay = h('div', { class: 'crack', 'aria-hidden': 'true' }, half('crack-l'), half('crack-r'), line);
  document.body.append(overlay);
  await swap();
  overlay.getBoundingClientRect();
  overlay.classList.add('go');
  playCrack();
  await wait(330);
  overlay.classList.add('split');
  await wait(1000);
  overlay.remove();
}
