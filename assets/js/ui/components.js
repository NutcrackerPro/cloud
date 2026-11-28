// Dialogs, toasts and menus — small, accessible building blocks (native <dialog> where possible).
import { h } from '../lib/util.js';
import { icon } from './icons.js';

/* ---------- Toasts ---------- */
let toastHost = null;
export function toast(message, { action, onAction, tone, duration = 4200 } = {}) {
  if (!toastHost) { toastHost = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' }); document.body.append(toastHost); }
  const el = h('div', { class: `toast ${tone === 'bad' ? 'bad' : ''}` }, h('span', null, message));
  const close = () => { el.classList.add('out'); setTimeout(() => el.remove(), 260); };
  if (action) el.append(h('button', { class: 'btn', onclick: () => { close(); onAction?.(); } }, action));
  toastHost.append(el);
  if (duration) setTimeout(close, duration);
  return close;
}

/* ---------- Dialogs ---------- */
export function openDialog({ title, body, actions = [], wide = false, dismissable = true, onClose, className = '' }) {
  const dlg = h('dialog', { class: `dlg ${wide ? 'wide' : ''} ${className}` });
  const bodyEl = h('div', { class: 'dlg-body' });
  const foot = h('div', { class: 'dlg-foot' });
  let closed = false;
  const close = (value) => {
    if (closed) return;
    closed = true;
    dlg.close();
    dlg.remove();
    onClose?.(value);
  };
  const head = h('div', { class: 'dlg-head' }, h('h2', null, title));
  if (dismissable) head.append(h('button', { class: 'btn btn-ghost btn-icon btn-sm', 'aria-label': 'Close', html: icon('x'), onclick: () => close(null) }));
  const setBody = (content) => { bodyEl.replaceChildren(...[].concat(content).filter(Boolean)); };
  const setActions = (list) => {
    foot.replaceChildren(...list.map((a) => {
      const b = h('button', { class: `btn ${a.primary ? 'btn-primary' : ''} ${a.danger ? 'btn-solid-danger' : ''} ${a.ghost ? 'btn-ghost' : ''}`, type: 'button' }, a.label);
      b.addEventListener('click', async () => {
        if (!a.onClick) return close(a.value ?? a.label);
        b.disabled = true;
        try { const r = await a.onClick({ close, button: b }); if (r !== false && a.closes !== false) close(a.value ?? a.label); }
        finally { b.disabled = false; }
      });
      return b;
    }));
    foot.hidden = !list.length;
  };
  setBody(body);
  setActions(actions);
  dlg.append(head, bodyEl, foot);
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); if (dismissable) close(null); });
  dlg.addEventListener('click', (e) => { if (e.target === dlg && dismissable) close(null); });
  document.body.append(dlg);
  dlg.showModal();
  const first = dlg.querySelector('input, textarea, select');
  if (first) setTimeout(() => first.focus(), 30);
  return { el: dlg, body: bodyEl, close, setBody, setActions };
}

export function confirmDialog({ title, message, confirm = 'Confirm', cancel = 'Cancel', danger = false }) {
  return new Promise((resolve) => {
    openDialog({
      title,
      body: typeof message === 'string' ? h('p', null, message) : message,
      actions: [
        { label: cancel, ghost: true, value: false },
        { label: confirm, primary: !danger, danger, value: true },
      ],
      onClose: (v) => resolve(v === true),
    });
  });
}

export function promptDialog({ title, label, value = '', placeholder = '', confirm = 'Save', hint }) {
  return new Promise((resolve) => {
    const input = h('input', { class: 'input', value, placeholder, 'aria-label': label });
    const form = h('form', { class: 'field', onsubmit: (e) => { e.preventDefault(); d.close(input.value.trim() || null); } },
      h('span', null, label), input, hint ? h('small', null, hint) : null);
    const d = openDialog({
      title, body: form,
      actions: [{ label: 'Cancel', ghost: true, value: null }, { label: confirm, primary: true, onClick: () => { d.close(input.value.trim() || null); return false; } }],
      onClose: (v) => resolve(typeof v === 'string' && v !== 'Cancel' ? v : null),
    });
    setTimeout(() => { input.focus(); input.select(); }, 40);
  });
}

/* ---------- Menus ---------- */
let openMenuEl = null;
export function closeMenu() { openMenuEl?.remove(); openMenuEl = null; }

export function openMenu(anchor, items, { align = 'end' } = {}) {
  closeMenu();
  const menu = h('div', { class: 'menu', role: 'menu' });
  for (const it of items) {
    if (!it) continue;
    if (it === '-') { menu.append(h('hr')); continue; }
    menu.append(h('button', {
      role: 'menuitem', class: it.danger ? 'danger' : '',
      html: `${it.icon ? icon(it.icon) : ''}<span>${it.label}</span>`,
      onclick: (e) => { e.stopPropagation(); closeMenu(); it.onClick?.(); },
    }));
  }
  document.body.append(menu);
  const r = anchor.getBoundingClientRect();
  const mw = menu.offsetWidth, mh = menu.offsetHeight;
  let left = align === 'end' ? r.right - mw : r.left;
  let top = r.bottom + 6;
  if (top + mh > innerHeight - 8) top = Math.max(8, r.top - mh - 6);
  left = Math.min(Math.max(8, left), innerWidth - mw - 8);
  Object.assign(menu.style, { left: `${left}px`, top: `${top}px` });
  openMenuEl = menu;
  menu.querySelector('button')?.focus({ preventScroll: true });
  const away = (e) => { if (!menu.contains(e.target)) { closeMenu(); cleanup(); } };
  const key = (e) => {
    if (e.key === 'Escape') { closeMenu(); cleanup(); anchor.focus?.(); }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const btns = [...menu.querySelectorAll('button')];
      const i = btns.indexOf(document.activeElement);
      btns[(i + (e.key === 'ArrowDown' ? 1 : -1) + btns.length) % btns.length]?.focus();
      e.preventDefault();
    }
  };
  const cleanup = () => { document.removeEventListener('pointerdown', away, true); document.removeEventListener('keydown', key, true); window.removeEventListener('resize', onResize); };
  const onResize = () => { closeMenu(); cleanup(); };
  setTimeout(() => {
    document.addEventListener('pointerdown', away, true);
    document.addEventListener('keydown', key, true);
    window.addEventListener('resize', onResize);
  });
  return menu;
}

