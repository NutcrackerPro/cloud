// Uploads, downloads and backup copies.
//
// Each file is cut into 8–16 MB pieces. Every piece is encrypted on this device and sent in parallel
// (several pieces and several files at once), so throughput is limited by the connection and the
// storage provider — not by this code. Downloads fetch pieces ahead in parallel and stitch them in order.

import { Emitter, Pool, te, uid, b64, unb64, randomBytes, guessMime, kindOf, debounce } from '../lib/util.js';
import { aesKey, encryptChunk, decryptChunk } from '../crypto/core.js';
import { idbGet, idbSet, idbDel } from '../lib/idb.js';
import { describeMedia } from './media.js';

const MOBILE = /iPhone|iPad|Android/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Mac/.test(navigator.userAgent));
const CHUNK = (MOBILE ? 8 : 16) * 1024 * 1024;
const MAX_PARALLEL = MOBILE ? 6 : 12;
const abortError = () => new DOMException('Cancelled', 'AbortError');
// Separate lanes per kind, so a download never waits behind a queue of uploads.
const LIMITS = { up: 4, down: 3, mirror: 1 };
const SAVE_GAP_BUSY = 12000; // while uploading, save the catalog at most every 12 s (see Vault.save)

// A device-local copy of the ENCRYPTED pieces of everything uploaded or opened on this device, so it
// opens instantly next time (no download from Telegram; unsealing takes milliseconds). The copies are
// still sealed with each file's key, so they're no easier to read than what's on Telegram.
const PIECE_CACHE_MAX = (MOBILE ? 600 : 2000) * 1024 * 1024; // oldest pieces are dropped beyond this
const PIECE_CACHE_FILE_MAX = 80 * 1024 * 1024; // keep files up to 80 MB (photos, songs, short videos)
class PieceCache {
  constructor() {
    this.index = null;
    this.flush = debounce(() => { idbSet('pieceIndex', this.index, 'kv').catch(() => {}); }, 1500);
  }
  async load() {
    if (!this.index) this.index = (await idbGet('pieceIndex', 'kv').catch(() => null)) || {};
    return this.index;
  }
  async get(fileId, i) {
    const idx = await this.load();
    const k = `p:${fileId}:${i}`;
    if (!idx[k]) return null;
    const bytes = await idbGet(k, 'cache').catch(() => null);
    if (!bytes) { delete idx[k]; this.flush(); return null; }
    idx[k].t = Date.now();
    this.flush();
    return bytes;
  }
  async put(fileId, i, bytes) {
    const idx = await this.load();
    const k = `p:${fileId}:${i}`;
    try { await idbSet(k, bytes, 'cache'); } catch { return; }
    idx[k] = { b: bytes.length, t: Date.now() };
    let total = 0;
    for (const e of Object.values(idx)) total += e.b;
    if (total > PIECE_CACHE_MAX) {
      for (const [old, e] of Object.entries(idx).sort((a, b) => a[1].t - b[1].t)) {
        if (total <= PIECE_CACHE_MAX * 0.85) break;
        if (old === k) continue;
        delete idx[old];
        total -= e.b;
        idbDel(old, 'cache').catch(() => {});
      }
    }
    this.flush();
  }
}
const pieceCache = new PieceCache();

class Meter {
  constructor() { this.samples = []; }
  add(n) { if (n > 0) this.samples.push([performance.now(), n]); }
  rate(win = 3000) {
    const now = performance.now();
    while (this.samples.length && this.samples[0][0] < now - win) this.samples.shift();
    if (!this.samples.length) return 0;
    const total = this.samples.reduce((a, s) => a + s[1], 0);
    return (total / Math.max(800, now - this.samples[0][0])) * 1000;
  }
}

export function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.rel = 'noopener';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 120000);
}

export class Transfers extends Emitter {
  constructor(vault) {
    super();
    this.v = vault;
    this.jobs = [];
    this.pools = new Map();
    this.upMeter = new Meter();
    this.downMeter = new Meter();
    this.running = { up: 0, down: 0, mirror: 0 };
    this.scheduled = false;
    this.ticker = setInterval(() => { if (this.active.length) this.notify(); }, 500);
    vault.on('mirror-needed', () => this.syncMirror().catch(() => {}));
  }

  notify() {
    if (this.scheduled) return;
    this.scheduled = true;
    requestAnimationFrame(() => { this.scheduled = false; this.emit('update'); });
  }

  pool(store, dir) {
    const key = `${store.id}:${dir}`;
    if (!this.pools.has(key)) this.pools.set(key, new Pool(Math.min(MAX_PARALLEL, dir === 'up' ? store.parallelUp : store.parallelDown)));
    return this.pools.get(key);
  }

