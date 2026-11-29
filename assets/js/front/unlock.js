// Your login panel: password, Google, recovery key and pairing — plus first-run setup on a new vault.
import { h, store, unb64, td } from '../lib/util.js';
import { icon, GOOGLE_G } from '../ui/icons.js';
import { unlockWithPassword, unlockWithRecovery, unlockWithGoogle, withPassword, parseHeader, decodePairing, WrongSecret, usesUsername } from '../crypto/header.js';
import { Vault } from '../vault/vault.js';
import { trustDevice, checkTrust } from '../vault/device.js';
import { unlockFileName, headerFileName } from '../auth/google.js';
import { passwordStrength, acceptablePassword, confirmPasswordChoice, toast } from '../ui/components.js';
import { setAvatar } from './landing.js';
import { makeDial } from './dial.js';
import { headerFromFile } from './restore.js';
import { lookSwitch } from '../ui/look.js';

const greeting = (name) => {
  const hr = new Date().getHours();
  const g = hr < 5 ? 'Good night' : hr < 12 ? 'Good morning' : hr < 18 ? 'Good afternoon' : 'Good evening';
  return name ? `${g}, ${name}.` : `${g}.`;
};

// "Keep this device unlocked" applies however you sign in (password, Google or recovery key),
// and the box stays as you left it next time.
const REMEMBER = 'nk.remember';
const wantsRemember = () => store.get(REMEMBER, false) === true;
const VERSION = 16; // shown on the lock screen; keep in step with CACHE in sw.js
const WHY = {
  none: 'No saved sign-in on this device yet',
  expired: 'Your saved sign-in ran out',
  lost: 'This device lost your saved sign-in. Sign in once more and it’s saved a sturdier way',
};

