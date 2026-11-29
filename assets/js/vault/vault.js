// An unlocked vault: storage connections + the encrypted catalog of files and folders.
//
// The catalog (names, sizes, dates, per-file keys, where each encrypted piece lives) is itself
// gzip-compressed and sealed with AES-256-GCM before it is stored. Each storage keeps a small
// "anchor" pointing at the newest catalog; devices merge changes entry-by-entry, newest wins.

import { Emitter, te, td, uid, b64, unb64, randomBytes, concatBytes, debounce, getDevice, store as ls, kindOf } from '../lib/util.js';
import { aesKey, seal, unseal, gzip, gunzip } from '../crypto/core.js';
import { openHeader, parseHeader, withBoot, verify } from '../crypto/header.js';
import { createStore } from '../storage/index.js';
import { packAnchor, unpackAnchor } from '../storage/base.js';
import { idbGet, idbSet } from '../lib/idb.js';
import { headerFileName } from '../auth/google.js';

const CATALOG_AAD = (id) => te.encode(`nk1|catalog|${id}`);
const PACK_AAD = (id) => te.encode(`nk1|pack|${id}`);
const TOMBSTONE_TTL = 180 * 86400e3;
export const TRASH_TTL = 30 * 86400e3;
const PACK_FLUSH_BYTES = 1_600_000;
const PACK_FLUSH_COUNT = 96;

export const DEFAULT_SETTINGS = {
  theme: 'tide', accent: null, followSystem: true, darkTheme: 'deep', density: 'comfortable',
  autoLock: 15, ownerName: '', photoSize: 'm',
};

export function emptyCatalog(id) {
  return { v: 1, vault: id, rev: 0, sid: null, updated: 0, files: {}, folders: {}, packs: {}, albums: {}, settings: {} };
}

export function mergeCatalogs(a, b) {
  if (!a) return b;
  if (!b) return a;
  const out = { ...a, files: { ...a.files }, folders: { ...a.folders }, packs: { ...a.packs }, albums: { ...(a.albums || {}) } };
  for (const kind of ['files', 'folders', 'packs', 'albums']) {
    for (const [id, e] of Object.entries(b[kind] || {})) {
      const cur = out[kind][id];
      if (!cur || (e.updated || 0) > (cur.updated || 0)) out[kind][id] = e;
    }
  }
  if ((b.settings?.updated || 0) > (a.settings?.updated || 0)) out.settings = b.settings;
  out.rev = Math.max(a.rev || 0, b.rev || 0);
  out.updated = Math.max(a.updated || 0, b.updated || 0);
  return out;
}

export class Vault extends Emitter {
  constructor({ header, vmk, keys, boot, google }) {
    super();
    this.header = header;
    this.vmk = vmk;
    this.keys = keys;
    this.boot = boot;
    this.google = google;
    this.id = header.id;
    this.device = getDevice();
    this.stores = new Map();
    this.catalog = emptyCatalog(this.id);
    this.knownSid = null;
    this.dirty = false;
    this.saving = null;
    this.saveError = null;
    this.lastSaved = 0;
    this.lastRefresh = 0;
    this.pendingThumbs = [];
    this.pendingThumbBytes = 0;
    this.lateThumbs = new Map();
    this.thumbs = new ThumbCache(this);
    this.saveSoon = debounce(() => this.save().catch((e) => this.emit('save-error', e)), 1200);
    this.cacheSoon = debounce(() => this.cacheLocal(), 300);
  }

  static async open({ header, vmk, google, onStep = () => {} }) {
    onStep('Checking the vault file');
    const { keys, boot } = await openHeader(header, vmk);
    const v = new Vault({ header, vmk, keys, boot, google });
    v.buildStores();
    onStep('Reading your catalog');
    await v.loadCached();
    onStep('Connecting to storage');
    await v.connectAll();
    onStep('Syncing');
    await v.load();
    return v;
  }

  /* ---------- storage ---------- */

  buildStores() {
    const keep = new Map(this.stores);
    this.stores = new Map();
    for (const cfg of this.boot.backends || []) {
      const old = keep.get(cfg.id);
      if (old && JSON.stringify(old.cfg) === JSON.stringify(cfg)) { this.stores.set(cfg.id, old); continue; }
      const s = createStore(cfg, { google: this.google, vaultId: this.id });
      s.on('state', () => this.emit('stores'));
      this.stores.set(cfg.id, s);
    }
  }