  get active() { return this.jobs.filter((j) => j.state === 'queued' || j.state === 'running'); }
  get speeds() { return { up: this.upMeter.rate(), down: this.downMeter.rate() }; }

  makeJob(kind, props) {
    const job = { id: uid(6), kind, state: 'queued', done: 0, total: 0, error: null, started: 0, finished: 0, ctrl: new AbortController(), ...props };
    this.jobs.unshift(job);
    if (this.jobs.length > 200) this.jobs = this.jobs.filter((j, i) => i < 200 || j.state === 'running' || j.state === 'queued');
    this.notify();
    return job;
  }

  get uploading() { return this.active.some((j) => j.kind === 'up'); }

  pump() {
    if (this.uploading) this.v.minSaveGap = SAVE_GAP_BUSY;
    // Oldest first (new jobs are added at the front), each kind in its own lane.
    for (const job of [...this.jobs].reverse()) {
      if (job.state !== 'queued' || this.running[job.kind] >= LIMITS[job.kind]) continue;
      this.running[job.kind]++;
      job.state = 'running';
      job.started = Date.now();
      const run = job.kind === 'up' ? this.runUpload(job) : job.kind === 'down' ? this.runDownload(job) : this.runMirror(job);
      run.then(() => { job.state = 'done'; })
        .catch((e) => {
          if (e?.name === 'AbortError' || job.ctrl.signal.aborted) job.state = 'cancelled';
          else { job.state = 'error'; job.error = e?.message || String(e); console.error(e); }
        })
        .finally(() => {
          job.finished = Date.now();
          this.running[job.kind]--;
          this.notify();
          this.emit('job', job);
          if (job.kind === 'up' ? !this.uploading : !this.active.length) { this.v.minSaveGap = 0; this.v.flushThumbs().then(() => this.v.save({ force: true })).catch(() => {}); }
          if (!this.active.length) this.emit('idle');
          this.pump();
        });
    }
    this.notify();
  }

  cancel(job) { job.ctrl.abort(); if (job.state === 'queued') job.state = 'cancelled'; this.notify(); }

  retry(job) {
    if (job.state !== 'error' && job.state !== 'cancelled') return;
    Object.assign(job, { state: 'queued', done: 0, error: null, ctrl: new AbortController() });
    this.pump();
  }

  clearFinished() { this.jobs = this.jobs.filter((j) => j.state === 'queued' || j.state === 'running'); this.notify(); }

  /* ---------- upload ---------- */

  // Returns the new jobs and the ids of files that were already in the vault (so a batch can still be
  // put in an album). `albums` is applied to each file as its upload finishes; it can be set later on the job.
  upload(items, { folder = null, albums = null } = {}) {
    let queued = 0, skipped = 0;
    const jobs = [], existing = [];
    for (const item of items) {
      const file = item.file || item;
      const rel = item.path || file.webkitRelativePath || '';
      const segments = rel.split('/').slice(0, -1);
      const dest = segments.length ? this.v.ensureFolderPath(segments, folder) : folder;
      const fp = `${file.name}|${file.size}|${file.lastModified || 0}`;
      const dup = this.v.findDuplicate(fp, dest);
      if (dup) { skipped++; existing.push(dup.id); continue; }
      const running = this.active.find((j) => j.kind === 'up' && j.fp === fp && j.folder === dest);
      if (running) { skipped++; jobs.push(running); continue; }
      jobs.push(this.makeJob('up', { file, name: file.name, size: file.size, folder: dest, fp, albums: albums ? [...albums] : null }));
      queued++;
    }
    this.pump();
    return { queued, skipped, jobs, existing };
  }

