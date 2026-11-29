// First-run setup: password → recovery key → storage → Google (optional) → ready.
import { h, store, b64, randomBytes, fmtDate } from '../lib/util.js';
import { icon, GOOGLE_G } from '../ui/icons.js';
import { createHeader, withBoot, withGoogle, serializeHeader, encodePairing } from '../crypto/header.js';
import { Vault } from '../vault/vault.js';
import { passwordStrength, acceptablePassword, confirmPasswordChoice, confirmDialog, toast } from '../ui/components.js';
import { kindPicker, storageForm } from '../app/storage-forms.js';
import { unlockFileName, headerFileName } from '../auth/google.js';
import { qrSvg } from '../ui/qr.js';
import { saveBlob } from '../vault/transfer.js';
import { artSrc } from '../ui/look.js';

const STEPS = ['Sign-in', 'Recovery key', 'Storage', 'Google sign-in', 'Ready'];

export function runSetup(ctx) {
  return new Promise((resolve) => {
    const state = { step: 0 };
    const stepsEl = h('ol', { class: 'setup-steps' }, ...STEPS.map((s) => h('li', null, s)));
    const main = h('div', { class: 'setup-main' });
    const art = h('img', { class: 'bg', src: artSrc(), 'data-art': '', alt: '' });
    const close = async () => {
      if (state.step < 4 && !(await confirmDialog({ title: 'Leave setup?', message: 'Nothing has been saved yet. You can start again any time.', confirm: 'Leave', danger: true }))) return;
      done(null);
    };
    const root = h('div', { class: 'setup', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Set up Nutcracker' },
      h('aside', { class: 'setup-aside' }, art,
        h('button', { class: 'glass-btn setup-close', type: 'button', onclick: close }, 'Close'),
        h('div', null, h('p', { class: 'label', style: 'color:rgba(255,255,255,.72)' }, 'Nutcracker'), h('h1', null, 'Set up your vault')),
        stepsEl),
      main);
    document.body.append(root);
    document.documentElement.style.overflow = 'hidden';

    function done(vault) {
      root.remove();
      document.documentElement.style.overflow = '';
      resolve(vault);
    }

    function go(i) {
      state.step = i;
      [...stepsEl.children].forEach((li, j) => { li.className = j < i ? 'done' : j === i ? 'on' : ''; });
      main.replaceChildren([passwordStep, recoveryStep, storageStep, googleStep, readyStep][i]());
      main.scrollTop = 0;
    }

    const panel = (...children) => h('section', { class: 'setup-panel' }, ...children);
    const error = () => { const el = h('p', { class: 'status-line bad', role: 'alert' }); return { el, set: (t) => { el.textContent = t || ''; } }; };

    /* 1. Password */
    function passwordStep() {
      const u = h('input', { class: 'input', type: 'text', name: 'username', autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false', placeholder: 'Username' });
      const a = h('input', { class: 'input', type: 'password', autocomplete: 'new-password', placeholder: 'Password' });
      const b = h('input', { class: 'input', type: 'password', autocomplete: 'new-password', placeholder: 'Type it again' });
      const reveal = h('button', { type: 'button', class: 'reveal-btn', 'aria-label': 'Show password', html: icon('eye') });
      reveal.addEventListener('click', () => { const t = a.type === 'password' ? 'text' : 'password'; a.type = t; b.type = t; reveal.innerHTML = icon(t === 'text' ? 'eye-off' : 'eye'); });
      const meter = h('div', { class: 'meter', 'data-score': '0' }, h('i'), h('i'), h('i'), h('i'));
      const meterText = h('p', { class: 'meter-text' });
      const next = h('button', { class: 'btn btn-primary btn-lg', type: 'submit', disabled: true }, 'Continue');
      const err = error();
      // The username is part of the secret (see crypto/header.js), so the meter rates both together.
      const both = () => `${u.value.trim()} ${a.value}`;
      const update = () => {
        const s = passwordStrength(both());
        meter.dataset.score = String(a.value ? s.score : 0);
        meterText.textContent = a.value ? `${s.text}${s.hint ? ` ${s.hint}` : ''} About ${s.bits} bits.` : '';
        next.disabled = u.value.trim().length < 3 || !acceptablePassword(a.value) || a.value !== b.value;
      };
      u.addEventListener('input', update);
      a.addEventListener('input', update);
      b.addEventListener('input', update);
      const form = h('form', { style: 'display:grid;gap:14px', onsubmit: async (e) => {
        e.preventDefault();
        if (next.disabled) return;
        if (!(await confirmPasswordChoice(both()))) return;
        next.disabled = true;
        next.textContent = 'Creating your keys…';
        err.set('');
        try {
          const created = await createHeader({ username: u.value, password: a.value, boot: { v: 1, backends: [], primary: null, mirror: null, mirrorPolicy: 'starred' } });
          Object.assign(state, created);
          a.value = ''; b.value = '';
          go(1);
        } catch (ex) {
          err.set(ex.message);
          next.disabled = false;
          next.textContent = 'Continue';
        }
      } },
      u, h('div', { class: 'input-wrap' }, a, reveal), b, meter, meterText,
      h('div', { class: 'note' }, h('span', { html: icon('info') }), h('div', null, 'Pick a username nobody would guess — not your email, name or GitHub name. It works like a second password. A few unrelated words make the password strong, for example ', h('i', null, 'tidal walnut seventeen lantern'), '.')),
      err.el, h('div', { class: 'setup-actions' }, next));
      return panel(
        h('p', { class: 'eyebrow' }, 'Step 1 of 5'),
        h('h2', null, 'Choose your username and password.'),
        h('p', null, 'You’ll sign in with these on any device. They never leave your device, so nobody — not Telegram, not Google — can reset them for you.'),
        form);
    }

    /* 2. Recovery key */
    function recoveryStep() {
      const groups = state.recoveryText.split('-');
      const saved = h('input', { type: 'checkbox' });
      const next = h('button', { class: 'btn btn-primary btn-lg', type: 'button', disabled: true }, 'Continue');
      const update = () => { next.disabled = !saved.checked; };
      const markSaved = () => { saved.checked = true; update(); };
      saved.addEventListener('change', update);
      next.addEventListener('click', () => go(2));
      const text = () => [
        'NUTCRACKER RECOVERY KEY', '', state.recoveryText, '',
        `Vault: ${state.header.id}`, `Created: ${fmtDate(Date.now(), { day: 'numeric', month: 'long', year: 'numeric' })}`, '',
        'This key opens your vault if you forget your password. Keep it somewhere safe and offline.',
        'Anyone with this key and your vault file can open your vault.',
        'If you lose both your password and this key, nobody can recover your files.', '',
      ].join('\n');
      return panel(
        h('p', { class: 'eyebrow' }, 'Step 2 of 5'),
        h('h2', null, 'Save your recovery key.'),
        h('p', null, 'If you ever forget your username or password, this key gets you back in (so does Google, once it’s linked). Keep it offline: in a password manager, or printed and stored with important papers.'),
        h('div', { class: 'rkey', 'aria-label': 'Recovery key' }, ...groups.map((g) => h('span', null, g))),
        h('div', { class: 'setup-actions', style: 'margin-top:0' },
          h('button', { class: 'btn btn-primary', type: 'button', html: `${icon('download')}<span>Download as a text file</span>`, onclick: () => { saveBlob(new Blob([text()], { type: 'text/plain' }), 'Nutcracker recovery key.txt'); markSaved(); } }),
          h('button', { class: 'btn', type: 'button', html: `${icon('copy')}<span>Copy</span>`, onclick: async () => { try { await navigator.clipboard.writeText(state.recoveryText); toast('Recovery key copied. Paste it somewhere safe, then clear your clipboard.'); markSaved(); } catch { toast('Copy didn’t work here — download it instead.'); } } }),
          h('button', { class: 'btn', type: 'button', html: `${icon('file')}<span>Print</span>`, onclick: () => { printKey(text()); markSaved(); } })),
        h('label', { class: 'check' }, saved, h('span', null, 'I’ve saved my recovery key somewhere safe.')),
        h('div', { class: 'setup-actions' }, next));
    }

    /* 3. Storage */
    function storageStep() {
      let kind = 'telegram';
      // Once the pasted bot token is checked and its channel tested, carry on without another click.
      const formOpts = { onReady: () => setTimeout(() => { if (state.step === 2 && next.isConnected && !next.disabled) next.click(); }, 900) };
      let form = storageForm(kind, ctx, undefined, formOpts);
      const formHost = h('div', { class: 'card', style: 'padding:22px' }, form.el);
      const err = error();
      const next = h('button', { class: 'btn btn-primary btn-lg', type: 'button' }, 'Continue');
      next.addEventListener('click', async () => {
        err.set('');
        next.disabled = true;
        next.textContent = 'Checking…';
        try {
          const cfg = await form.getConfig();
          const boot = { v: 1, backends: [cfg], primary: cfg.id, mirror: null, mirrorPolicy: 'starred' };
          state.header = await withBoot(state.header, state.keys, boot);
          state.boot = boot;
          go(3);
        } catch (ex) {
          err.set(ex.message);
          next.disabled = false;
          next.textContent = 'Continue';
        }
      });
      return panel(
        h('p', { class: 'eyebrow' }, 'Step 3 of 5'),
        h('h2', null, 'Choose where your files live.'),
        h('p', null, 'Everything is encrypted before it’s uploaded, so storage only ever holds noise. You can add backup copies in Settings later.'),
        kindPicker(kind, (k) => { kind = k; form = storageForm(k, ctx, undefined, formOpts); formHost.replaceChildren(form.el); err.set(''); }),
        formHost, err.el, h('div', { class: 'setup-actions' }, next));
    }

    /* 4. Google */
    function googleStep() {
      const s = h('p', { class: 'status-line', role: 'status' });
      const next = h('button', { class: 'btn btn-primary btn-lg', type: 'button', onclick: () => go(4) }, 'Continue');
      const skip = h('button', { class: 'btn btn-ghost btn-lg', type: 'button', onclick: () => go(4) }, 'Skip for now');
      const children = [
        h('p', { class: 'eyebrow' }, 'Step 4 of 5'),
        h('h2', null, 'Sign in with Google, too?'),
        h('p', null, 'Optional. Your Google account becomes a second way in, so you can open the vault with a tap instead of typing your password. Nutcracker keeps a 256-bit unlock key in a hidden app folder in your own Google Drive.'),
        h('div', { class: 'note warn' }, h('span', { html: icon('alert') }), h('div', null, 'Whoever gets into your Google account could open your vault this way. Turn it on only if your Google account has 2-Step Verification.')),
      ];
      if (!ctx.google.configured) {
        children.push(h('div', { class: 'note' }, h('span', { html: icon('info') }), h('div', null, 'Google sign-in needs a free client ID from Google Cloud first (docs/SETUP.md, “Google sign-in”). Once it’s in ', h('code', null, 'config.js'), ', link Google in Settings → Security.')));
        children.push(h('div', { class: 'setup-actions' }, next));
        return panel(...children);
      }
      const link = h('button', { class: 'btn btn-primary btn-lg', type: 'button', html: `${GOOGLE_G}<span>Link my Google account</span>` });
      link.addEventListener('click', () => {
        const pending = ctx.google.signIn({ prompt: 'select_account' });
        s.className = 'status-line';
        s.textContent = 'Waiting for Google…';
        link.disabled = true;
        pending.then(async () => {
          const prof = await ctx.google.profile();
          if (!(await ctx.google.isAllowed(prof.email))) { ctx.google.signOut(); throw new Error('That isn’t the Google account this vault is set up for.'); }
          const secret = randomBytes(32);
          const header = await withGoogle(state.header, state.vmk, state.keys, secret);
          await ctx.google.write(unlockFileName(header.id), JSON.stringify({ v: 1, vault: header.id, secret: b64(secret), created: Date.now() }));
          await ctx.google.write(headerFileName(header.id), JSON.stringify(header));
          state.header = header;
          s.className = 'status-line ok';
          s.textContent = `Linked to ${prof.email}. You can now open the vault with Google.`;
          link.hidden = true;
          skip.hidden = true;
          setTimeout(() => { if (state.step === 3) go(4); }, 1400);
        }).catch((ex) => { s.className = 'status-line bad'; s.textContent = ex.message; link.disabled = false; });
      });
      children.push(h('div', { class: 'setup-actions' }, link, skip), s);
      return panel(...children);
    }

    /* 5. Ready */
    function readyStep() {
      const progress = h('p', { class: 'status-line' }, 'Connecting to your storage…');
      const host = panel(h('p', { class: 'eyebrow' }, 'Step 5 of 5'), h('h2', null, 'Sealing your vault…'), progress);
      (async () => {
        try {
          const vault = await Vault.open({ header: state.header, vmk: state.vmk, google: ctx.google, onStep: (t) => { progress.textContent = `${t}…`; } });
          if (!vault.primary?.ready) throw new Error(vault.primary?.message || 'Couldn’t connect to your storage.');
          progress.textContent = 'Writing your first catalog…';
          await vault.save();
          store.set('nk.header', vault.header);
          store.set('nk.knownVault', vault.id);
          state.vault = vault;
          host.replaceWith(await finished(vault));
        } catch (ex) {
          progress.className = 'status-line bad';
          progress.textContent = ex.message;
          host.append(h('div', { class: 'setup-actions' }, h('button', { class: 'btn btn-primary', type: 'button', onclick: () => go(4) }, 'Try again'), h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => go(2) }, 'Change storage')));
        }
      })();
      return host;
    }

    async function finished(vault) {
      const link = `${location.origin}${location.pathname}#pair=${await encodePairing(vault.header)}`;
      const enter = h('button', { class: 'btn btn-primary btn-lg', type: 'button', onclick: () => done(vault) }, 'Open my vault');
      return panel(
        h('p', { class: 'eyebrow' }, 'Done'),
        h('h2', null, 'Your vault is ready.'),
        h('p', null, 'On any device, open this site and sign in with your username and password, or with Google. If a device ever says there’s no vault on it, scan this code with it once.'),
        h('div', { class: 'pair-box' },
          h('div', { class: 'qr', html: qrSvg(link) }),
          h('div', { style: 'display:grid;gap:10px' },
            h('p', { class: 'muted', style: 'font-size:14.5px' }, 'The link carries your encrypted vault file. It’s useless without your password, but keep it to your own devices.'),
            h('button', { class: 'btn', type: 'button', style: 'justify-self:start', html: `${icon('copy')}<span>Copy pairing link</span>`, onclick: async () => { try { await navigator.clipboard.writeText(link); toast('Pairing link copied.'); } catch { toast('Copy didn’t work here.'); } } }))),
        h('details', null, h('summary', { class: 'link', style: 'cursor:pointer' }, 'Login file for your website (vault.json)'),
          h('div', { style: 'display:grid;gap:10px;margin-top:10px' },
            h('p', { class: 'muted', style: 'font-size:14.5px' }, 'This file lets any browser find your vault, so every device can sign in with just your username and password. It sits next to index.html on your site. It’s encrypted, but anyone can download it and try guesses, so your username and password together are the lock.'),
            h('button', { class: 'btn', type: 'button', style: 'justify-self:start', html: `${icon('download')}<span>Download vault.json</span>`, onclick: () => saveBlob(new Blob([serializeHeader(vault.header)], { type: 'application/json' }), 'vault.json') }))),
        h('div', { class: 'setup-actions' }, enter));
    }

    go(0);
  });
}

function printKey(text) {
  const w = window.open('', '_blank', 'noopener=no,width=640,height=720');
  if (!w) { toast('Allow pop-ups to print, or download the text file instead.'); return; }
  w.document.title = 'Nutcracker recovery key';
  const pre = w.document.createElement('pre');
  pre.textContent = text;
  pre.style.cssText = 'font:16px/1.6 ui-monospace,Menlo,monospace;white-space:pre-wrap;padding:32px';
  w.document.body.append(pre);
  w.focus();
  w.print();
}
