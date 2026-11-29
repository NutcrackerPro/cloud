// Settings — appearance, security, storage, devices, data.
import { h, store, formatBytes, fmtDate, relTime, formatSpeed } from '../../lib/util.js';
import { icon, GOOGLE_G } from '../../ui/icons.js';
import { toast, confirmDialog } from '../../ui/components.js';
import { lookSwitch } from '../../ui/look.js';
import { THEMES, ACCENTS, applyTheme, saveLocalTheme } from '../../ui/theme.js';
import { setCursorEnabled } from '../../ui/cursor.js';
import { music } from '../../ui/music.js';
import { trustDevice, forgetDevice, trustInfo } from '../../vault/device.js';
import { idbClear } from '../../lib/idb.js';
import { KINDS } from '../../storage/index.js';
import { STORE_ICON, signInStore } from './home.js';

const SECTIONS = [
  ['appearance', 'Appearance', 'palette'],
  ['security', 'Security', 'shield'],
  ['storage', 'Storage', 'database'],
  ['devices', 'Devices', 'device'],
  ['data', 'Data & backup', 'harddrive'],
];
const POLICIES = [['starred', 'Starred files'], ['photos', 'Photos & videos'], ['all', 'Everything (until it’s full)'], ['off', 'Off']];

const row = (title, sub, ...acts) => h('div', { class: 'set-row' }, h('div', null, h('strong', null, title), sub ? h('small', null, sub) : null), h('div', { class: 'acts' }, ...acts));
const btn = (label, onClick, cls = '', ic) => h('button', { class: `btn btn-sm ${cls}`, type: 'button', html: ic ? `${icon(ic)}<span>${label}</span>` : undefined, onclick: onClick }, ic ? null : label);
const toggle = (checked, onChange, label) => { const input = h('input', { type: 'checkbox', checked, 'aria-label': label }); input.addEventListener('change', () => onChange(input.checked)); return h('label', { class: 'switch' }, input); };
const select = (options, value, onChange, label) => {
  const s = h('select', { class: 'select', style: 'width:auto;min-width:170px;height:38px', 'aria-label': label }, ...options.map(([v, t]) => h('option', { value: v, selected: String(v) === String(value) }, t)));
  s.addEventListener('change', () => onChange(s.value));
  return s;
};
const dlg = async () => import('../dialogs.js');

export function renderSettings(app, section) {
  const root = h('div');
  root.append(h('div', { class: 'view-head' }, h('div', null, h('p', { class: 'sub' }, 'Synced to every device, encrypted'), h('h1', null, 'Settings'))));
  const nav = h('nav', { class: 'set-nav', 'aria-label': 'Settings sections' }, ...SECTIONS.map(([id, label, ic]) => h('a', {
    href: `#/settings/${id}`, 'aria-current': String((section || 'appearance') === id), html: `${icon(ic, 'duo')}<span>${label}</span>`,
  })));
  const body = h('div', null, appearance(app), security(app), storage(app), devices(app), data(app));
  root.append(h('div', { class: 'settings' }, nav, body));
  if (section) requestAnimationFrame(() => { const el = body.querySelector(`#set-${section}`); if (el) scrollTo({ top: el.getBoundingClientRect().top + scrollY - 84 }); });
  return root;
}

function sectionEl(id, title, intro, ...cards) {
  return h('section', { class: 'set-sec', id: `set-${id}` }, h('h2', null, title), intro ? h('p', null, intro) : null, ...cards);
}