/* ---------- Password strength: an honest estimate from an attacker's point of view ----------
   Dictionary words — and this site's own name — count ~11 bits each, because they're tried first.
   Digits count 3.3 bits each (runs like 123456 or 1111 count almost nothing), and the usual
   capital-first / "!"-last habits are discounted. Passphrases of 3+ words are scored per word. */
const COMMON = ['password', 'passw0rd', 'qwerty', 'letmein', 'iloveyou', 'welcome', 'monkey', 'dragon', 'football', 'baseball',
  'sunshine', 'princess', 'freedom', 'shadow', 'superman', 'batman', 'admin', 'login', 'master', 'secret', 'hello',
  'nutcracker', 'nutcrack', 'vault', 'telegram', 'google', 'penguin', 'bluearchive', 'archive', 'freebird'];
const lg = Math.log2;
// 123456, 987654, and wrapping runs like 7890123 all count as one guess pattern.
const sequential = (d) => {
  if (d.length < 3) return false;
  const step = (d.charCodeAt(1) - d.charCodeAt(0) + 10) % 10;
  return (step === 1 || step === 9) && [...d].every((_, i) => i === 0 || (d.charCodeAt(i) - d.charCodeAt(i - 1) + 10) % 10 === step);
};
function chunkBits(s) {
  let bits = 0;
  for (const [run] of s.matchAll(/\d+|[a-z]+|[A-Z]+|[^A-Za-z\d]+/g)) {
    if (/^\d/.test(run)) bits += sequential(run) || /^(\d)\1+$/.test(run) ? lg(10) + lg(run.length) : run.length * lg(10);
    else if (/^[a-z]/i.test(run)) bits += run.length * lg(26);
    else bits += run.length * lg(33);
  }
  return bits;
}

export function passwordStrength(pw) {
  if (!pw) return { score: 0, bits: 0, level: '', text: '', hint: '' };
  const words = pw.trim().split(/[\s\-_.,]+/).filter(Boolean);
  let bits;
  let hint = '';
  if (words.length >= 3 && words.every((w) => /^[A-Za-z]{3,}$/.test(w))) {
    bits = words.reduce((a, w) => a + Math.min(w.length * lg(26), 11 + Math.max(0, w.length - 4) * 1.4), 0) + lg(words.length);
  } else {
    let rest = pw;
    const found = [];
    for (const w of COMMON) {
      const i = rest.toLowerCase().indexOf(w);
      if (i < 0) continue;
      found.push(w);
      rest = rest.slice(0, i) + rest.slice(i + w.length);
    }
    bits = found.length * 11 + chunkBits(rest);
    if (/^[A-Z][a-z]/.test(pw)) bits -= 1;
    if (/[!?.@#$*]$/.test(pw)) bits -= 2.5;
    if (found.some((w) => w.startsWith('nutcrack'))) hint = '“Nutcracker” is printed on this site, so it adds almost nothing.';
    else if (found.length) hint = `“${found[0]}” is one of the first words people try.`;
  }
  bits = Math.max(0, Math.round(bits));
  const level = bits < MIN_BITS ? 'weak' : bits < STRONG_ENOUGH ? 'fair' : bits < 75 ? 'strong' : 'very strong';
  const score = { weak: 1, fair: 2, strong: 3, 'very strong': 4 }[level];
  const text = {
    weak: 'Easy to guess.',
    fair: 'Fair — someone determined could guess it. One more unrelated word makes it strong.',
    strong: 'Strong.',
    'very strong': 'Very strong.',
  }[level];
  return { score, bits, level, text, hint };
}
export const STRONG_ENOUGH = 55; // recommended
export const MIN_BITS = 28; // below this, refuse
export const acceptablePassword = (pw) => pw.length >= 10 && passwordStrength(pw).bits >= MIN_BITS;

// Below the recommended strength, accept only after a clear, honest warning. It's the owner's call.
export async function confirmPasswordChoice(pw) {
  const s = passwordStrength(pw);
  if (s.bits >= STRONG_ENOUGH) return true;
  return confirmDialog({
    title: 'Use a guessable password?',
    message: `${s.hint ? `${s.hint} ` : ''}We estimate about ${s.bits} bits. Someone who targets you and gets hold of your vault file could guess it in days to weeks with serious hardware. It stays far safer if you never publish vault.json (pair devices instead) — or add one unrelated word.`,
    confirm: 'Use it anyway',
    cancel: 'Choose another',
  });
}
