// The two looks: "Original" (the engraved vault door, the default) and "Blue Archive" (the artwork
// listed in config.js). Chosen per device; boot-theme.js applies it before the first paint.
import { h, store } from '../lib/util.js';

const LOOKS = [['original', 'Original'], ['archive', 'Blue Archive']];
const KEY = 'nk.look';
const ORIGINAL_ART = 'assets/img/vault-card.svg';
let archiveArt = 'assets/img/landing.webp';

export const getLook = () => (store.get(KEY) === 'archive' ? 'archive' : 'original');
export const artSrc = () => (getLook() === 'archive' ? archiveArt : ORIGINAL_ART);

export function setArchiveArt(src) {
  archiveArt = src || archiveArt;
  applyLook();
}

export function applyLook() {
  const look = getLook();
  const root = document.documentElement;
  root.dataset.look = look;
  // The encryption tiles and device screens are cut from the artwork; the original look paints them in CSS.
  if (look === 'archive') root.style.setProperty('--art', `url("${new URL(archiveArt, location.href).href}")`);
  else root.style.removeProperty('--art');
  const src = artSrc();
  for (const img of document.querySelectorAll('img[data-art]')) if (img.getAttribute('src') !== src) img.src = src;
  for (const b of document.querySelectorAll('[data-look-set]')) b.setAttribute('aria-pressed', String(b.dataset.lookSet === look));
}

export function setLook(look) {
  store.set(KEY, look);
  applyLook();
  window.dispatchEvent(new CustomEvent('nk:look'));
}

// The two small buttons.
export function lookSwitch(extra = '') {
  return h('div', { class: `look-switch ${extra}`, role: 'group', 'aria-label': 'Look' },
    ...LOOKS.map(([id, name]) => h('button', { type: 'button', 'data-look-set': id, 'aria-pressed': String(getLook() === id), onclick: () => setLook(id) }, name)));
}