  get primary() { return this.stores.get(this.boot.primary) || null; }
  get mirror() { return this.boot.mirror ? this.stores.get(this.boot.mirror) || null : null; }
  get mirrorPolicy() { return this.boot.mirror ? this.boot.mirrorPolicy || 'starred' : 'off'; }

  async connectAll() {
    await Promise.allSettled([...this.stores.values()].map((s) => s.connect()));
    this.emit('stores');
  }

  // The fastest healthy copy first, the rest as fallbacks.
  replicaOrder(refs) {
    return Object.keys(refs || {})
      .map((id) => this.stores.get(id))
      .filter(Boolean)
      .sort((a, b) => (b.ready - a.ready) || (b.speed() - a.speed()) || (a === this.primary ? -1 : 1));
  }

  async fetchReplicated(refs, { signal, onProgress } = {}) {
    let lastErr = null;
    for (const s of this.replicaOrder(refs)) {
      if (!s.ready) { lastErr = lastErr || new Error(`${s.label} isn’t connected.`); continue; }
      try { return await s.get(refs[s.id], { signal, onProgress }); } catch (e) {
        if (e.name === 'AbortError') throw e;
        lastErr = e;
      }
    }
    throw lastErr || new Error('No copy of this piece is reachable.');
  }

  /* ---------- catalog: load / save / sync ---------- */

  async sealCatalog() {
    return seal(this.keys.index, await gzip(te.encode(JSON.stringify(this.catalog))), CATALOG_AAD(this.id));
  }

  async openCatalog(sealed) {
    return JSON.parse(td.decode(await gunzip(await unseal(this.keys.index, sealed, CATALOG_AAD(this.id)))));
  }

  async loadCached() {
    try {
      const sealed = await idbGet(`catalog:${this.id}`, 'cache');
      if (sealed) {
        const cached = await this.openCatalog(sealed);
        this.catalog = mergeCatalogs(emptyCatalog(this.id), cached);
        // The last list this device wrote. If storage still holds exactly that, writing over it is safe.
        if (cached.sid) { this.catalog.sid = cached.sid; this.knownSid = cached.sid; }
        this.emit('change');
      }
    } catch {}
  }

  async readCatalogFrom(store) {
    const raw = await store.readAnchor();
    if (!raw) return null;
    const { meta, payload } = unpackAnchor(raw);
    if (meta.vault && meta.vault !== this.id) return null;
    let sealed = payload;
    if (!meta.inline) {
      const parts = [];
      for (const ref of meta.parts || []) parts.push(await store.get(ref));
      sealed = concatBytes(...parts);
    }
    return { catalog: await this.openCatalog(sealed), meta };
  }

  async load() {
    const ready = [...this.stores.values()].filter((s) => s.ready);
    const results = await Promise.allSettled(ready.map((s) => this.readCatalogFrom(s).then((r) => r && { ...r, store: s })));
    let merged = this.catalog;
    let newestHeader = null;
    for (const r of results) {
      if (r.status !== 'fulfilled' || !r.value) continue;
      merged = mergeCatalogs(merged, r.value.catalog);
      if (r.value.store === this.primary) this.knownSid = r.value.meta.sid || null;
      const h = r.value.meta.header;
      if (h && (!newestHeader || h.rev > newestHeader.rev)) newestHeader = h;
    }
    this.catalog = merged;
    this.lastRefresh = Date.now();
    if (newestHeader) await this.maybeAdoptHeader(newestHeader);
    this.emit('change');
    this.autoEmptyTrash();
  }

  // Called on focus and every few seconds, so a phone sees what the laptop just uploaded.
  refresh() {
    if (!this.refreshing) this.refreshing = this.doRefresh().finally(() => { this.refreshing = null; });
    return this.refreshing;
  }

  async doRefresh() {
    const p = this.primary;
    if (!p?.ready) return false;
    if (p.peekAnchor) {
      const peek = await p.peekAnchor().catch(() => null);
      if (peek && (peek.sid === this.knownSid || (!peek.sid && !peek.rev))) { this.lastRefresh = Date.now(); return false; }
    }
    const r = await this.readCatalogFrom(p).catch(() => null);
    this.lastRefresh = Date.now();
    if (!r || (r.meta.sid && r.meta.sid === this.knownSid)) return false;
    this.catalog = mergeCatalogs(this.catalog, r.catalog);
    this.knownSid = r.meta.sid || null;
    if (r.meta.header) await this.maybeAdoptHeader(r.meta.header);
    this.emit('change');
    return true;
  }