/* ---------- Appearance ---------- */
function appearance(app) {
  const v = app.v;
  const s = v.settings;
  const save = (patch) => {
    v.setSettings(patch);
    const next = v.settings;
    window.__nkPrefs = next;
    applyTheme(next);
    saveLocalTheme(next);
    store.set('nk.profile', { name: next.ownerName || '' });
    app.render();
  };
  const themes = h('div', { class: 'themes' }, ...Object.entries(THEMES).map(([id, t]) => h('button', {
    type: 'button', class: 'theme-card', 'aria-pressed': String(s.theme === id && !s.followSystem),
    style: `--p-bg:${t.bg};--p-bg2:${t.bg2};--p-ink:${t.ink};--p-accent:${t.accent}`,
    onclick: () => save({ theme: id, followSystem: false }),
  }, h('div', { class: 'theme-prev' }, h('div', { class: 's' }, h('i'), h('i'), h('i')), h('div', { class: 'c' }, h('b', null, 'Aa'), h('i'), h('i'), h('em'))),
  h('span', null, t.name, h('small', null, t.mode)))));

  const swatches = h('div', { class: 'swatches' },
    h('button', { type: 'button', class: 'swatch none', title: 'Theme default', 'aria-pressed': String(!s.accent), onclick: () => save({ accent: null }) }, 'A'),
    ...ACCENTS.map((c) => h('button', { type: 'button', class: 'swatch', title: c, style: `background:${c}`, 'aria-pressed': String(s.accent === c), onclick: () => save({ accent: c }) })),
    h('label', { class: 'swatch custom', title: 'Any colour' }, (() => { const i = h('input', { type: 'color', value: s.accent || '#c9a86a' }); i.addEventListener('change', () => save({ accent: i.value })); return i; })()));

  const name = h('input', { class: 'input', value: s.ownerName || '', placeholder: 'Your name (optional)', style: 'max-width:260px;height:38px' });
  name.addEventListener('change', () => save({ ownerName: name.value.trim().slice(0, 40) }));

  const darkSel = select(Object.entries(THEMES).filter(([, t]) => t.mode === 'dark').map(([id, t]) => [id, t.name]), s.darkTheme || 'vault', (val) => save({ darkTheme: val }), 'Dark theme');
  const lightSel = select(Object.entries(THEMES).filter(([, t]) => t.mode === 'light').map(([id, t]) => [id, t.name]), s.lightTheme || 'ivory', (val) => save({ lightTheme: val }), 'Light theme');

  return sectionEl('appearance', 'Appearance', 'Make it yours. These follow you to every device you unlock.',
    h('div', { class: 'set-card' }, themes),
    h('div', { class: 'set-card', style: 'margin-top:14px' },
      row('Accent colour', 'Buttons, highlights and focus rings.', swatches),
      row('Match my device', 'Switch between a light and a dark theme with your system setting.', toggle(Boolean(s.followSystem), (on) => save({ followSystem: on }), 'Match my device')),
      s.followSystem ? row('Light and dark themes', 'Used when your device is in light or dark mode.', lightSel, darkSel) : null,
      row('Density', 'Compact fits more on screen.', h('div', { class: 'segmented' },
        h('button', { type: 'button', 'aria-pressed': String(s.density !== 'compact'), onclick: () => save({ density: 'comfortable' }) }, 'Comfortable'),
        h('button', { type: 'button', 'aria-pressed': String(s.density === 'compact'), onclick: () => save({ density: 'compact' }) }, 'Compact'))),
      row('Look', 'Artwork on the front door and home page. This device only.', lookSwitch()),
      row('Greeting name', 'Shown on your login panel and home page.', name),
      row('Custom cursor', 'The ring and dot that follow your mouse. This device only.', toggle(store.get('nk.cursor', true) !== false, (on) => { setCursorEnabled(on); toast(on ? 'Cursor on.' : 'Cursor off.'); }, 'Custom cursor')),
      row('Music', `“${music.title}” on the front door and in the vault. This device only.`, toggle(music.wanted, (on) => { if (on) music.play(); else music.pause(); }, 'Music'))));
}

