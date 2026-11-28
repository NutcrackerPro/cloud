// Dialogs used across the vault.
import { h, uid, b64, randomBytes, fmtDate, formatBytes } from '../lib/util.js';
import { icon, GOOGLE_G } from '../ui/icons.js';
import { openDialog, confirmDialog, promptDialog, toast, passwordStrength, acceptablePassword, confirmPasswordChoice } from '../ui/components.js';
import { unlockWithPassword, withPassword, withNewRecovery, withGoogle, encodePairing, serializeHeader, WrongSecret, usesUsername } from '../crypto/header.js';
import { unlockFileName, headerFileName } from '../auth/google.js';
import { kindPicker, storageForm } from './storage-forms.js';
import { KINDS } from '../storage/index.js';
import { qrSvg } from '../ui/qr.js';
import { saveBlob } from '../vault/transfer.js';

const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
const copy = async (text, msg = 'Copied.') => { try { await navigator.clipboard.writeText(text); toast(msg); } catch { toast('Copy didn’t work in this browser.'); } };

/* ---------- Files ---------- */

export function moveDialog(app, ids) {
  const v = app.v;
  const moving = new Set(ids);
  let target = null;
  const tree = h('div', { style: 'display:grid;gap:4px;max-height:52vh;overflow:auto;padding:2px' });
  const row = (id, name, depth) => h('button', {
    type: 'button', class: 'choice', role: 'radio', 'aria-checked': String(target === id),
    style: `grid-template-columns:auto minmax(0,1fr);align-items:center;padding:10px 12px 10px ${12 + depth * 18}px`,
    onclick: () => { target = id; draw(); },
  }, h('span', { html: icon(id ? 'folder' : 'vault', 'duo') }), h('span', null, name));
  const draw = () => {
    tree.replaceChildren(row(null, 'Files (top level)', 0));
    const walk = (parent, depth) => {
      for (const f of v.allFolders().filter((x) => !x.deleted && (x.parent || null) === parent && !moving.has(x.id)).sort(byName)) {
        tree.append(row(f.id, f.name, depth));
        walk(f.id, depth + 1);
      }
    };
    walk(null, 1);
  };
  draw();
  openDialog({
    title: `Move ${ids.length} ${ids.length === 1 ? 'item' : 'items'}`, body: tree,
    actions: [
      { label: 'New folder', ghost: true, closes: false, onClick: async () => { const n = await promptDialog({ title: 'New folder', label: 'Folder name', confirm: 'Create' }); if (n) { target = v.createFolder(n, target); draw(); } return false; } },
      { label: 'Cancel', ghost: true },
      { label: 'Move here', primary: true, onClick: () => {
        const files = ids.filter((id) => v.file(id));
        const folders = ids.filter((id) => v.folder(id));
        if (files.length) v.moveFiles(files, target);
        folders.forEach((id) => v.moveFolder(id, target));
        app.clearSelection();
        toast(`Moved to ${target ? `“${v.folder(target)?.name}”` : 'Files'}.`);
      } },
    ],
  });
}

export async function renameFile(app, id) {
  const f = app.v.file(id);
  if (!f) return;
  const dot = f.name.lastIndexOf('.');
  const name = await promptDialog({ title: 'Rename', label: 'Name', value: f.name, confirm: 'Rename' });
  if (name && name !== f.name) app.v.renameFile(id, dot > 0 && !name.includes('.') ? name + f.name.slice(dot) : name);
}

/* ---------- Devices ---------- */

export async function pairDialog(app) {
  const link = `${location.origin}${location.pathname}#pair=${await encodePairing(app.v.header)}`;
  openDialog({
    title: 'Pair a device', wide: true,
    body: h('div', { class: 'pair-box' },
      h('div', { class: 'qr', html: qrSvg(link) }),
      h('div', { style: 'display:grid;gap:12px' },
        h('p', null, 'Scan this with your phone’s camera, open the link, then enter your password. Each device only needs this once.'),
        h('p', { class: 'muted', style: 'font-size:13.5px' }, 'The link carries your encrypted vault file. On its own it’s useless — your password is still needed — but keep it to your own devices.'),
        h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap' },
          h('button', { class: 'btn', type: 'button', html: `${icon('copy')}<span>Copy link</span>`, onclick: () => copy(link, 'Pairing link copied.') }),
          navigator.share ? h('button', { class: 'btn', type: 'button', html: `${icon('export')}<span>Share…</span>`, onclick: () => navigator.share({ title: 'Nutcracker pairing link', url: link }).catch(() => {}) }) : null))),
    actions: [{ label: 'Done', primary: true }],
  });
}

