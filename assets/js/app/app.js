// The unlocked vault: layout, routing, uploads, transfers tray, auto-lock and background sync.
import { h, $, store, formatBytes, formatSpeed, relTime, kindOf, fmtNum, formatDuration } from '../lib/util.js';
import { icon, fileIcon } from '../ui/icons.js';
import { toast, openMenu, confirmDialog } from '../ui/components.js';
import { applyTheme, saveLocalTheme } from '../ui/theme.js';
import { Transfers } from '../vault/transfer.js';
import { playDone } from '../ui/sfx.js';
import { music } from '../ui/music.js';
import { KeepAlive, backgroundCapable } from '../ui/keepalive.js';
import { scroller } from '../ui/smooth.js';
import { forgetDevice, trustInfo } from '../vault/device.js';
import { setAvatar } from '../front/landing.js';
import { lookSwitch } from '../ui/look.js';
import { forPhotos, shareFile, addToSave } from './save-photos.js';
import { renderHome } from './views/home.js';
import { renderPhotos } from './views/photos.js';
import { renderFiles } from './views/files.js';
import { renderTrash } from './views/trash.js';
import { renderSettings } from './views/settings.js';
import { renderAlbum, askAlbumForBatch, addSelectionToAlbum } from './views/albums.js';
import { openViewer } from './viewer.js';

export async function mountApp(vault, ctx) {
  const app = new App(vault, ctx);
  await app.mount();
  window.__nkApp = app; // handy for debugging in the console; holds no keys
  return app;
}

const NAV = [
  { id: 'home', label: 'Home', icon: 'home' },
  { id: 'photos', label: 'Photos', icon: 'photos' },
  { id: 'files', label: 'Files', icon: 'folder' },
  { id: 'starred', label: 'Starred', icon: 'star' },
  { id: 'trash', label: 'Trash', icon: 'trash' },
  { id: 'settings', label: 'Settings', icon: 'settings' },
];

function parseRoute() {
  const parts = location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
  if (parts[0] === 'album' && parts[1]) return { name: 'album', arg: parts[1] };
  const name = NAV.some((n) => n.id === parts[0]) ? parts[0] : 'home';
  return { name, arg: parts[1] || null };
}

class App {
  constructor(vault, ctx) {
    this.v = vault;
    this.ctx = ctx;
    this.t = new Transfers(vault);
    this.keepAlive = new KeepAlive(this.t);
    this.route = parseRoute();
    this.selection = new Set();
    this.selecting = false;
    this.query = '';
    this.tiles = new Map();
    this.prefs = store.get('nk.view', { photoSize: 'm', filesView: 'list', sort: 'name' });
    this.io = new IntersectionObserver((entries) => {
      for (const e of entries) if (e.isIntersecting) { this.io.unobserve(e.target); e.target._load?.(); }
    }, { rootMargin: '600px 0px' });
    this.renderTimer = null;
    this.lastActivity = Date.now();
  }

  /* ---------- lifecycle ---------- */

  async mount() {
    this.applyPrefs();
    this.v.setSettings({ lastOpened: Date.now() });
    this.buildShell();
    this.bind();
    this.render();
    this.renderSide();
    setTimeout(() => this.t.syncMirror().catch(() => {}), 4000);
  }

  applyPrefs() {
    const s = this.v.settings;
    window.__nkPrefs = s;
    applyTheme(s);
    saveLocalTheme(s);
    store.set('nk.profile', { name: s.ownerName || '' });
  }