export function initUnlock(ctx, { onUnlocked }) {
  const dock = document.querySelector('.gate-dock');
  let statusEl = null;
  let lockEl = null;
  let dial = null;

  // The two look buttons sit at the bottom of every login card.
  const render = (view) => { view.append(lookSwitch()); dock.replaceChildren(view); lockEl = view; };
  const head = () => {
    const img = h('img', { class: 'lock-avatar', alt: '' });
    setAvatar(img, ctx.config.avatar);
    dial = makeDial(img);
    return dial.el;
  };
  function status(text, { bad = false, busy = false } = {}) {
    if (!statusEl) return;
    statusEl.className = `lock-status${bad ? ' bad' : ''}`;
    statusEl.replaceChildren();
    if (!text) return;
    if (busy) statusEl.append(h('span', { class: 'lock-progress' }, h('i')));
    statusEl.append(h('span', null, text));
  }
  function fail(message) {
    dial?.error();
    status(message, { bad: true });
    if (lockEl) { lockEl.classList.remove('shake'); void lockEl.offsetWidth; lockEl.classList.add('shake'); }
  }
  function setBusy(on) {
    lockEl?.querySelectorAll('input, button, textarea').forEach((el) => { el.disabled = on; });
    if (on) dial?.spin(); else dial?.idle();
  }

  async function finish(vmk, header, { remember = false, afterOpen } = {}) {
    status('Opening your vault', { busy: true });
    const vault = await Vault.open({ header, vmk, google: ctx.google, onStep: (s) => status(s, { busy: true }) });
    store.set('nk.header', vault.header);
    store.set('nk.knownVault', vault.id);
    let notRemembered = false;
    if (remember) await trustDevice(vault.id, vmk, 30).catch(() => { notRemembered = true; });
    if (afterOpen) await afterOpen(vault);
    dial?.open();
    status('');
    await new Promise((r) => setTimeout(r, 420));
    await onUnlocked(vault);
    if (notRemembered) toast('This browser couldn’t keep you signed in. Private browsing can cause that.', { tone: 'bad', duration: 9000 });
  }

  const metaLine = (text) => {
    const el = h('p', { class: 'lock-meta', html: icon('lock-key', 'fill') });
    el.append(h('span', null, text));
    return el;
  };

  /* ---------- views ---------- */

  function lockView() {
    const profile = store.get('nk.profile', {}) || {};
    const withUser = usesUsername(ctx.header);
    const user = withUser ? h('input', { class: 'lock-input', type: 'text', name: 'username', autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false', placeholder: 'Username', 'aria-label': 'Username', required: true }) : null;
    const input = h('input', { class: 'lock-input', type: 'password', name: 'password', autocomplete: 'current-password', placeholder: 'Password', 'aria-label': 'Password', required: true });
    const go = h('button', { class: 'lock-go', type: 'submit', 'aria-label': 'Unlock', html: icon('arrow-right') });
    statusEl = h('p', { class: 'lock-status', role: 'status', 'aria-live': 'polite' });
    const remember = h('input', { type: 'checkbox' });
    remember.checked = wantsRemember();
    remember.addEventListener('change', () => store.set(REMEMBER, remember.checked));
    const form = h('form', { class: 'lock-form', onsubmit: async (e) => {
      e.preventDefault();
      const pw = input.value;
      if (user && !user.value.trim()) { user.focus(); return; }
      if (!pw) { input.focus(); return; }
      setBusy(true);
      status('Deriving your key', { busy: true });
      try {
        const vmk = await unlockWithPassword(ctx.header, pw, user?.value);
        input.value = '';
        await finish(vmk, ctx.header, { remember: remember.checked });
      } catch (err) {
        setBusy(false);
        fail(err instanceof WrongSecret ? err.message : err.message || 'Something went wrong.');
        input.select();
      }
    } }, user ? h('div', { class: 'lock-field' }, user) : null, h('div', { class: 'lock-field' }, input, go), statusEl);
    const alt = h('div', { class: 'lock-alt' });
    // Shown even if this copy of the vault file predates linking Google: the Google flow fetches the newest one.
    if (ctx.google.configured) alt.append(googleButton());
    alt.append(h('button', { class: 'lock-link', type: 'button', html: `${icon('key')}<span>Recovery key</span>`, onclick: () => render(recoveryView()) }));
    const view = h('div', { class: 'lock' }, head(),
      h('p', { class: 'lock-greet' }, greeting(profile.name)),
      metaLine('Locked · AES-256'),
      form,
      h('label', { class: 'lock-remember' }, remember, 'Keep this device unlocked for 30 days'),
      h('p', { class: 'lock-why' }, `v${VERSION}`),
      alt);
    const first = user || input;
    ctx.unlock = { focus: () => first.focus({ preventScroll: true }) };
    setTimeout(() => { if (!matchMedia('(pointer: coarse)').matches && scrollY < 10) first.focus({ preventScroll: true }); }, 1300);
    return view;
  }

  function googleButton(label = 'Google') {
    const b = h('button', { class: 'lock-link', type: 'button', html: `${GOOGLE_G}<span></span>` });
    b.lastChild.textContent = label;
    b.addEventListener('click', () => {
      if (!ctx.google.ready) { status('Google sign-in is still loading — try again in a moment.', { bad: true }); ctx.google.preload().catch(() => {}); return; }
      const pending = ctx.google.signIn({ prompt: '' }); // must open inside the click
      googleFlow(pending);
    });
    return b;
  }

  async function googleFlow(pending) {
    setBusy(true);
    status('Waiting for Google', { busy: true });
    try {
      await pending;
      const prof = await ctx.google.profile();
      if (!(await ctx.google.isAllowed(prof.email))) { ctx.google.signOut(); throw new Error('That Google account isn’t linked to this vault.'); }
      let header = ctx.header;
      if (!header) {
        status('Looking for your vault in Google Drive', { busy: true });
        const files = await ctx.google.list('nk-header-');
        if (!files.length) throw new Error('No vault is linked to this Google account yet.');
        header = parseHeader(td.decode(await ctx.google.read(files[0].id)));
      } else {
        const newer = await ctx.google.readText(headerFileName(header.id)).catch(() => null);
        if (newer) { try { const h2 = parseHeader(newer); if (h2.id === header.id && h2.rev > header.rev) header = h2; } catch {} }
      }
      const raw = await ctx.google.readText(unlockFileName(header.id));
      if (!raw) throw new Error('This Google account isn’t linked yet — link it in Settings → Security.');
      status('Unlocking', { busy: true });
      const vmk = await unlockWithGoogle(header, unb64(JSON.parse(raw).secret));
      ctx.header = header;
      await finish(vmk, header, { remember: wantsRemember() });
    } catch (err) {
      setBusy(false);
      fail(err.message || 'Google sign-in didn’t work.');
    }
  }

  function recoveryView() {
    const ta = h('textarea', { class: 'lock-input', rows: 3, placeholder: 'XXXX-XXXX-XXXX-…', 'aria-label': 'Recovery key', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false' });
    statusEl = h('p', { class: 'lock-status', role: 'status', 'aria-live': 'polite' });
    const form = h('form', { class: 'lock-form', onsubmit: async (e) => {
      e.preventDefault();
      setBusy(true);
      status('Checking the key', { busy: true });
      try {
        const vmk = await unlockWithRecovery(ctx.header, ta.value);
        render(newPasswordView(vmk));
      } catch (err) { setBusy(false); fail(err.message); }
    } }, ta, h('button', { class: 'lock-cta', type: 'submit' }, 'Continue'), statusEl);
    ctx.unlock = { focus: () => ta.focus({ preventScroll: true }) };
    return h('div', { class: 'lock' }, head(), h('p', { class: 'lock-greet' }, 'Recovery key.'),
      metaLine('48 characters · dashes optional'), form,
      h('div', { class: 'lock-alt' }, h('button', { class: 'lock-link', type: 'button', html: `${icon('chevron-left')}<span>Back</span>`, onclick: () => render(lockView()) })));
  }

  function newPasswordView(vmk) {
    const user = usesUsername(ctx.header) ? h('input', { class: 'lock-input', type: 'text', placeholder: 'Username', autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false', 'aria-label': 'Username' }) : null;
    const a = h('input', { class: 'lock-input', type: 'password', placeholder: 'New password', autocomplete: 'new-password', 'aria-label': 'New password' });
    const b = h('input', { class: 'lock-input', type: 'password', placeholder: 'Repeat it', autocomplete: 'new-password', 'aria-label': 'Repeat new password' });
    statusEl = h('p', { class: 'lock-status', role: 'status', 'aria-live': 'polite' });
    a.addEventListener('input', () => status(a.value ? passwordStrength(a.value).text : ''));
    const form = h('form', { class: 'lock-form', onsubmit: async (e) => {
      e.preventDefault();
      if (user && user.value.trim().length < 3) { fail('Choose a username of at least 3 characters.'); return; }
      if (!acceptablePassword(a.value)) { fail('Too easy to guess — use at least 10 characters, ideally a few unrelated words.'); return; }
      if (a.value !== b.value) { fail('The two passwords don’t match.'); return; }
      if (!(await confirmPasswordChoice(a.value))) return;
      setBusy(true);
      const pw = a.value;
      const name = user?.value;
      try {
        await finish(vmk, ctx.header, { remember: wantsRemember(), afterOpen: async (vault) => { status('Saving your new password', { busy: true }); await vault.saveHeader(await withPassword(vault.header, vault.vmk, vault.keys, pw, name)); } });
      } catch (err) { setBusy(false); fail(err.message); }
    } }, user, a, b, h('button', { class: 'lock-cta', type: 'submit' }, 'Save and open'), statusEl);
    return h('div', { class: 'lock' }, head(), h('p', { class: 'lock-greet' }, 'New password.'), metaLine('Your old one stops working'), form);
  }

  function firstRunView() {
    statusEl = h('p', { class: 'lock-status', role: 'status', 'aria-live': 'polite' });
    const alt = h('div', { class: 'lock-alt' });
    alt.append(h('button', { class: 'lock-link', type: 'button', html: `${icon('qr')}<span>Pair this device</span>`, onclick: () => render(pairView()) }));
    alt.append(h('button', { class: 'lock-link', type: 'button', html: `${icon('telegram')}<span>Restore from Telegram</span>`, onclick: () => render(restoreView()) }));
    if (ctx.google.configured) alt.append(googleButton('Google'));
    return h('div', { class: 'lock' }, head(),
      h('p', { class: 'lock-greet' }, greeting((store.get('nk.profile', {}) || {}).name)),
      metaLine('No vault on this device'),
      h('button', { class: 'lock-cta', type: 'button', html: `${icon('vault', 'fill')}<span>Set up vault</span>`, onclick: openSetup }),
      statusEl, alt);
  }

  function pairView() {
    const input = h('input', { class: 'lock-input', placeholder: 'Paste the pairing link', 'aria-label': 'Pairing link', autocomplete: 'off', spellcheck: 'false' });
    statusEl = h('p', { class: 'lock-status', role: 'status', 'aria-live': 'polite' });
    const form = h('form', { class: 'lock-form', onsubmit: async (e) => {
      e.preventDefault();
      try {
        const m = /pair=([A-Za-z0-9_-]+)/.exec(input.value) || [null, input.value.trim()];
        const header = await decodePairing(m[1]);
        ctx.header = header;
        store.set('nk.header', header);
        render(lockView());
        status('Paired. Enter your password.');
      } catch { fail('That isn’t a pairing link.'); }
    } }, h('div', { class: 'lock-field' }, input, h('button', { class: 'lock-go', type: 'submit', 'aria-label': 'Pair', html: icon('arrow-right') })), statusEl);
    return h('div', { class: 'lock' }, head(), h('p', { class: 'lock-greet' }, 'Pair this device.'),
      metaLine('Settings → Devices on an unlocked device'), form,
      h('div', { class: 'lock-alt' },
        h('button', { class: 'lock-link', type: 'button', html: `${icon('chevron-left')}<span>Back</span>`, onclick: () => render(ctx.header ? lockView() : firstRunView()) }),
        h('button', { class: 'lock-link', type: 'button', html: `${icon('telegram')}<span>Restore from Telegram</span>`, onclick: () => render(restoreView()) })));
  }

  // No other device? The catalog pinned in your Telegram vault channel carries the (encrypted) vault file.
  function restoreView() {
    statusEl = h('p', { class: 'lock-status', role: 'status', 'aria-live': 'polite' });
    const input = h('input', { type: 'file', hidden: true, 'aria-label': 'Vault file' });
    input.addEventListener('change', async () => {
      const file = input.files?.[0];
      input.value = '';
      if (!file) return;
      status('Reading the file', { busy: true });
      try {
        const header = await headerFromFile(file);
        ctx.header = header;
        store.set('nk.header', header);
        render(lockView());
        status('Vault found. Enter your password to open it.');
      } catch (err) { fail(err.message); }
    });
    ctx.unlock = { focus: () => input.click() };
    return h('div', { class: 'lock' }, head(),
      h('p', { class: 'lock-greet' }, 'Restore from Telegram.'),
      metaLine('No other device needed'),
      h('ol', { class: 'lock-steps' },
        h('li', null, 'Open your vault channel in Telegram.'),
        h('li', null, 'Save the pinned file — its name starts with nk-anchor.'),
        h('li', null, 'Choose it here, then enter your password.')),
      h('button', { class: 'lock-cta', type: 'button', html: `${icon('upload')}<span>Choose the file</span>`, onclick: () => input.click() }),
      input, statusEl,
      h('p', { class: 'lock-note' }, 'A saved vault.json works too.'),
      h('div', { class: 'lock-alt' }, h('button', { class: 'lock-link', type: 'button', html: `${icon('chevron-left')}<span>Back</span>`, onclick: () => render(ctx.header ? lockView() : firstRunView()) })));
  }

  async function openSetup() {
    const { runSetup } = await import('./setup.js');
    const vault = await runSetup(ctx);
    if (vault) { ctx.header = vault.header; dial?.open(); await onUnlocked(vault); }
  }

  /* ---------- start ---------- */
  render(ctx.header ? lockView() : firstRunView());
  if (ctx.justPaired) status('Paired. Enter your password.');
  if (ctx.pairError) status('That pairing link didn’t work. Make a new one and try again.', { bad: true });

  // A device you chose to keep unlocked opens straight away. While it does, the form is hidden so it
  // never looks like it's asking; otherwise a small line says why it is asking.
  if (ctx.header) {
    checkTrust(ctx.header.id).then(async ({ vmk, why }) => {
      if (!vmk) {
        const line = lockEl?.querySelector('.lock-why');
        if (line) line.textContent = `${WHY[why]} · v${VERSION}`;
        return;
      }
      lockEl?.classList.add('auto');
      setBusy(true);
      status('Signing you in', { busy: true });
      try { await finish(vmk, ctx.header); }
      catch (err) { lockEl?.classList.remove('auto'); setBusy(false); fail(err.message); }
    });
  }
}