  async runUpload(job) {
    const v = this.v;
    const primary = v.primary;
    if (!primary?.ready) throw new Error(`${primary?.label || 'Your storage'} isn’t connected.`);
    const m = v.mirror;
    const wantMirror = m && m !== primary && (v.mirrorPolicy === 'all' || (v.mirrorPolicy === 'photos' && ['image', 'video'].includes(kindOf(job.file.type, job.name))));
    const mirror = wantMirror && m.ready && this.mirrorHasRoom(job.size) ? m : null;
    const signal = job.ctrl.signal;
    const { file } = job;
    const size = file.size;
    const cs = Math.min(CHUNK, primary.maxObject - 4096, mirror ? mirror.maxObject - 4096 : Infinity);
    const n = Math.max(1, Math.ceil(size / cs));
    const fileId = uid(12);
    const key = randomBytes(32);
    const np = randomBytes(7);
    const aes = await aesKey(key);
    const aad = te.encode(fileId);
    const replicas = mirror ? 2 : 1;
    job.total = (size + 16 * n) * replicas;
    job.done = 0;

    const metaP = describeMedia(file).catch(() => null);
    const chunks = new Array(n);
    const uploaded = [];
    let mirrorFailed = false;
    const progress = (d) => { job.done += d; this.upMeter.add(d); };
    const upPool = this.pool(primary, 'up');
    const mirPool = mirror && this.pool(mirror, 'up');

    const tasks = [];
    for (let i = 0; i < n; i++) {
      tasks.push(upPool.run(async () => {
        if (signal.aborted) throw abortError();
        const start = i * cs;
        const end = Math.min(size, start + cs);
        const plain = new Uint8Array(await file.slice(start, end).arrayBuffer());
        const ct = await encryptChunk(aes, np, i, i === n - 1, plain, aad);
        if (size <= PIECE_CACHE_FILE_MAX) pieceCache.put(fileId, i, ct).catch(() => {}); // opens instantly here afterwards
        const refs = {};
        let mirrorSent = 0;
        const [p, mr] = await Promise.allSettled([
          primary.put(ct, { signal, onProgress: progress }),
          mirror ? mirPool.run(() => mirror.put(ct, { signal, onProgress: (d) => { mirrorSent += d; progress(d); } })) : Promise.resolve(null),
        ]);
        if (p.status === 'rejected') throw p.reason;
        refs[primary.id] = p.value;
        uploaded.push([primary.id, p.value]);
        if (mirror) {
          if (mr.status === 'fulfilled') { refs[mirror.id] = mr.value; uploaded.push([mirror.id, mr.value]); }
          else { if (signal.aborted) throw abortError(); mirrorFailed = true; job.total -= ct.length; job.done -= mirrorSent; }
        }
        chunks[i] = refs;
      }).catch((e) => { job.ctrl.abort(); throw e; }));
    }

    const results = await Promise.allSettled(tasks);
    const failed = results.find((r) => r.status === 'rejected');
    if (failed) {
      this.v.deleteRefs(uploaded);
      throw failed.reason;
    }

    const meta = await metaP;
    const entry = {
      id: fileId, name: job.name, type: file.type || guessMime(job.name), size, folder: job.folder || null,
      created: Date.now(), modified: file.lastModified || Date.now(), taken: meta?.taken || undefined,
      w: meta?.w || undefined, h: meta?.h || undefined, dur: meta?.dur || undefined,
      key: b64(key), np: b64(np), cs, chunks, fp: job.fp,
      needsMirror: (wantMirror && (!mirror || mirrorFailed)) || undefined,
      albums: job.albums?.filter((a) => v.album(a)).length ? job.albums.filter((a) => v.album(a)) : undefined,
    };
    if (meta?.thumb) v.queueThumb(fileId, meta.thumb);
    v.addFile(entry);
    job.fileId = fileId;
  }

  mirrorHasRoom(bytes) {
    const m = this.v.mirror;
    if (!m) return false;
    const cap = m.capacity;
    if (!cap || cap === Infinity) return true;
    const used = this.v.stats().perStore[m.id] || 0;
    return used + bytes < cap * 0.97;
  }

  /* ---------- download ---------- */

  async fetchChunk(f, i, { signal, onProgress }) {
    const cached = await pieceCache.get(f.id, i).catch(() => null);
    if (cached) { onProgress(cached.length); return cached; }
    const refs = f.chunks[i];
    let lastErr = null;
    for (const s of this.v.replicaOrder(refs)) {
      if (!s.ready) { lastErr = lastErr || new Error(`${s.label} isn’t connected.`); continue; }
      let got = 0;
      try {
        const bytes = await this.pool(s, 'down').run(() => s.get(refs[s.id], { signal, onProgress: (d) => { got += d; onProgress(d); } }));
        if (f.size <= PIECE_CACHE_FILE_MAX) pieceCache.put(f.id, i, bytes).catch(() => {});
        return bytes;
      } catch (e) {
        if (e?.name === 'AbortError') throw e;
        if (got) onProgress(-got);
        lastErr = e;
      }
    }
    throw lastErr || new Error('No copy of this file is reachable right now.');
  }

  // Decrypts a whole file. `sink(plainChunk)` receives pieces in order.
  async decryptFile(f, { signal, onProgress, sink }) {
    const aes = await aesKey(unb64(f.key));
    const np = unb64(f.np);
    const aad = te.encode(f.id);
    const n = f.chunks.length;
    const ahead = MOBILE ? 3 : 6;
    const inflight = new Map();
    let next = 0;
    const start = (i) => {
      const p = this.fetchChunk(f, i, { signal, onProgress }).then((ct) => decryptChunk(aes, np, i, i === n - 1, ct, aad));
      p.catch(() => {});
      inflight.set(i, p);
    };
    for (let i = 0; i < n; i++) {
      while (next < n && next < i + ahead) start(next++);
      const plain = await inflight.get(i);
      inflight.delete(i);
      if (signal?.aborted) throw abortError();
      await sink(plain, i);
    }
  }