  buildShell() {
    const root = $('#app');
    root.hidden = false;
    const avatar = (cls) => { const img = h('img', { class: `avatar ${cls || ''}`, alt: '' }); setAvatar(img, this.ctx.config.avatar); return img; };

    this.inputs = {
      files: h('input', { type: 'file', multiple: true, hidden: true }),
      folder: h('input', { type: 'file', multiple: true, webkitdirectory: true, hidden: true }),
      media: h('input', { type: 'file', multiple: true, accept: 'image/*,video/*', hidden: true }),
    };
    for (const inp of Object.values(this.inputs)) {
      inp.addEventListener('change', () => { if (inp.files?.length) this.upload([...inp.files]); inp.value = ''; });
    }

    this.navLinks = new Map();
    const nav = h('nav', { class: 'side-nav', 'aria-label': 'Vault' }, ...NAV.map((n) => {
      const a = h('a', { href: `#/${n.id}`, html: `${icon(n.icon, 'duo')}<span>${n.label}</span><span class="count"></span>` });
      this.navLinks.set(n.id, a);
      return a;
    }));
    this.sideTotal = h('div', { class: 'side-total' });
    this.sideStores = h('div', { class: 'side-group' });
    this.lockInfo = h('small');
    const side = h('aside', { class: 'side' },
      h('div', { class: 'side-brand' }, avatar(), h('div', null, h('span', { class: 'name' }, 'Nutcracker'), h('small', null, this.v.device.name))),
      h('button', { class: 'btn btn-primary side-up', type: 'button', html: `${icon('upload')}<span>Upload</span>`, onclick: (e) => this.uploadMenu(e.currentTarget) }),
      nav, this.sideTotal, this.sideStores,
      lookSwitch('side-look'),
      h('div', { class: 'side-foot' },
        h('div', { class: 'who' }, h('b', null, this.v.settings.ownerName || 'Your vault'), this.lockInfo),
        h('button', { class: 'btn btn-ghost btn-icon btn-sm', type: 'button', title: 'Lock now', 'aria-label': 'Lock now', html: icon('lock'), onclick: () => this.lock({ manual: true }) })));

    this.searchInput = h('input', { class: 'input', type: 'search', placeholder: 'Search your vault', 'aria-label': 'Search your vault', autocomplete: 'off' });
    this.searchInput.addEventListener('input', () => { this.query = this.searchInput.value.trim(); this.render(); });
    this.syncEl = h('span', { class: 'sync', title: 'Sync status' }, h('span', { class: 'dot' }), h('span', { class: 'label-text' }, 'Saved'));
    this.topbar = h('header', { class: 'topbar' },
      h('a', { class: 'm-brand', href: '#/home', 'aria-label': 'Home' }, avatar()),
      h('label', { class: 'search', html: icon('search') }, this.searchInput, h('kbd', null, '/')),
      h('div', { class: 'top-actions' }, this.syncEl, this.musicButton(),
        h('button', { class: 'btn btn-primary', type: 'button', html: `${icon('upload')}<span class="up-label">Upload</span>`, onclick: (e) => this.uploadMenu(e.currentTarget) }),
        h('button', { class: 'btn btn-ghost btn-icon m-only', type: 'button', 'aria-label': 'Lock now', html: icon('lock'), onclick: () => this.lock({ manual: true }) })));
    this.viewEl = h('div', { class: 'view', id: 'view' });
    this.tabbar = h('nav', { class: 'tabbar', 'aria-label': 'Vault' }, ...['home', 'photos', 'files', 'settings'].map((id) => {
      const n = NAV.find((x) => x.id === id);
      const a = h('a', { href: `#/${id}`, html: `${icon(n.icon)}<span>${n.label}</span>` });
      a.dataset.id = id;
      return a;
    }));
    this.trayEl = h('div', { class: 'tray', hidden: true });
    this.selbarEl = h('div', { class: 'selbar', hidden: true });
    root.replaceChildren(h('div', { class: 'app' }, side, h('div', { class: 'main' }, this.topbar, this.viewEl), this.tabbar), this.trayEl, this.selbarEl, ...Object.values(this.inputs));
  }

  musicButton() {
    const b = h('button', { class: 'btn btn-ghost btn-icon eq-btn', type: 'button', 'aria-label': 'Music', title: music.title, html: '<span class="eq" aria-hidden="true"><i></i><i></i><i></i><i></i></span>' });
    b.addEventListener('click', () => music.toggle());
    music.subscribe(() => b.setAttribute('aria-pressed', String(music.playing)));
    return b;
  }

