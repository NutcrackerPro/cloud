// Home — the page you land on after unlocking.
import { artSrc, lookSwitch } from '../../ui/look.js';
import { h, formatBytes, relTime, fmtNum, fmtDate, kindOf } from '../../lib/util.js';
import { icon } from '../../ui/icons.js';
import { toast } from '../../ui/components.js';
import { serializeHeader } from '../../crypto/header.js';
import { saveBlob } from '../../vault/transfer.js';

export const STORE_ICON = { telegram: 'telegram', gdrive: 'drive', s3: 'bucket', local: 'harddrive' };
const POLICY = { all: 'everything', starred: 'starred files', photos: 'photos & videos', off: 'off' };

const stat = (label, value, sub, ic) => h('div', { class: 'stat' },
  h('span', { html: icon(ic, 'duo') }), h('span', { class: 'label' }, label), h('b', null, value), h('small', null, sub));

const item = (ok, title, sub, action) => h('li', null,
  h('span', { html: icon(ok === true ? 'check-circle' : ok === false ? 'warning-circle' : 'info', ok === true ? 'yes' : ok === false ? 'no' : 'faint') }),
  h('div', null, h('b', null, title), h('small', null, sub), action || null));

export function signInStore(app, st) {
  const pending = app.ctx.google.signIn({ prompt: '' }); // inside the click
  pending.then(async () => { await st.connect(); await app.v.load(); app.render(); })
    .catch((e) => toast(e.message, { tone: 'bad' }));
}

export function banners(app) {
  const v = app.v;
  const out = [];
  for (const st of v.stores.values()) {
    if (st.state === 'needs-auth') {
      out.push(h('div', { class: 'banner' }, h('span', { html: icon('warning') }),
        h('span', null, `${st.label} needs you to sign in again before it can ${st === v.primary ? 'store new files' : 'hold backup copies'}.`),
        h('button', { class: 'btn btn-sm', type: 'button', onclick: () => signInStore(app, st) }, 'Sign in')));
    } else if (st.state === 'error') {
      out.push(h('div', { class: 'banner bad' }, h('span', { html: icon('warning') }),
        h('span', null, `${st.label} can’t be reached: ${st.message || 'unknown error'}`),
        h('button', { class: 'btn btn-sm', type: 'button', onclick: async () => { await st.connect().catch(() => {}); if (st.ready) await v.load(); app.render(); } }, 'Try again')));
    }
  }
  if (v.saveError && v.dirty) {
    out.push(h('div', { class: 'banner bad' }, h('span', { html: icon('warning') }),
      h('span', null, `Recent changes are waiting on this device: ${v.saveError.message}`),
      h('button', { class: 'btn btn-sm', type: 'button', onclick: () => v.save({ force: true }).then(() => app.render()).catch((e) => toast(e.message, { tone: 'bad' })) }, 'Retry')));
  }
  const pub = app.ctx.published;
  if (pub && pub.id === v.id && pub.rev < v.header.rev) {
    out.push(h('div', { class: 'banner' }, h('span', { html: icon('info') }),
      h('span', null, 'The vault.json published on your site is older than your current settings. Replace it with the new one.'),
      h('button', { class: 'btn btn-sm', type: 'button', onclick: () => saveBlob(new Blob([serializeHeader(v.header)], { type: 'application/json' }), 'vault.json') }, 'Download')));
  }
  const s = v.stats();
  if (v.mirror?.ready && s.unmirrored) {
    out.push(h('div', { class: 'banner' }, h('span', { html: icon('copy') }),
      h('span', null, `${fmtNum(s.unmirrored)} ${s.unmirrored === 1 ? 'file is' : 'files are'} waiting for a backup copy in ${v.mirror.label}.`),
      h('button', { class: 'btn btn-sm', type: 'button', onclick: () => app.t.syncMirror() }, 'Back up now')));
  }
  return out;
}