  async maybeAdoptHeader(candidate) {
    try {
      const h = parseHeader(candidate);
      if (h.id !== this.id || h.rev <= this.header.rev) return;
      if (!(await verify(h, this.keys))) return; // must be signed with this vault's key
      const { boot } = await openHeader(h, this.vmk);
      this.header = h;
      ls.set('nk.header', h);
      if (JSON.stringify(boot) !== JSON.stringify(this.boot)) {
        this.boot = boot;
        this.buildStores();
        await this.connectAll();
      }
      this.emit('header');
    } catch {}
  }

  indexStores() {
    const out = [];
    if (this.primary?.ready) out.push(this.primary);
    if (this.mirror?.ready && this.mirror !== this.primary) out.push(this.mirror);
    return out;
  }

  async writeCatalogTo(store, sealed, meta) {
    const hint = { rev: meta.rev, sid: meta.sid };
    if (sealed.length + 8192 <= store.maxObject) {
      await store.writeAnchor(packAnchor({ ...meta, inline: true }, sealed), hint);
      return;
    }
    const parts = [];
    for (let o = 0; o < sealed.length; o += store.maxObject) parts.push(await store.put(sealed.subarray(o, o + store.maxObject)));
    await store.writeAnchor(packAnchor({ ...meta, parts }), hint);
  }

  // While files are uploading, the catalog is saved at most every `minSaveGap` ms (set by Transfers):
  // each save is a Telegram message, and Telegram allows only ~20 a minute per channel, so saving after
  // every photo would slow the upload itself. Other devices still see new files within seconds of a save.
  save({ force = false } = {}) {
    const gap = this.minSaveGap || 0;
    if (!force && gap && this.lastSaved && Date.now() - this.lastSaved < gap) {
      if (!this.gapTimer) this.gapTimer = setTimeout(() => { this.gapTimer = null; this.save().catch((e) => this.emit('save-error', e)); }, gap - (Date.now() - this.lastSaved));
      return this.saving || Promise.resolve();
    }
    clearTimeout(this.gapTimer); this.gapTimer = null;
    if (this.saving) { this.saveAgain = true; return this.saving; }
    this.saving = (async () => {
      try {
        do {
          this.saveAgain = false;
          await this.cacheLocal();
          await this.flushThumbs();
          if (!this.primary?.ready) throw new Error(`${this.primary?.label || 'Storage'} isn’t connected, so changes are waiting on this device.`);
          await this.mergeLatest();
          const now = Date.now();
          for (const [id, f] of Object.entries(this.catalog.files)) if (f.purged && now - f.purged > TOMBSTONE_TTL) delete this.catalog.files[id];
          for (const [id, f] of Object.entries(this.catalog.folders)) if (f.purged && now - f.purged > TOMBSTONE_TTL) delete this.catalog.folders[id];
          for (const [id, a] of Object.entries(this.catalog.albums || {})) if (a.purged && now - a.purged > TOMBSTONE_TTL) delete this.catalog.albums[id];
          this.catalog.rev = (this.catalog.rev || 0) + 1;
          this.catalog.sid = uid(6);
          this.catalog.updated = now;
          this.catalog.device = this.device.id;
          const sealed = await this.sealCatalog();
          const meta = { v: 1, vault: this.id, rev: this.catalog.rev, sid: this.catalog.sid, header: this.header };
          await this.writeCatalogTo(this.primary, sealed, meta);
          this.knownSid = this.catalog.sid;
          const m = this.mirror;
          if (m?.ready && m !== this.primary) this.writeCatalogTo(m, sealed, meta).catch(() => {});
          idbSet(`catalog:${this.id}`, sealed, 'cache').catch(() => {});
          this.dirty = false;
          this.saveError = null;
          this.lastSaved = Date.now();
          this.emit('saved');
        } while (this.saveAgain);
      } catch (e) {
        this.saveError = e;
        this.emit('saved');
        throw e;
      } finally {
        this.saving = null;
      }
    })();
    return this.saving;
  }