  bind() {
    addEventListener('hashchange', () => {
      const r = parseRoute();
      const changed = r.name !== this.route.name || r.arg !== this.route.arg;
      this.route = r;
      if (changed) { this.recentShown = false; this.clearSelection(false); if (this.query) { this.query = ''; this.searchInput.value = ''; } scrollTo(0, 0); scroller.target = scroller.current = 0; }
      this.render();
    });
    this.v.on('change', () => { this.scheduleRender(); this.renderSync(); });
    this.v.on('stores', () => { this.renderSide(); this.scheduleRender(); });
    this.v.on('header', () => this.scheduleRender());
    this.v.on('saved', () => this.renderSync());
    this.v.on('save-error', () => this.renderSync());
    this.t.on('update', () => { this.renderTray(); this.renderSync(); });
    this.t.on('job', (job) => this.onJob(job));
    this.t.on('idle', () => { if (this.batchUploads) { playDone(); toast(`${this.batchUploads} ${this.batchUploads === 1 ? 'file' : 'files'} encrypted and stored.`); this.batchUploads = 0; } });

    addEventListener('scroll', () => this.topbar.classList.toggle('scrolled', scrollY > 4), { passive: true });

    // Drag & drop anywhere, paste from the clipboard.
    let depth = 0;
    let overlay = null;
    addEventListener('dragenter', (e) => {
      if (!e.dataTransfer?.types?.includes('Files')) return;
      e.preventDefault();
      if (depth++ === 0) {
        overlay = h('div', { class: 'dragover' }, h('div', null, h('h2', null, 'Drop to seal and store'), h('p', null, `Into ${this.currentFolderName()}. Encrypted before upload.`)));
        document.body.append(overlay);
      }
    });
    addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; overlay?.remove(); overlay = null; } });
    addEventListener('dragover', (e) => { if (e.dataTransfer?.types?.includes('Files')) e.preventDefault(); });
    addEventListener('drop', async (e) => {
      if (!e.dataTransfer?.types?.includes('Files')) return;
      e.preventDefault();
      depth = 0;
      overlay?.remove();
      overlay = null;
      const items = await filesFromDrop(e.dataTransfer);
      if (items.length) this.upload(items, { folder: e.target.closest?.('[data-drop-folder]')?.dataset.dropFolder || undefined });
    });
    addEventListener('paste', (e) => {
      if (e.target.closest?.('input, textarea')) return;
      const files = [...(e.clipboardData?.files || [])];
      if (files.length) this.upload(files);
    });

    addEventListener('keydown', (e) => {
      if (e.target.closest?.('input, textarea, [contenteditable], dialog')) return;
      if (e.key === '/') { e.preventDefault(); this.searchInput.focus(); }
      if (e.key === 'Escape' && this.selecting) this.clearSelection();
      if (e.key.toLowerCase() === 'u' && !e.metaKey && !e.ctrlKey) this.inputs.files.click();
    });

    // Auto-lock after inactivity (never while files are moving).
    for (const evt of ['pointerdown', 'keydown', 'wheel', 'touchstart']) addEventListener(evt, () => { this.lastActivity = Date.now(); }, { passive: true, capture: true });
    this.lockTimer = setInterval(() => this.checkIdle(), 15000);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        this.hiddenAt = Date.now();
        if (this.recentShown) { this.recentShown = false; if (this.route.name === 'home') this.scheduleRender(); }
        return;
      }
      this.checkIdle(this.hiddenAt);
      this.sync();
    });
    // Live sync: while the app is open, check every few seconds whether another device saved something.
    // It's one tiny request; the catalog itself only downloads when it actually changed.
    const loop = () => {
      clearTimeout(this.syncTimer);
      const idle = Date.now() - this.lastActivity > 120000;
      this.syncTimer = setTimeout(async () => { if (!document.hidden) await this.sync(); loop(); }, document.hidden ? 30000 : idle ? 15000 : 5000);
    };
    loop();
    addEventListener('beforeunload', (e) => {
      if (this.t.active.length || this.v.dirty || this.v.saving) { e.preventDefault(); e.returnValue = ''; }
    });
    trustInfo(this.v.id).then((t) => { this.trusted = t; this.renderSide(); });
  }

  async sync() {
    if (this.syncing || this.v.saving) return;
    this.syncing = true;
    try {
      const before = new Set(Object.keys(this.v.catalog.files));
      if (await this.v.refresh()) {
        this.scheduleRender();
        const fresh = this.v.liveFiles().filter((f) => !before.has(f.id));
        if (fresh.length) toast(`${fmtNum(fresh.length)} new ${fresh.length === 1 ? 'item' : 'items'} from your other device.`, { action: 'Show', onAction: () => { location.hash = '#/photos'; } });
      }
    } catch {} finally { this.syncing = false; }
  }

  checkIdle(since) {
    const mins = Number(this.v.settings.autoLock) || 0;
    if (!mins || this.trusted || this.t.active.length) return;
    const idleFrom = Math.min(this.lastActivity, since || Infinity);
    if (Date.now() - Math.max(idleFrom, this.lastActivity) > mins * 60000 || (since && Date.now() - since > mins * 60000)) this.lock({ manual: false });
  }

  async lock({ manual }) {
    // Locking also signs a remembered device out, so a stray tap on the padlock asks first.
    const ask = !manual ? null
      : this.t.active.length ? { title: 'Lock while files are moving?', message: 'Uploads and downloads in progress will stop.', confirm: 'Lock anyway', danger: true }
      : this.trusted ? { title: 'Lock and sign out?', message: 'This device is set to stay unlocked. After locking, it will ask for your password again.', confirm: 'Lock' }
      : null;
    if (ask && !(await confirmDialog(ask))) return;
    if (manual) await forgetDevice(this.v.id);
    try { if (this.v.dirty) await Promise.race([this.v.save({ force: true }), new Promise((r) => setTimeout(r, 6000))]); } catch {}
    this.keepAlive.stop();
    this.v.close();
    location.replace(location.pathname);
  }

  /* ---------- rendering ---------- */

  scheduleRender() {
    if (this.route.name === 'settings' && !this.query) { this.renderSide(); return; } // don't yank inputs while typing
    clearTimeout(this.renderTimer);
    this.renderTimer = setTimeout(() => this.render(), 140);
  }

  render() {
    clearTimeout(this.renderTimer);
    const { name, arg } = this.route;
    const navName = name === 'album' ? 'photos' : name;
    for (const [id, a] of this.navLinks) a.setAttribute('aria-current', id === navName && !this.query ? 'page' : 'false');
    for (const a of this.tabbar.children) a.setAttribute('aria-current', a.dataset.id === navName || (name === 'starred' && a.dataset.id === 'files') || (name === 'trash' && a.dataset.id === 'files') ? 'page' : 'false');
    let view;
    if (this.query) view = renderFiles(this, { query: this.query });
    else if (name === 'photos') view = renderPhotos(this);
    else if (name === 'album') view = renderAlbum(this, arg);
    else if (name === 'files') view = renderFiles(this, { folder: arg });
    else if (name === 'starred') view = renderFiles(this, { starred: true });
    else if (name === 'trash') view = renderTrash(this);
    else if (name === 'settings') view = renderSettings(this, arg);
    else view = renderHome(this);
    this.viewEl.replaceChildren(view);
    this.viewEl.classList.toggle('selecting', this.selecting);
    this.renderSide();
    this.renderSelbar();
    document.title = `${this.query ? 'Search' : name === 'album' ? this.v.album(arg)?.name || 'Album' : NAV.find((n) => n.id === name)?.label || 'Home'} · Nutcracker`;
  }

  renderSide() {
    const s = this.v.stats();
    this.navLinks.get('photos').querySelector('.count').textContent = s.photos + s.videos ? fmtNum(s.photos + s.videos) : '';
    this.navLinks.get('files').querySelector('.count').textContent = s.files ? fmtNum(s.files) : '';
    this.navLinks.get('starred').querySelector('.count').textContent = s.starred ? fmtNum(s.starred) : '';
    this.navLinks.get('trash').querySelector('.count').textContent = s.trash ? fmtNum(s.trash) : '';
    const unlimited = this.v.primary?.capacity === Infinity;
    this.sideTotal.replaceChildren(unlimited ? h('span', { class: 'inf', 'aria-hidden': 'true' }, '∞') : '', h('span', { class: 'label' }, 'Stored'), h('b', null, formatBytes(s.bytes)), h('small', null, `${fmtNum(s.files)} files · ${unlimited ? 'no storage limit' : 'free tier'}`));
    this.sideStores.replaceChildren(h('span', { class: 'label' }, 'Storage'), ...[...this.v.stores.values()].map((st) => h('div', { class: 'side-store', 'data-state': st.state, title: st.message || '' },
      h('span', { class: 'dot' }), h('span', null, st.label), h('span', null, st === this.v.primary ? 'main' : st === this.v.mirror ? 'backup' : ''))));
    const mins = Number(this.v.settings.autoLock) || 0;
    this.lockInfo.textContent = this.trusted ? `Unlocked on this device until ${new Date(this.trusted.expires).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}` : mins ? `Locks after ${mins} min idle` : 'Auto-lock off';
  }

  renderSync() {
    const el = this.syncEl;
    const txt = el.querySelector('.label-text');
    el.classList.remove('saving', 'bad');
    if (this.v.saveError && this.v.dirty) { el.classList.add('bad'); txt.textContent = 'Not synced'; el.title = this.v.saveError.message; return; }
    // `dirty` is cleared only after a save lands (the 'saved' event fires while `saving` is still set).
    if (this.v.dirty) { el.classList.add('saving'); txt.textContent = 'Saving'; el.title = 'Saving your catalog'; return; }
    txt.textContent = 'Saved';
    el.title = this.v.lastSaved ? `Catalog saved ${relTime(this.v.lastSaved)}` : 'Up to date';
  }

  /* ---------- uploads ---------- */

  currentFolder() { return this.route.name === 'files' && !this.query ? this.route.arg || null : null; }
  currentFolderName() { const f = this.v.folder(this.currentFolder()); return f ? `“${f.name}”` : 'your vault'; }

  uploadMenu(anchor) {
    openMenu(anchor, [
      { label: 'Files', icon: 'file', onClick: () => this.inputs.files.click() },
      { label: 'A whole folder', icon: 'folder', onClick: () => this.inputs.folder.click() },
      { label: 'Photos & videos', icon: 'photo', onClick: () => this.inputs.media.click() },
    ]);
  }

  upload(items, { folder } = {}) {
    if (!this.v.primary?.ready) { toast(`${this.v.primary?.label || 'Storage'} isn’t connected — check Settings → Storage.`, { tone: 'bad' }); return; }
    const dest = folder !== undefined ? folder : this.currentFolder();
    // On an album's page, uploads go straight into that album; elsewhere, ask once the upload has started.
    const albumHere = this.route.name === 'album' && this.v.album(this.route.arg) ? this.route.arg : null;
    const batch = this.t.upload(items, { folder: dest, albums: albumHere ? [albumHere] : null });
    const { queued, skipped } = batch;
    this.batchUploads = (this.batchUploads || 0) + queued;
    if (albumHere && batch.existing.length) this.v.addToAlbum(batch.existing, albumHere);
    if (skipped) toast(`Skipped ${skipped} ${skipped === 1 ? 'file' : 'files'} already in ${albumHere ? 'your vault' : 'this folder'}.`);
    this.trayCollapsed = false;
    this.renderTray();
    this.keepAlive?.update();
    if (!albumHere && batch.jobs.length + batch.existing.length) askAlbumForBatch(this, batch);
  }

  onJob(job) {
    if (job.state === 'error') toast(`${job.name}: ${job.error}`, { tone: 'bad', action: 'Retry', onAction: () => this.t.retry(job), duration: 8000 });
    if (job.kind === 'down' && job.state === 'done' && job.keep && job.blob) {
      addToSave(job.fileId, shareFile(job.blob, job.name));
      job.blob = null;
    } else if (job.kind === 'down' && job.state === 'done' && job.blob && navigator.canShare && /Android/i.test(navigator.userAgent)) {
      const file = new File([job.blob], job.name, { type: job.blob.type });
      if (navigator.canShare({ files: [file] })) {
        toast(`${job.name} is ready.`, { action: 'Save to Photos', onAction: () => navigator.share({ files: [file] }).catch(() => {}), duration: 12000 });
      }
    }
    if (job.kind === 'mirror' && job.state === 'done') toast(job.note || 'Backup copies are up to date.');
  }

  renderTray() {
    const jobs = this.t.jobs;
    if (!jobs.length) { this.trayEl.hidden = true; return; }
    const active = this.t.active;
    const running = active.filter((j) => j.state === 'running');
    const { up, down } = this.t.speeds;
    const total = active.reduce((a, j) => a + (j.total || j.size || 0), 0);
    const done = active.reduce((a, j) => a + (j.done || 0), 0);
    const ups = active.filter((j) => j.kind === 'up').length;
    const downs = active.filter((j) => j.kind === 'down').length;
    let title;
    if (active.length) title = ups && downs ? `Moving ${active.length} files` : ups ? `Encrypting & uploading ${ups} ${ups === 1 ? 'file' : 'files'}` : downs ? `Downloading ${downs} ${downs === 1 ? 'file' : 'files'}` : 'Making backup copies';
    else {
      const errors = jobs.filter((j) => j.state === 'error').length;
      title = errors ? `${errors} ${errors === 1 ? 'transfer' : 'transfers'} need attention` : 'All done';
    }
    const speedTxt = [up > 0 ? `↑ ${formatSpeed(up)}` : '', down > 0 ? `↓ ${formatSpeed(down)}` : ''].filter(Boolean).join('  ');
    const eta = active.length && (up + down) > 0 ? formatDuration((total - done) / (up + down)) : '';
    const head = h('div', { class: 'tray-head', onclick: () => { this.trayCollapsed = !this.trayCollapsed; this.renderTray(); } },
      h('div', { class: 't' }, h('b', null, title), h('small', null, active.length ? `${formatBytes(done)} of ${formatBytes(total)}${eta ? ` · ${eta} left` : ''}` : `${jobs.filter((j) => j.state === 'done').length} finished`)),
      speedTxt ? h('span', { class: 'speed' }, speedTxt) : null,
      !active.length ? h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: (e) => { e.stopPropagation(); this.t.clearFinished(); } }, 'Clear') : null,
      h('button', { class: 'btn btn-ghost btn-icon btn-sm', type: 'button', 'aria-label': this.trayCollapsed ? 'Expand' : 'Collapse', html: icon('chevron-down'), style: this.trayCollapsed ? 'transform:rotate(180deg)' : '' }));
    const bg = backgroundCapable && active.length ? h('label', { class: 'tray-bg' },
      h('span', { class: 'switch' }, h('input', { type: 'checkbox', role: 'switch', checked: this.keepAlive.enabled, onchange: (e) => this.keepAlive.setEnabled(e.target.checked) })),
      h('span', null, h('b', null, 'Keep going when I leave the app'), h('small', null, this.keepAlive.enabled ? 'Progress shows on your lock screen. Pauses other music while it works.' : 'Off: transfers pause when you switch apps or lock the phone.'))) : null;
    const body = h('div', { class: 'tray-body' }, bg, ...jobs.slice(0, 60).map((j) => this.jobRow(j)));
    this.trayEl.className = `tray${this.trayCollapsed ? ' collapsed' : ''}`;
    this.trayEl.replaceChildren(h('div', { class: 'tray-total' }, h('i', { style: `width:${total ? Math.min(100, (done / total) * 100).toFixed(1) : active.length ? 0 : 100}%` })), head, body);
    this.trayEl.hidden = false;
    if (!running.length && !active.length && !this.trayAutoHide) {
      this.trayAutoHide = setTimeout(() => { this.trayAutoHide = null; if (!this.t.active.length && !this.t.jobs.some((j) => j.state === 'error')) { this.t.clearFinished(); } }, 9000);
    }
  }

  jobRow(j) {
    const pct = j.total ? Math.min(100, (j.done / j.total) * 100) : 0;
    const kindIcon = j.kind === 'up' ? 'arrow-up' : j.kind === 'down' ? 'arrow-down' : 'copy';
    const ji = j.state === 'done' ? 'check' : j.state === 'error' ? 'alert' : kindIcon;
    let meta;
    if (j.state === 'queued') meta = `Waiting · ${formatBytes(j.size)}`;
    else if (j.state === 'running') meta = `${formatBytes(j.done)} of ${formatBytes(j.total || j.size)} · ${pct.toFixed(0)}%`;
    else if (j.state === 'done') meta = j.kind === 'up' ? `Sealed · ${formatBytes(j.size)}` : j.kind === 'down' ? `${j.keep ? 'Ready to save' : 'Saved'} · ${formatBytes(j.size)}` : (j.note || 'Done');
    else if (j.state === 'cancelled') meta = 'Cancelled';
    else meta = j.error || 'Failed';
    const action = j.state === 'running' || j.state === 'queued'
      ? h('button', { class: 'btn btn-ghost btn-icon btn-sm', type: 'button', 'aria-label': 'Cancel', html: icon('x'), onclick: () => this.t.cancel(j) })
      : j.state === 'error' || j.state === 'cancelled'
        ? h('button', { class: 'btn btn-ghost btn-icon btn-sm', type: 'button', 'aria-label': 'Retry', html: icon('refresh'), onclick: () => this.t.retry(j) })
        : null;
    return h('div', { class: `job ${j.state}` },
      h('span', { class: 'ji', html: icon(ji) }),
      h('div', { style: 'min-width:0' }, h('b', null, j.name), h('small', null, meta), j.state === 'running' ? h('div', { class: 'bar' }, h('i', { style: `width:${pct.toFixed(1)}%` })) : null),
      action);
  }

  /* ---------- selection ---------- */

  toggleSelect(id) {
    if (this.selection.has(id)) this.selection.delete(id); else this.selection.add(id);
    this.selecting = this.selection.size > 0 || this.selecting;
    this.syncSelectionMarks();
    this.renderSelbar();
  }

  clearSelection(rerender = true) {
    this.selection.clear();
    this.selecting = false;
    this.syncSelectionMarks();
    this.renderSelbar();
    if (rerender) this.viewEl.classList.remove('selecting');
  }

  syncSelectionMarks() {
    this.viewEl.classList.toggle('selecting', this.selecting);
    for (const el of this.viewEl.querySelectorAll('[data-id]')) {
      const on = this.selection.has(el.dataset.id);
      el.classList.toggle('selected', on);
      const cb = el.querySelector('input[type=checkbox]');
      if (cb) cb.checked = on;
    }
  }

  renderSelbar() {
    const n = this.selection.size;
    if (!n) { this.selbarEl.hidden = true; return; }
    const ids = [...this.selection];
    const inTrash = this.route.name === 'trash';
    const btn = (label, ic, fn, cls = '') => h('button', { class: `btn btn-sm ${cls}`, type: 'button', html: `${icon(ic)}<span>${label}</span>`, onclick: fn });
    const onScreen = [...new Set([...this.viewEl.querySelectorAll('[data-id]')].map((el) => el.dataset.id))];
    const selectAll = onScreen.some((id) => !this.selection.has(id)) ? [btn('Select all', 'check', () => {
      onScreen.forEach((id) => this.selection.add(id));
      this.selecting = true;
      this.syncSelectionMarks();
      this.renderSelbar();
    })] : [];
    const items = inTrash
      ? [btn('Restore', 'restore', () => { this.v.restore(ids.filter((id) => this.v.file(id))); ids.filter((id) => this.v.folder(id)).forEach((id) => this.v.restoreFolder(id)); this.clearSelection(); toast(`Restored ${n} ${n === 1 ? 'item' : 'items'}.`); }),
        btn('Delete forever', 'trash', async () => {
          if (!(await confirmDialog({ title: `Delete ${n} ${n === 1 ? 'item' : 'items'} forever?`, message: 'The encrypted pieces are removed from storage and the keys are destroyed. This can’t be undone.', confirm: 'Delete forever', danger: true }))) return;
          this.v.purge(ids.filter((id) => this.v.catalog.files[id])); ids.filter((id) => this.v.folder(id)).forEach((id) => this.v.purgeFolder(id)); this.clearSelection();
        })]
      : [btn('Download', 'download', () => { ids.forEach((id) => { const f = this.v.file(id); if (f) this.t.download(id, { keep: forPhotos(f) }); }); this.clearSelection(); }),
        btn('Star', 'star', () => { this.v.star(ids.filter((id) => this.v.file(id)), true); this.clearSelection(); toast('Starred.'); }),
        btn('Album', 'stack', () => addSelectionToAlbum(this, ids)),
        ...(this.route.name === 'album' ? [btn('Remove', 'x', () => {
          const albumId = this.route.arg;
          const files = ids.filter((id) => this.v.file(id));
          this.v.removeFromAlbum(files, albumId);
          this.clearSelection();
          toast(`Removed ${files.length} from this album. ${files.length === 1 ? 'It’s' : 'They’re'} still in All Photos.`, { action: 'Undo', onAction: () => this.v.addToAlbum(files, albumId) });
        })] : [btn('Move', 'move', async () => { const { moveDialog } = await import('./dialogs.js'); moveDialog(this, ids); })]),
        btn('Trash', 'trash', () => { this.trashItems(ids); this.clearSelection(); })];
    this.selbarEl.replaceChildren(h('span', null, `${fmtNum(n)} selected`), ...selectAll, ...items,
      h('button', { class: 'btn btn-icon btn-sm', type: 'button', 'aria-label': 'Clear selection', html: icon('x'), onclick: () => this.clearSelection() }));
    this.selbarEl.hidden = false;
  }

  trashItems(ids) {
    const files = ids.filter((id) => this.v.file(id));
    const folders = ids.filter((id) => this.v.folder(id));
    if (files.length) this.v.trash(files);
    folders.forEach((id) => this.v.trashFolder(id));
    const n = files.length + folders.length;
    toast(`Moved ${n} ${n === 1 ? 'item' : 'items'} to the trash.`, {
      action: 'Undo', onAction: () => { this.v.restore(files); folders.forEach((id) => this.v.restoreFolder(id)); },
    });
  }

  /* ---------- shared pieces for views ---------- */

  tile(file, onOpen) {
    let t = this.tiles.get(file.id);
    const rev = `${file.updated}|${file.thumb ? 1 : 0}`;
    if (!t || t.dataset.rev !== rev) {
      const kind = kindOf(file.type, file.name);
      const img = h('img', { alt: '', decoding: 'async' });
      t = h('div', { class: 'tile', tabindex: '0', role: 'button', 'aria-label': file.name, dataset: { id: file.id, rev } },
        img,
        h('span', { class: 'sel', 'aria-hidden': 'true', onclick: (e) => { e.stopPropagation(); this.toggleSelect(file.id); } }),
        kind === 'video' ? h('span', { class: 'badge', html: `${icon('play', 'i-sm')}${file.dur ? formatDuration(file.dur) : ''}` }) : null,
        file.starred ? h('span', { class: 'fav', html: icon('star') }) : null);
      t._load = async () => {
        try {
          const url = await this.v.thumbs.url(file);
          if (url) { img.onload = () => img.classList.add('ok'); img.src = url; return; }
        } catch {}
        img.remove();
        t.prepend(h('span', { class: 'ph', html: `${icon(fileIcon(kind), 'duo')}<small></small>` }));
        t.querySelector('.ph small').textContent = file.name;
      };
      t.addEventListener('click', () => (this.selecting ? this.toggleSelect(file.id) : t._open?.()));
      t.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); t.click(); } });
      t.addEventListener('contextmenu', (e) => { e.preventDefault(); this.fileMenu(t, file.id); });
      this.tiles.set(file.id, t);
      this.io.observe(t);
    }
    t._open = onOpen;
    t.classList.toggle('selected', this.selection.has(file.id));
    return t;
  }

  open(file, list) {
    const k = kindOf(file.type, file.name);
    if (['image', 'video', 'audio', 'pdf', 'doc'].includes(k)) openViewer(this, list?.length ? list : [file], file.id);
    else this.t.download(file.id);
  }

  fileMenu(anchor, id) {
    const f = this.v.file(id);
    if (!f) return;
    openMenu(anchor, [
      { label: 'Open', icon: 'eye', onClick: () => this.open(f) },
      { label: 'Download', icon: 'download', onClick: () => this.downloadFile(f) },
      { label: f.starred ? 'Remove star' : 'Star', icon: 'star', onClick: () => this.v.star([id], !f.starred) },
      { label: 'Rename', icon: 'edit', onClick: async () => { const { renameFile } = await import('./dialogs.js'); renameFile(this, id); } },
      { label: 'Move to…', icon: 'move', onClick: async () => { const { moveDialog } = await import('./dialogs.js'); moveDialog(this, [id]); } },
      '-',
      { label: 'Move to trash', icon: 'trash', danger: true, onClick: () => this.trashItems([id]) },
    ]);
  }

  async downloadFile(f) {
    // Big files on Chrome/Edge stream straight to disk instead of filling memory.
    if (f.size > 300e6 && window.showSaveFilePicker) {
      try {
        const handle = await window.showSaveFilePicker({ suggestedName: f.name });
        this.t.download(f.id, { handle });
        return;
      } catch (e) { if (e.name === 'AbortError') return; }
    }
    // Photos and videos on iPhone wait for "Save to Photos" instead of opening a preview.
    this.t.download(f.id, { keep: forPhotos(f) });
  }
}

// Collect files (and folder structure) from a drop.
async function filesFromDrop(dt) {
  const entries = [...(dt.items || [])].map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
  if (!entries.length) return [...(dt.files || [])];
  const out = [];
  const walk = async (entry, path) => {
    if (entry.isFile) {
      const file = await new Promise((res, rej) => entry.file(res, rej));
      out.push({ file, path: path + file.name });
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      for (;;) {
        const batch = await new Promise((res, rej) => reader.readEntries(res, rej));
        if (!batch.length) break;
        for (const e of batch) await walk(e, `${path}${entry.name}/`);
      }
    }
  };
  for (const e of entries) await walk(e, '');
  return out;
}