/* ---------- Security ---------- */
function security(app) {
  const v = app.v;
  const g = app.ctx.google;
  const googleOn = Boolean(v.header.slots.google);
  const trustedRow = h('div', { class: 'set-row' }, h('div', null, h('strong', null, 'Keep this device unlocked'), h('small', null, 'Opens without a password for 30 days. Only for a device that’s yours alone.')), h('div', { class: 'acts' }));
  const trustActs = trustedRow.querySelector('.acts');
  trustInfo(v.id).then((info) => {
    trustActs.append(toggle(Boolean(info), async (on) => {
      if (on) { await trustDevice(v.id, v.vmk, 30); app.trusted = await trustInfo(v.id); toast('This device stays unlocked for 30 days.'); }
      else { await forgetDevice(v.id); app.trusted = null; toast('This device will ask for your password again.'); }
      app.renderSide();
    }, 'Keep this device unlocked'));
  });
  return sectionEl('security', 'Security', 'Your password never leaves this device. Changing it re-wraps your vault key — no files need re-uploading.',
    h('div', { class: 'set-card' },
      row(v.header.login === 'username' ? 'Username & password' : 'Password', `Argon2id · ${Math.round((v.header.kdf?.m || 65536) / 1024)} MiB · ${v.header.kdf?.t || 3} passes.`, btn('Change password', async () => (await dlg()).changePasswordDialog(app), '', 'key')),
      row('Recovery key', 'The only other way in if you forget your password.', btn('Make a new key', async () => (await dlg()).newRecoveryDialog(app))),
      row('Sign in with Google', googleOn ? 'On — your Google account can open this vault.' : g.configured ? 'Off. Turn on to unlock with one tap via your Google account.' : 'Needs a Google client ID in config.js first (docs/SETUP.md).',
        googleOn ? btn('Turn off', async () => (await dlg()).unlinkGoogle(app, () => app.render()), 'btn-danger')
          : (() => { const b = h('button', { class: 'btn btn-sm', type: 'button', disabled: !g.configured, html: `${GOOGLE_G}<span>Link Google</span>` }); b.addEventListener('click', () => { import('../dialogs.js').then((m) => m.linkGoogle(app, () => app.render())); }); return b; })()),
      row('Auto-lock', 'Locks the vault after this long without activity (never while files are moving).', select([[5, '5 minutes'], [15, '15 minutes'], [30, '30 minutes'], [60, '1 hour'], [0, 'Never']], v.settings.autoLock ?? 15, (val) => { v.setSettings({ autoLock: Number(val) }); app.renderSide(); }, 'Auto-lock')),
      trustedRow,
      row('Lock now', 'Closes the vault on this device and forgets the keys in memory.', btn('Lock', () => app.lock({ manual: true }), '', 'lock'))));
}

/* ---------- Storage ---------- */
function storage(app) {
  const v = app.v;
  const st = v.stats();
  const card = h('div', { class: 'set-card' });
  for (const cfg of v.boot.backends) {
    const s = v.stores.get(cfg.id);
    const used = st.perStore[cfg.id] || 0;
    const cap = s?.capacity;
    const role = cfg.id === v.boot.primary ? 'Main storage' : cfg.id === v.boot.mirror ? 'Backup copies' : 'Connected';
    const state = !s ? 'Unknown' : s.state === 'ready' ? 'Online' : s.state === 'needs-auth' ? 'Needs sign-in' : s.state === 'error' ? `Offline — ${s.message}` : 'Connecting';
    const speed = s?.speed('down') ? ` · ~${formatSpeed(s.speed('down'))} down` : '';
    const lanes = cfg.kind === 'telegram' ? ` · ${cfg.bots.length} ${cfg.bots.length === 1 ? 'bot' : 'bots'}` : '';
    const acts = [];
    if (s?.state === 'needs-auth') acts.push(btn('Sign in', () => signInStore(app, s)));
    if (s?.state === 'error') acts.push(btn('Retry', async () => { await s.connect().catch(() => {}); if (s.ready) await v.load(); app.render(); }));
    acts.push(btn('Edit', async () => (await dlg()).editStorageDialog(app, cfg, () => app.render())));
    if (cfg.id !== v.boot.primary) acts.push(btn('Remove', async () => (await dlg()).removeStorage(app, cfg, () => app.render()), 'btn-danger'));
    card.append(h('div', { class: 'set-row' },
      h('div', { style: 'display:flex;gap:14px;align-items:center;min-width:0' },
        h('span', { class: 'store-ico', html: icon(STORE_ICON[cfg.kind] || 'cloud', 'duo') }),
        h('div', { style: 'min-width:0' }, h('strong', null, `${cfg.label} · ${role}`), h('small', null, `${state} · ${formatBytes(used)} used${cap === Infinity ? ' · no limit' : cap ? ` of ${formatBytes(cap)}` : ''}${lanes}${speed}`))),
      h('div', { class: 'acts' }, ...acts)));
  }
  card.append(row('Add storage', 'Google Drive, Cloudflare R2, Backblaze B2 or another Telegram channel.', btn('Add storage', async () => (await dlg()).addStorageDialog(app, () => app.render()), 'btn-primary', 'plus')));

  const others = v.boot.backends.filter((b) => b.id !== v.boot.primary);
  const mirrorSel = select([['', 'None'], ...others.map((b) => [b.id, b.label])], v.boot.mirror || '', async (val) => {
    const boot = structuredClone(v.boot);
    boot.mirror = val || null;
    if (val && (!boot.mirrorPolicy || boot.mirrorPolicy === 'off')) boot.mirrorPolicy = 'starred';
    await v.updateBoot(boot);
    app.t.syncMirror().catch(() => {});
    app.render();
  }, 'Backup storage');
  const policySel = select(POLICIES, v.mirrorPolicy, async (val) => {
    const boot = structuredClone(v.boot);
    boot.mirrorPolicy = val;
    await v.updateBoot(boot);
    app.t.syncMirror().catch(() => {});
    app.render();
  }, 'What to back up');
  const backup = h('div', { class: 'set-card', style: 'margin-top:14px' },
    row('Backup copies', others.length ? 'A second copy with another company, so one outage can’t take your files.' : 'Add a second storage above to turn this on.', mirrorSel),
    v.mirror ? row('What gets a second copy', 'Free tiers are 10–15 GB, so starred files is a good default for big libraries.', policySel) : null,
    v.mirror ? row('Back up now', st.unmirrored ? `${st.unmirrored} files are waiting for a copy.` : 'Everything that should have a copy has one.', btn('Back up now', () => { app.t.syncMirror(); toast('Copying in the background.'); })) : null);
  return sectionEl('storage', 'Storage', 'Where your encrypted pieces live. Every provider only ever sees random bytes.', card, backup);
}