  changed() {
    this.dirty = true;
    this.emit('change');
    this.cacheSoon();
    this.saveSoon();
  }

  // This device's own copy of the file list is written first, whether or not storage can be reached:
  // it holds the keys of everything uploaded here.
  async cacheLocal() {
    try { await idbSet(`catalog:${this.id}`, await this.sealCatalog(), 'cache'); } catch {}
  }

  // Before writing, merge whatever is newest on storage. If there's a newer file list that can't be
  // read, refuse to write: replacing it would hide what other devices saved.
  async mergeLatest() {
    const p = this.primary;
    if (p.peekAnchor) {
      const peek = await p.peekAnchor();
      if (peek.sid === this.knownSid || (!peek.sid && !peek.rev)) return;
    }
    let r;
    try { r = await this.readCatalogFrom(p); }
    catch (e) { throw new Error(`Couldn’t read the newest file list from ${p.label}, so nothing was overwritten. Your changes are kept on this device.`, { cause: e }); }
    if (!r || (r.meta.sid && r.meta.sid === this.knownSid)) return;
    this.catalog = mergeCatalogs(this.catalog, r.catalog);
    this.knownSid = r.meta.sid || null;
    if (r.meta.header) await this.maybeAdoptHeader(r.meta.header);
    this.emit('change');
  }

  /* ---------- header (unlock methods, storage settings) ---------- */

  async saveHeader(h) {
    this.header = h;
    ls.set('nk.header', h);
    if (this.google?.accessToken() && h.slots.google) {
      this.google.write(headerFileName(this.id), JSON.stringify(h)).catch(() => {});
    }
    this.emit('header');
    this.changed();
  }

  async updateBoot(boot) {
    const h = await withBoot(this.header, this.keys, boot);
    this.boot = boot;
    this.buildStores();
    await this.saveHeader(h);
    await this.connectAll();
  }

  /* ---------- files & folders ---------- */

  get settings() { return { ...DEFAULT_SETTINGS, ...(this.catalog.settings || {}) }; }
  setSettings(patch) {
    this.catalog.settings = { ...this.settings, ...patch, updated: Date.now() };
    this.changed();
  }

  file(id) { const f = this.catalog.files[id]; return f && !f.purged ? f : null; }
  folder(id) { const f = this.catalog.folders[id]; return f && !f.purged ? f : null; }
  allFiles() { return Object.values(this.catalog.files).filter((f) => !f.purged); }
  liveFiles() { return this.allFiles().filter((f) => !f.deleted); }
  allFolders() { return Object.values(this.catalog.folders).filter((f) => !f.purged); }

  childrenOf(folderId = null) {
    const parent = folderId || null;
    return {
      folders: this.allFolders().filter((f) => !f.deleted && (f.parent || null) === parent),
      files: this.liveFiles().filter((f) => (f.folder || null) === parent),
    };
  }

  pathOf(folderId) {
    const path = [];
    let cur = this.folder(folderId);
    let guard = 0;
    while (cur && guard++ < 64) { path.unshift(cur); cur = this.folder(cur.parent); }
    return path;
  }

  createFolder(name, parent = null) {
    const id = uid(9);
    const now = Date.now();
    this.catalog.folders[id] = { id, name: name.trim() || 'Untitled folder', parent: parent || null, created: now, updated: now };
    this.changed();
    return id;
  }

  ensureFolderPath(segments, parent = null) {
    let cur = parent || null;
    for (const seg of segments) {
      if (!seg) continue;
      const hit = this.allFolders().find((f) => !f.deleted && (f.parent || null) === cur && f.name === seg);
      cur = hit ? hit.id : this.createFolder(seg, cur);
    }
    return cur;
  }

  descendants(folderId) {
    const folders = [];
    const queue = [folderId];
    while (queue.length) {
      const id = queue.shift();
      for (const f of this.allFolders()) if (f.parent === id) { folders.push(f); queue.push(f.id); }
    }
    const ids = new Set([folderId, ...folders.map((f) => f.id)]);
    return { folders, files: this.allFiles().filter((f) => ids.has(f.folder)) };
  }

  patchFile(id, patch) {
    const f = this.file(id);
    if (!f) return;
    Object.assign(f, patch, { updated: Date.now() });
  }