/* ---------- Security ---------- */

export function changePasswordDialog(app) {
  const withUser = usesUsername(app.v.header);
  const user = withUser ? h('input', { class: 'input', type: 'text', autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false' }) : null;
  const cur = h('input', { class: 'input', type: 'password', autocomplete: 'current-password' });
  const a = h('input', { class: 'input', type: 'password', autocomplete: 'new-password' });
  const b = h('input', { class: 'input', type: 'password', autocomplete: 'new-password' });
  const meter = h('div', { class: 'meter', 'data-score': '0' }, h('i'), h('i'), h('i'), h('i'));
  const note = h('p', { class: 'meter-text' });
  const err = h('p', { class: 'status-line bad', role: 'alert' });
  a.addEventListener('input', () => { const s = passwordStrength(a.value); meter.dataset.score = String(a.value ? s.score : 0); note.textContent = a.value ? `${s.text}${s.hint ? ` ${s.hint}` : ''} About ${s.bits} bits.` : ''; });
  const d = openDialog({
    title: 'Change password',
    body: [
      withUser ? h('label', { class: 'field' }, h('span', null, 'Username'), user, h('small', null, 'Stays the same. It’s needed to check your current password.')) : null,
      h('label', { class: 'field' }, h('span', null, 'Current password'), cur),
      h('label', { class: 'field' }, h('span', null, 'New password'), a), meter, note,
      h('label', { class: 'field' }, h('span', null, 'Repeat new password'), b),
      err,
    ],
    actions: [{ label: 'Cancel', ghost: true }, { label: 'Change password', primary: true, onClick: async ({ button }) => {
      err.textContent = '';
      if (!acceptablePassword(a.value)) { err.textContent = 'Too easy to guess — use at least 10 characters, ideally a few unrelated words.'; return false; }
      if (a.value !== b.value) { err.textContent = 'The new passwords don’t match.'; return false; }
      if (!(await confirmPasswordChoice(a.value))) return false;
      button.textContent = 'Checking…';
      try { await unlockWithPassword(app.v.header, cur.value, user?.value); }
      catch (e) { button.textContent = 'Change password'; err.textContent = e instanceof WrongSecret ? (withUser ? 'Your username or current password isn’t right.' : 'Your current password isn’t right.') : e.message; return false; }
      button.textContent = 'Re-sealing…';
      await app.v.saveHeader(await withPassword(app.v.header, app.v.vmk, app.v.keys, a.value, user?.value));
      toast(withUser ? 'Password changed. The login file on your website still opens with the old one until it’s republished.' : 'Password changed. Other devices switch over the next time they sync.');
      return true;
    } }],
  });
  return d;
}

export async function newRecoveryDialog(app) {
  if (!(await confirmDialog({ title: 'Make a new recovery key?', message: 'Your old recovery key stops working the moment the new one is shown.', confirm: 'Make a new key' }))) return;
  const { header, recoveryText } = await withNewRecovery(app.v.header, app.v.vmk, app.v.keys);
  await app.v.saveHeader(header);
  const groups = recoveryText.split('-');
  const text = ['NUTCRACKER RECOVERY KEY', '', recoveryText, '', `Vault: ${header.id}`, `Created: ${fmtDate(Date.now(), { day: 'numeric', month: 'long', year: 'numeric' })}`, '', 'Keep this somewhere safe and offline.', ''].join('\n');
  openDialog({
    title: 'Your new recovery key', dismissable: false,
    body: [
      h('p', null, 'Store it somewhere safe and offline. It’s the only way back in if you forget your password.'),
      h('div', { class: 'rkey' }, ...groups.map((g) => h('span', null, g))),
      h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap' },
        h('button', { class: 'btn', type: 'button', html: `${icon('download')}<span>Download</span>`, onclick: () => saveBlob(new Blob([text], { type: 'text/plain' }), 'Nutcracker recovery key.txt') }),
        h('button', { class: 'btn', type: 'button', html: `${icon('copy')}<span>Copy</span>`, onclick: () => copy(recoveryText, 'Recovery key copied.') })),
    ],
    actions: [{ label: 'I’ve saved it', primary: true }],
  });
}

export function linkGoogle(app, onDone) {
  const g = app.ctx.google;
  if (!g.configured) { toast('Add your Google client ID to config.js first (docs/SETUP.md).', { tone: 'bad' }); return; }
  const pending = g.signIn({ prompt: 'select_account' }); // inside the click
  pending.then(async () => {
    const prof = await g.profile();
    if (!(await g.isAllowed(prof.email))) { g.signOut(); throw new Error('That isn’t the Google account this vault is set up for.'); }
    const secret = randomBytes(32);
    const header = await withGoogle(app.v.header, app.v.vmk, app.v.keys, secret);
    await g.write(unlockFileName(header.id), JSON.stringify({ v: 1, vault: header.id, secret: b64(secret), created: Date.now() }));
    await g.write(headerFileName(header.id), JSON.stringify(header));
    await app.v.saveHeader(header);
    toast(`Linked to ${prof.email}. You can now unlock with Google.`);
    onDone?.();
  }).catch((e) => toast(e.message, { tone: 'bad' }));
}

export async function unlinkGoogle(app, onDone) {
  if (!(await confirmDialog({ title: 'Turn off Google sign-in?', message: 'Only your password and recovery key will open the vault. The unlock key in your Google Drive is deleted too, if Google is signed in here.', confirm: 'Turn off', danger: true }))) return;
  const g = app.ctx.google;
  if (g.accessToken()) { await g.remove(unlockFileName(app.v.id)).catch(() => {}); }
  await app.v.saveHeader(await withGoogle(app.v.header, app.v.vmk, app.v.keys, null));
  toast('Google sign-in is off.');
  onDone?.();
}

/* ---------- Storage ---------- */

export function addStorageDialog(app, onDone) {
  let kind = 'gdrive';
  let form = storageForm(kind, app.ctx);
  const host = h('div', null, form.el);
  const asMirror = h('input', { type: 'checkbox', checked: !app.v.mirror });
  const err = h('p', { class: 'status-line bad', role: 'alert' });
  openDialog({
    title: 'Add storage', wide: true,
    body: [
      h('p', null, 'Add a second provider to keep backup copies with another company, or extra space for later.'),
      kindPicker(kind, (k) => { kind = k; form = storageForm(k, app.ctx); host.replaceChildren(form.el); err.textContent = ''; }, { kinds: ['gdrive', 's3', 'telegram', 'local'], recommend: 'gdrive' }),
      h('div', { class: 'card', style: 'padding:20px' }, host),
      h('label', { class: 'check' }, asMirror, h('span', null, 'Use it for backup copies of my starred files')),
      err,
    ],
    actions: [{ label: 'Cancel', ghost: true }, { label: 'Add storage', primary: true, onClick: async ({ button }) => {
      err.textContent = '';
      button.textContent = 'Checking…';
      try {
        const cfg = await form.getConfig();
        const boot = structuredClone(app.v.boot);
        boot.backends = boot.backends.filter((b) => b.id !== cfg.id).concat(cfg);
        if (asMirror.checked && cfg.id !== boot.primary) { boot.mirror = cfg.id; boot.mirrorPolicy = boot.mirrorPolicy && boot.mirrorPolicy !== 'off' ? boot.mirrorPolicy : 'starred'; }
        await app.v.updateBoot(boot);
        toast(`${cfg.label} added.`);
        app.t.syncMirror().catch(() => {});
        onDone?.();
        return true;
      } catch (e) { err.textContent = e.message; button.textContent = 'Add storage'; return false; }
    } }],
  });
}

export function editStorageDialog(app, cfg, onDone) {
  const form = storageForm(cfg.kind, app.ctx, cfg);
  const err = h('p', { class: 'status-line bad', role: 'alert' });
  openDialog({
    title: `${KINDS[cfg.kind]?.name || 'Storage'} settings`, wide: true,
    body: [h('div', { class: 'card', style: 'padding:20px' }, form.el), err],
    actions: [{ label: 'Cancel', ghost: true }, { label: 'Save', primary: true, onClick: async ({ button }) => {
      err.textContent = '';
      button.textContent = 'Checking…';
      try {
        const next = await form.getConfig();
        const boot = structuredClone(app.v.boot);
        boot.backends = boot.backends.map((b) => (b.id === cfg.id ? { ...next, id: cfg.id } : b));
        await app.v.updateBoot(boot);
        toast('Saved.');
        onDone?.();
        return true;
      } catch (e) { err.textContent = e.message; button.textContent = 'Save'; return false; }
    } }],
  });
}

export async function removeStorage(app, cfg, onDone) {
  const v = app.v;
  if (cfg.id === v.boot.primary) { toast('That’s your main storage — make another one the main storage first.', { tone: 'bad' }); return; }
  const only = v.allFiles().filter((f) => !f.purged && (f.chunks || []).some((c) => c[cfg.id] && Object.keys(c).length === 1));
  if (only.length) { toast(`${only.length} files exist only there. Copy them elsewhere before removing it.`, { tone: 'bad', duration: 7000 }); return; }
  if (!(await confirmDialog({ title: `Remove ${cfg.label}?`, message: 'Nutcracker stops using it. Backup copies already there are left in place; you can delete them from the provider yourself.', confirm: 'Remove', danger: true }))) return;
  const boot = structuredClone(v.boot);
  boot.backends = boot.backends.filter((b) => b.id !== cfg.id);
  if (boot.mirror === cfg.id) { boot.mirror = null; boot.mirrorPolicy = 'off'; }
  for (const f of v.allFiles()) for (const c of f.chunks || []) delete c[cfg.id];
  await v.updateBoot(boot);
  v.changed();
  onDone?.();
}

/* ---------- Keep-alive ---------- */

export function checkinHelp(app) {
  const tg = app.v.boot.backends.find((b) => b.kind === 'telegram');
  const secretRow = (name, value, hidden) => h('div', { style: 'display:grid;grid-template-columns:150px minmax(0,1fr) auto;gap:10px;align-items:center' },
    h('code', { class: 'mono', style: 'font-size:12.5px' }, name),
    h('span', { class: 'mono faint', style: 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12.5px' }, hidden ? `${value.slice(0, 10)}••••••••` : value),
    h('button', { class: 'btn btn-sm', type: 'button', onclick: () => copy(value, `${name} copied.`) }, 'Copy'));
  openDialog({
    title: 'Automatic check-in', wide: true,
    body: [
      h('p', null, 'Telegram deletes accounts that stay offline for the period you choose (up to 12 months). A tiny job on GitHub’s free servers signs in as you once a month, checks that your vault is reachable, and emails you if anything looks wrong.'),
      h('ol', { class: 'steps-list' },
        h('li', null, h('div', null, 'Get your API ID and hash at ', h('a', { class: 'link', href: 'https://my.telegram.org', target: '_blank', rel: 'noopener' }, 'my.telegram.org'), ' → API development tools.')),
        h('li', null, h('div', null, 'On your Mac, run ', h('code', null, 'python3 keepalive/make_session.py'), ' and sign in. Copy the session string it prints.')),
        h('li', null, h('div', null, 'Create a ', h('b', null, 'private'), ' GitHub repository and upload everything in the ', h('code', null, 'keepalive'), ' folder.')),
        h('li', null, h('div', null, 'Add these as repository secrets (Settings → Secrets and variables → Actions), plus ', h('code', null, 'TG_API_ID'), ', ', h('code', null, 'TG_API_HASH'), ' and ', h('code', null, 'TG_SESSION'), ':'))),
      tg ? h('div', { class: 'card', style: 'padding:14px 16px;display:grid;gap:10px' }, secretRow('TG_BOT_TOKEN', tg.bots[0], true), secretRow('TG_CHAT_ID', tg.chat, false)) : null,
      h('p', { class: 'muted', style: 'font-size:13.5px' }, 'Then open Actions → Telegram check-in → Run workflow. Full instructions are in keepalive/README.md. Your dashboard shows the last check-in once it has run.'),
    ],
    actions: [{ label: 'Done', primary: true }],
  });
}

export function downloadReminder() {
  const pad = (n) => String(n).padStart(2, '0');
  const start = new Date(Date.now() + 182 * 86400e3);
  const day = `${start.getFullYear()}${pad(start.getMonth() + 1)}${pad(start.getDate())}`;
  const stamp = new Date().toISOString().replace(/[-:]|\.\d{3}/g, '');
  const ics = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Nutcracker//Check-in//EN', 'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT', `UID:${uid(10)}@nutcracker`, `DTSTAMP:${stamp}`, `DTSTART;VALUE=DATE:${day}`,
    'RRULE:FREQ=MONTHLY;INTERVAL=6', 'SUMMARY:Nutcracker check-in',
    'DESCRIPTION:Open Telegram once and unlock your Nutcracker vault. Two minutes\\, twice a year\\, keeps every account active.',
    'BEGIN:VALARM', 'TRIGGER:PT10H', 'ACTION:DISPLAY', 'DESCRIPTION:Nutcracker check-in', 'END:VALARM',
    'END:VEVENT', 'END:VCALENDAR', '',
  ].join('\r\n');
  saveBlob(new Blob([ics], { type: 'text/calendar' }), 'Nutcracker check-in.ics');
  toast('Open the downloaded file to add the reminder to your calendar.');
}

export function downloadVaultFile(app) {
  saveBlob(new Blob([serializeHeader(app.v.header)], { type: 'application/json' }), 'vault.json');
}

export { formatBytes, GOOGLE_G };