export function renderHome(app) {
  const v = app.v;
  const s = v.stats();
  const set = v.settings;
  const hr = new Date().getHours();
  const g = hr < 5 ? 'Good night' : hr < 12 ? 'Good morning' : hr < 18 ? 'Good afternoon' : 'Good evening';
  const root = h('div', { class: 'home' });

  root.append(h('section', { class: 'hello' }, h('div', null,
    h('span', { class: 'label gold' }, fmtDate(Date.now(), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })),
    h('h1', null, set.ownerName ? `${g}, ${set.ownerName}.` : `${g}.`),
    h('p', { class: 'lead' }, s.files
      ? `${fmtNum(s.files)} ${s.files === 1 ? 'file' : 'files'} · ${formatBytes(s.bytes)}, sealed and stored.`
      : 'Nothing stored yet. Drop in your first photos.'))));

  root.append(...banners(app));

  root.append(h('div', { class: 'stats' },
    stat('Stored', formatBytes(s.bytes), v.primary?.capacity === Infinity ? 'No storage limit' : 'On your free tier', 'database'),
    stat('Photos & videos', fmtNum(s.photos + s.videos), `${fmtNum(s.photos)} photos · ${fmtNum(s.videos)} videos`, 'photos'),
    stat('Files', fmtNum(s.files), s.starred ? `${fmtNum(s.starred)} starred` : 'Every one encrypted', 'file'),
    stat('Last upload', s.lastUpload ? relTime(s.lastUpload) : '—', s.lastUpload ? fmtDate(s.lastUpload) : 'Nothing yet', 'clock')));

  root.append(h('div', { class: 'home-grid' },
    h('div', { class: 'home-col' }, dropCard(app), recentPanel(app)),
    h('div', { class: 'home-col' }, storagePanel(app, s), aliveePanel(app), securityPanel(app))),
    h('div', { class: 'home-look' }, lookSwitch()));
  return root;
}

function dropCard(app) {
  const card = h('section', { class: 'drop', 'data-drop-folder': '' },
    h('img', { src: artSrc(), 'data-art': '', alt: '' }),
    h('div', null,
      h('span', { class: 'label' }, 'Upload'),
      h('h2', null, 'Drop anything here.'),
      h('p', null, 'Photos, videos, documents — any size. Each one is sealed on this device before it leaves.')),
    h('div', { class: 'row' },
      h('button', { class: 'btn btn-primary', type: 'button', html: `${icon('upload')}<span>Choose files</span>`, onclick: () => app.inputs.files.click() }),
      h('button', { class: 'btn', type: 'button', html: `${icon('folder')}<span>A folder</span>`, onclick: () => app.inputs.folder.click() }),
      h('button', { class: 'btn', type: 'button', html: `${icon('photos')}<span>Photos &amp; videos</span>`, onclick: () => app.inputs.media.click() })));
  card.addEventListener('dragenter', () => card.classList.add('over'));
  card.addEventListener('dragleave', (e) => { if (!card.contains(e.relatedTarget)) card.classList.remove('over'); });
  card.addEventListener('drop', () => card.classList.remove('over'));
  return card;
}

// Recently added stays covered until you tap it, and covers itself again when you leave.
function recentPanel(app, unveil = false) {
  const recent = app.v.liveFiles().sort((a, b) => (b.created || 0) - (a.created || 0)).slice(0, 12);
  const links = h('div', { class: 'panel-links' });
  const panel = h('section', { class: 'panel' }, h('div', { class: 'panel-head' }, h('h3', null, 'Recently added'), links));
  const swap = (shown) => {
    app.recentShown = shown;
    if (panel.isConnected) panel.replaceWith(recentPanel(app, shown)); else app.render();
  };
  if (app.recentShown && recent.length) links.append(h('button', { class: 'plain', type: 'button', html: `${icon('eye-off', 'i-sm')}<span>Hide</span>`, onclick: () => swap(false) }));
  links.append(h('a', { href: '#/files' }, 'All files'));
  if (!recent.length) {
    panel.append(h('p', { class: 'muted', style: 'font-size:13.5px' }, 'New uploads appear here the moment they’re sealed.'));
    return panel;
  }
  if (!app.recentShown) {
    // Nothing from the uploads is put on the page (or downloaded) until the cover is tapped.
    const cover = h('button', { class: 'recent-cover', type: 'button', onclick: () => { cover.classList.add('opening'); setTimeout(() => swap(true), 280); } },
      h('span', { class: 'recent-cover-ico', html: icon('eye', 'duo') }),
      h('strong', null, 'Tap to show'),
      h('small', null, `Your ${recent.length === 1 ? 'latest upload is' : `${recent.length} latest uploads are`} covered`));
    panel.append(cover);
    return panel;
  }
  const media = recent.filter((f) => ['image', 'video'].includes(kindOf(f.type, f.name)));
  panel.append(h('div', { class: `recent${unveil ? ' unveil' : ''}` }, ...recent.map((f, i) => {
    const tile = app.tile(f, () => app.open(f, media));
    tile.style.setProperty('--i', i);
    return tile;
  })));
  return panel;
}