  addFile(entry) {
    const late = this.lateThumbs.get(entry.id);
    if (late) { entry.thumb = late; this.lateThumbs.delete(entry.id); }
    entry.updated = Date.now();
    this.catalog.files[entry.id] = entry;
    this.changed();
  }

  renameFile(id, name) { this.patchFile(id, { name }); this.changed(); }

  /* ---------- albums ----------
     Like a phone's photo albums: All Photos always shows everything, and an album is a named group.
     A file can be in several albums (file.albums = [ids]); deleting an album never deletes its files. */

  album(id) { const a = this.catalog.albums?.[id]; return a && !a.purged ? a : null; }
  allAlbums() { return Object.values(this.catalog.albums || {}).filter((a) => !a.purged).sort((x, y) => (y.touched || y.created || 0) - (x.touched || x.created || 0)); }
  albumFiles(id) { return this.liveFiles().filter((f) => f.albums?.includes(id)); }
  createAlbum(name) {
    const id = uid(10);
    const now = Date.now();
    (this.catalog.albums ||= {})[id] = { id, name: String(name || '').trim() || 'Untitled album', created: now, touched: now, updated: now };
    this.changed();
    return id;
  }
  // A cover is a photo already in the vault ({ file }), a picture uploaded just for it ({ thumb }),
  // or nothing, which means the newest photo in the album.
  setAlbumCover(id, cover) {
    const a = this.album(id);
    if (!a) return;
    if (cover) a.cover = cover; else delete a.cover;
    a.updated = Date.now();
    this.changed();
  }

  // An uploaded cover is kept as one small encrypted thumbnail, not as a file in the vault.
  async uploadAlbumCover(id, bytes) {
    if (!this.primary?.ready) throw new Error(`${this.primary?.label || 'Storage'} isn’t connected.`);
    const key = randomBytes(32);
    const packId = uid(10);
    const sealed = await seal(await aesKey(key), bytes, PACK_AAD(packId));
    const refs = { [this.primary.id]: await this.primary.put(sealed) };
    idbSet(`pack:${packId}`, sealed, 'cache').catch(() => {});
    this.catalog.packs[packId] = { id: packId, key: b64(key), size: sealed.length, n: 1, refs, updated: Date.now() };
    this.thumbs.setPending(`cover-${packId}`, bytes);
    this.setAlbumCover(id, { thumb: { p: packId, o: 0, l: bytes.length } });
  }
  renameAlbum(id, name) { const a = this.album(id); if (a && String(name || '').trim()) { a.name = String(name).trim(); a.updated = Date.now(); this.changed(); } }
  deleteAlbum(id) {
    const now = Date.now();
    for (const f of this.allFiles()) if (f.albums?.includes(id)) this.patchFile(f.id, { albums: f.albums.filter((x) => x !== id) });
    this.catalog.albums[id] = { id, purged: now, updated: now };
    this.changed();
  }
  addToAlbum(ids, albumId) {
    const a = this.album(albumId);
    if (!a) return 0;
    let n = 0;
    for (const id of ids) {
      const f = this.file(id);
      if (f && !f.albums?.includes(albumId)) { this.patchFile(id, { albums: [...(f.albums || []), albumId] }); n++; }
    }
    a.touched = a.updated = Date.now();
    this.changed();
    return n;
  }
  removeFromAlbum(ids, albumId) {
    for (const id of ids) { const f = this.file(id); if (f?.albums?.includes(albumId)) this.patchFile(id, { albums: f.albums.filter((x) => x !== albumId) }); }
    this.changed();
  }
  renameFolder(id, name) { const f = this.folder(id); if (f) { f.name = name; f.updated = Date.now(); this.changed(); } }
  moveFiles(ids, folder) { for (const id of ids) this.patchFile(id, { folder: folder || null }); this.changed(); }
  moveFolder(id, parent) {
    if (id === parent || this.pathOf(parent).some((f) => f.id === id)) return;
    const f = this.folder(id);
    if (f) { f.parent = parent || null; f.updated = Date.now(); this.changed(); }
  }

  star(ids, on) {
    for (const id of ids) this.patchFile(id, { starred: on || undefined });
    this.changed();
    if (on && this.mirrorPolicy === 'starred') this.emit('mirror-needed');
  }