  // For previews: returns a Blob of the decrypted file.
  async read(fileId, { signal, onProgress } = {}) {
    const f = this.v.file(fileId);
    if (!f) throw new Error('File not found.');
    const parts = [];
    await this.decryptFile(f, { signal, onProgress: (d) => { this.downMeter.add(d); onProgress?.(d); }, sink: (p) => { parts.push(p); } });
    return new Blob(parts, { type: f.type || guessMime(f.name) });
  }

  // `keep`: hand the file back (job.blob) instead of saving it as a download, e.g. to put it in Photos.
  download(fileId, { handle = null, keep = false } = {}) {
    const f = this.v.file(fileId);
    if (!f) return null;
    const job = this.makeJob('down', { fileId, name: f.name, size: f.size, handle, keep });
    this.pump();
    return job;
  }

  async runDownload(job) {
    const f = this.v.file(job.fileId);
    if (!f) throw new Error('This file was deleted.');
    job.total = f.size + 16 * f.chunks.length;
    job.done = 0;
    const signal = job.ctrl.signal;
    const progress = (d) => { job.done += d; this.downMeter.add(d); };
    if (job.handle) {
      const w = await job.handle.createWritable();
      try {
        await this.decryptFile(f, { signal, onProgress: progress, sink: (p) => w.write(p) });
        await w.close();
      } catch (e) {
        await w.abort?.().catch(() => {});
        throw e;
      }
      return;
    }
    const parts = [];
    await this.decryptFile(f, { signal, onProgress: progress, sink: (p) => { parts.push(p); } });
    job.blob = new Blob(parts, { type: f.type || guessMime(f.name) });
    if (!job.keep) saveBlob(job.blob, f.name);
  }

  /* ---------- backup copies ---------- */

  mirrorTodo() {
    const v = this.v;
    const m = v.mirror;
    if (!m || m === v.primary || v.mirrorPolicy === 'off') return [];
    const policy = v.mirrorPolicy;
    return v.liveFiles().filter((f) => (
      policy === 'all' || (policy === 'starred' && f.starred) || (policy === 'photos' && ['image', 'video'].includes(kindOf(f.type, f.name)))
    ) && f.chunks.some((c) => !c[m.id]));
  }

  syncMirror() {
    if (this.jobs.some((j) => j.kind === 'mirror' && (j.state === 'queued' || j.state === 'running'))) return Promise.resolve();
    const todo = this.mirrorTodo();
    if (!todo.length || !this.v.mirror?.ready) return Promise.resolve();
    this.makeJob('mirror', { name: `Backup copy to ${this.v.mirror.label}`, size: todo.reduce((a, f) => a + f.size, 0) });
    this.pump();
    return Promise.resolve();
  }

  async runMirror(job) {
    const v = this.v;
    const m = v.mirror;
    if (!m?.ready) throw new Error(`${m?.label || 'Backup storage'} isn’t connected.`);
    const todo = this.mirrorTodo();
    job.total = todo.reduce((a, f) => a + f.size + 16 * f.chunks.length, 0);
    job.done = 0;
    const signal = job.ctrl.signal;
    for (const f of todo) {
      if (!this.mirrorHasRoom(f.size)) { job.note = `${m.label} is nearly full — the rest stays in ${v.primary?.label} only.`; break; }
      for (let i = 0; i < f.chunks.length; i++) {
        if (signal.aborted) throw abortError();
        const c = f.chunks[i];
        if (c[m.id]) continue;
        const ct = await this.fetchChunk(f, i, { signal, onProgress: () => {} });
        c[m.id] = await this.pool(m, 'up').run(() => m.put(ct, { signal, onProgress: (d) => { job.done += d; this.upMeter.add(d); } }));
      }
      f.needsMirror = undefined;
      f.updated = Date.now();
      v.changed();
    }
    for (const p of Object.values(v.catalog.packs)) {
      if (p.refs[m.id]) continue;
      const files = v.liveFiles().filter((f) => f.thumb?.p === p.id && (v.mirrorPolicy === 'all' || f.starred || v.mirrorPolicy === 'photos'));
      if (!files.length) continue;
      try { p.refs[m.id] = await m.put(await v.fetchReplicated(p.refs, { signal })); p.updated = Date.now(); } catch {}
    }
    v.changed();
  }
}