function storagePanel(app, s) {
  const v = app.v;
  const panel = h('section', { class: 'panel' }, h('div', { class: 'panel-head' }, h('h3', null, 'Storage'), h('a', { href: '#/settings/storage' }, 'Manage')));
  for (const st of v.stores.values()) {
    const role = st === v.primary ? 'main' : st === v.mirror ? 'backup copy' : 'connected';
    const used = s.perStore[st.id] || 0;
    const cap = st.capacity;
    const state = st.state === 'ready' ? h('span', { class: 'pill ok' }, h('span', { class: 'dot' }), 'Online')
      : st.state === 'needs-auth' ? h('button', { class: 'btn btn-sm', type: 'button', onclick: () => signInStore(app, st) }, 'Sign in')
        : h('span', { class: 'pill bad', title: st.message || '' }, 'Offline');
    const sub = cap === Infinity ? `${formatBytes(used)} used · no limit` : cap ? `${formatBytes(used)} of ${formatBytes(cap)}` : `${formatBytes(used)} used`;
    panel.append(h('div', { class: 'store-row' },
      h('span', { class: 'store-ico', html: icon(STORE_ICON[st.kind] || 'cloud', 'duo') }),
      h('div', { style: 'min-width:0' },
        h('strong', null, st.label, h('span', { class: 'faint', style: 'font-weight:400' }, ` · ${role}`)),
        h('small', null, sub),
        cap && cap !== Infinity ? h('div', { class: 'bar gold' }, h('i', { style: `width:${Math.min(100, (used / cap) * 100).toFixed(1)}%` })) : null),
      state));
  }
  return panel;
}

function aliveePanel(app) {
  const v = app.v;
  const tg = [...v.stores.values()].find((st) => st.kind === 'telegram');
  const list = h('ul', { class: 'checklist' });
  if (tg) {
    const last = tg.lastCheckIn;
    const fresh = last && Date.now() - last < 45 * 86400e3;
    list.append(item(Boolean(fresh), 'Automatic Telegram check-in',
      last ? `Last ran ${relTime(last)}. It keeps your Telegram account from expiring.` : 'Not running yet. Without it, Telegram deletes accounts that stay offline for 12 months.',
      fresh ? null : h('button', { class: 'btn btn-sm', type: 'button', onclick: async () => (await import('../dialogs.js')).checkinHelp(app) }, 'Set it up')));
  }
  list.append(item(true, 'Opened this vault', relTime(v.settings.lastOpened || Date.now())));
  list.append(item(null, 'Twice-yearly reminder', 'A calendar event to open Telegram and this vault, so nothing ever lapses.',
    h('button', { class: 'btn btn-sm', type: 'button', html: `${icon('calendar')}<span>Add to calendar</span>`, onclick: async () => (await import('../dialogs.js')).downloadReminder() })));
  list.append(item(null, 'Offline copy', 'Export everything to a drive at home — the safest place for photos you can’t lose.',
    h('button', { class: 'btn btn-sm', type: 'button', html: `${icon('harddrive')}<span>Export…</span>`, onclick: async () => (await import('../export.js')).exportDialog(app) })));
  return h('section', { class: 'panel' }, h('div', { class: 'panel-head' }, h('h3', null, 'Keep it alive')), list);
}

function securityPanel(app) {
  const v = app.v;
  const list = h('ul', { class: 'checklist' },
    item(true, 'Encrypted on this device', 'AES-256-GCM · Argon2id · a new key for every file'),
    item(Boolean(v.header.slots.recovery), 'Recovery key', 'Your way back in if you ever forget the password.'),
    item(v.header.slots.google ? true : null, 'Google sign-in', v.header.slots.google ? 'On — Google can open this vault too.' : 'Off — only your password and recovery key can.'),
    item(v.mirror ? true : false, 'Backup copy', v.mirror ? `${v.mirror.label} keeps a second copy of ${POLICY[v.mirrorPolicy]}.` : 'Off — add Google Drive, R2 or B2 in Settings → Storage.'),
    item(true, 'This device', app.trusted ? `Stays unlocked until ${fmtDate(app.trusted.expires)}` : Number(v.settings.autoLock) ? `Locks itself after ${v.settings.autoLock} minutes idle` : 'Auto-lock is off'));
  return h('section', { class: 'panel' }, h('div', { class: 'panel-head' }, h('h3', null, 'Security'), h('a', { href: '#/settings/security' }, 'Settings')), list);
}