  trash(ids) {
    const now = Date.now();
    for (const id of ids) this.patchFile(id, { deleted: now });
    this.changed();
  }

  trashFolder(id) {
    const now = Date.now();
    const f = this.folder(id);
    if (!f) return;
    const { folders, files } = this.descendants(id);
    for (const x of [f, ...folders]) { if (!x.deleted) { x.deleted = now; x.updated = now; } }
    for (const x of files) if (!x.deleted) { x.deleted = now; x.updated = now; }
    this.changed();
  }

  restore(ids) {
    for (const id of ids) {
      const f = this.file(id);
      if (!f) continue;
      // If its folder is in the trash, bring the folder chain back too.
      for (const p of this.pathOf(f.folder)) if (p.deleted) { p.deleted = undefined; p.updated = Date.now(); }
      this.patchFile(id, { deleted: undefined });
    }
    this.changed();
  }

  restoreFolder(id) {
    const f = this.folder(id);
    if (!f) return;
    const stamp = f.deleted;
    const { folders, files } = this.descendants(id);
    for (const x of [f, ...folders, ...files]) if (x.deleted === stamp) { x.deleted = undefined; x.updated = Date.now(); }
    for (const p of this.pathOf(f.parent)) if (p.deleted) { p.deleted = undefined; p.updated = Date.now(); }
    this.changed();
  }

  // Permanently remove: delete the encrypted pieces (best effort) and keep a tombstone so other devices don't resurrect it.
  purge(ids) {
    const now = Date.now();
    const doomed = [];
    for (const id of ids) {
      const f = this.catalog.files[id];
      if (!f || f.purged) continue;
      for (const c of f.chunks || []) for (const [sid, ref] of Object.entries(c)) doomed.push([sid, ref]);
      this.catalog.files[id] = { id, purged: now, updated: now };
    }
    this.changed();
    this.deleteRefs(doomed);
  }

  purgeFolder(id) {
    const { folders, files } = this.descendants(id);
    this.purge(files.map((f) => f.id));
    const now = Date.now();
    for (const f of [this.catalog.folders[id], ...folders]) if (f) this.catalog.folders[f.id] = { id: f.id, purged: now, updated: now };
    this.changed();
  }

  emptyTrash() {
    const files = this.allFiles().filter((f) => f.deleted).map((f) => f.id);
    this.purge(files);
    const now = Date.now();
    for (const f of this.allFolders().filter((x) => x.deleted)) this.catalog.folders[f.id] = { id: f.id, purged: now, updated: now };
    this.changed();
  }

  autoEmptyTrash() {
    if (!this.primary?.ready) return;
    const cutoff = Date.now() - TRASH_TTL;
    const old = this.allFiles().filter((f) => f.deleted && f.deleted < cutoff).map((f) => f.id);
    if (old.length) this.purge(old);
  }

  async deleteRefs(list) {
    for (const [sid, ref] of list) {
      const s = this.stores.get(sid);
      if (s?.ready) { try { await s.del(ref); } catch {} }
    }
  }

  findDuplicate(fp, folder) {
    return this.liveFiles().find((f) => f.fp === fp && (f.folder || null) === (folder || null)) || null;
  }

  /* ---------- thumbnails (encrypted in packs of ~100) ---------- */

  queueThumb(fileId, bytes) {
    this.pendingThumbs.push({ fileId, bytes });
    this.pendingThumbBytes += bytes.length;
    this.thumbs.setPending(fileId, bytes);
    if (this.pendingThumbBytes >= PACK_FLUSH_BYTES || this.pendingThumbs.length >= PACK_FLUSH_COUNT) this.flushThumbs().catch(() => {});
  }