/* ---------- Devices ---------- */
function devices(app) {
  const nameIn = h('input', { class: 'input', value: app.v.device.name, style: 'max-width:240px;height:38px', 'aria-label': 'This device’s name' });
  nameIn.addEventListener('change', () => { const d = { ...app.v.device, name: nameIn.value.trim() || app.v.device.name }; store.set('nk.device', d); app.v.device = d; toast('Saved.'); });
  return sectionEl('devices', 'Devices', 'Open your vault on a new phone or computer in seconds.',
    h('div', { class: 'set-card' },
      row('Pair a device', 'Shows a QR code and link. Scan it on the new device, then enter your password.', btn('Show pairing code', async () => (await dlg()).pairDialog(app), 'btn-primary', 'qr')),
      row('This device', 'How it’s labelled on this device.', nameIn),
      row('Install as an app', 'iPhone: Share → Add to Home Screen. Android, Chrome or Edge: menu → Install app.', h('span', { class: 'pill gold' }, 'Works offline'))));
}

/* ---------- Data ---------- */
function data(app) {
  const v = app.v;
  const st = v.stats();
  return sectionEl('data', 'Data & backup', 'Copies, exports and housekeeping.',
    h('div', { class: 'set-card' },
      row('Offline copy', `Decrypt all ${st.files} files (${formatBytes(st.bytes)}) into a folder — ideally on an external drive.`, btn('Export…', async () => (await import('../export.js')).exportDialog(app), '', 'harddrive')),
      row('Check-in reminder', 'A calendar event every six months: open Telegram and this vault.', btn('Add to calendar', async () => (await dlg()).downloadReminder(), '', 'calendar')),
      row('Automatic Telegram check-in', (() => { const tg = [...v.stores.values()].find((s) => s.kind === 'telegram'); return tg?.lastCheckIn ? `Last ran ${relTime(tg.lastCheckIn)}.` : 'Not running yet — keeps your Telegram account from expiring.'; })(), btn('Set up', async () => (await dlg()).checkinHelp(app))),
      row('Vault file (vault.json)', 'Publish it next to index.html so any browser can open the vault with just your password. It’s encrypted.', btn('Download', async () => (await dlg()).downloadVaultFile(app), '', 'download')),
      row('Cached thumbnails', 'Encrypted previews kept on this device for speed.', btn('Clear', async () => { await idbClear('cache'); v.thumbs.clear(); app.tiles.clear(); toast('Cleared. Previews reload from storage as you browse.'); app.render(); })),
      row('Forget this vault here', 'Removes the vault file and keys from this browser. Your files stay safe in storage.', btn('Forget', async () => {
        if (!(await confirmDialog({ title: 'Forget the vault on this device?', message: 'You’ll need a pairing code, your published vault.json or Google sign-in to open it here again.', confirm: 'Forget', danger: true }))) return;
        await forgetDevice(v.id);
        store.del('nk.header');
        await idbClear('cache').catch(() => {});
        v.close();
        location.replace(location.pathname);
      }, 'btn-danger'))),
    h('p', { class: 'faint', style: 'margin-top:16px;font-size:12.5px' }, `Vault ${v.id.slice(0, 8)} · created ${fmtDate(v.header.created)} · settings revision ${v.header.rev} · ${KINDS[v.primary?.kind]?.name || ''} main storage`));
}