  async flushThumbs() {
    if (this.flushing) return this.flushing;
    if (!this.pendingThumbs.length || !this.primary?.ready) return;
    this.flushing = (async () => {
      const batch = this.pendingThumbs.splice(0);
      this.pendingThumbBytes = 0;
      try {
        const data = concatBytes(...batch.map((t) => t.bytes));
        const key = randomBytes(32);
        const packId = uid(10);
        const sealed = await seal(await aesKey(key), data, PACK_AAD(packId));
        const refs = { [this.primary.id]: await this.primary.put(sealed) };
        const m = this.mirror;
        if (m?.ready && m !== this.primary && this.mirrorPolicy !== 'off') {
          try { refs[m.id] = await m.put(sealed); } catch {}
        }
        idbSet(`pack:${packId}`, sealed, 'cache').catch(() => {});
        const now = Date.now();
        this.catalog.packs[packId] = { id: packId, key: b64(key), size: sealed.length, n: batch.length, refs, updated: now };
        let o = 0;
        for (const t of batch) {
          const ref = { p: packId, o, l: t.bytes.length };
          const f = this.catalog.files[t.fileId];
          if (f && !f.purged) { f.thumb = ref; f.updated = now; } else this.lateThumbs.set(t.fileId, ref);
          o += t.bytes.length;
        }
        this.changed();
      } catch (e) {
        this.pendingThumbs.unshift(...batch);
        this.pendingThumbBytes += batch.reduce((a, t) => a + t.bytes.length, 0);
        throw e;
      } finally {
        this.flushing = null;
      }
    })();
    return this.flushing;
  }

  /* ---------- numbers for the dashboard ---------- */

  stats() {
    const s = { files: 0, photos: 0, videos: 0, bytes: 0, trash: 0, trashBytes: 0, starred: 0, lastUpload: 0, perStore: {}, unmirrored: 0 };
    for (const f of this.allFiles()) {
      if (f.deleted) { s.trash++; s.trashBytes += f.size || 0; }
      else {
        s.files++;
        s.bytes += f.size || 0;
        const k = kindOf(f.type, f.name);
        if (k === 'image') s.photos++;
        if (k === 'video') s.videos++;
        if (f.starred) s.starred++;
        s.lastUpload = Math.max(s.lastUpload, f.created || 0);
        if (f.needsMirror) s.unmirrored++;
      }
      const n = f.chunks?.length || 0;
      (f.chunks || []).forEach((c, i) => {
        const plain = i < n - 1 ? f.cs : (f.size || 0) - f.cs * (n - 1);
        for (const sid of Object.keys(c)) s.perStore[sid] = (s.perStore[sid] || 0) + plain + 16;
      });
    }
    for (const p of Object.values(this.catalog.packs)) for (const sid of Object.keys(p.refs || {})) s.perStore[sid] = (s.perStore[sid] || 0) + (p.size || 0);
    return s;
  }

  /* ---------- lock ---------- */

  close() {
    this.thumbs.clear();
    if (this.vmk) this.vmk.fill(0);
    this.vmk = null;
    this.keys = null;
    this.emit('closed');
  }
}

class ThumbCache {
  constructor(vault) {
    this.v = vault;
    this.urls = new Map();
    this.packs = new Map();
    this.pending = new Map();
  }

  setPending(fileId, bytes) { this.pending.set(fileId, bytes); }

  pack(packId) {
    if (this.packs.has(packId)) return this.packs.get(packId);
    const p = (async () => {
      const meta = this.v.catalog.packs[packId];
      if (!meta) throw new Error('Thumbnail pack missing');
      let sealed = await idbGet(`pack:${packId}`, 'cache').catch(() => null);
      if (sealed && !(sealed instanceof Uint8Array)) sealed = new Uint8Array(sealed);
      if (!sealed) {
        sealed = await this.v.fetchReplicated(meta.refs);
        idbSet(`pack:${packId}`, sealed, 'cache').catch(() => {});
      }
      return unseal(await aesKey(unb64(meta.key)), sealed, PACK_AAD(packId));
    })();
    this.packs.set(packId, p);
    p.catch(() => this.packs.delete(packId));
    if (this.packs.size > 24) this.packs.delete(this.packs.keys().next().value);
    return p;
  }

  async url(file) {
    if (this.urls.has(file.id)) return this.urls.get(file.id);
    let bytes = this.pending.get(file.id);
    if (!bytes && file.thumb) {
      const pack = await this.pack(file.thumb.p);
      bytes = pack.subarray(file.thumb.o, file.thumb.o + file.thumb.l);
    }
    if (!bytes) return null;
    const url = URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }));
    this.urls.set(file.id, url);
    return url;
  }

  clear() {
    for (const u of this.urls.values()) URL.revokeObjectURL(u);
    this.urls.clear();
    this.packs.clear();
    this.pending.clear();
  }
}
