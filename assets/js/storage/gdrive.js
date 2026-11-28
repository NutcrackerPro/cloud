// Google Drive backend — your own 15 GB, stored in the hidden app-data folder
// (invisible in the Drive UI, readable only by this app's OAuth client).

import { Store, StorageError, withRetry, xhr, readBody } from './base.js';
import { uid } from '../lib/util.js';

const API = 'https://www.googleapis.com';

function driveError(status, body, verb) {
  const reason = body?.error?.errors?.[0]?.reason || body?.error?.status || '';
  if (status === 401) return new StorageError('Google sign-in has expired.', { needsAuth: true, status });
  if (reason === 'storageQuotaExceeded') return new StorageError('Your Google Drive is full.', { fatal: true, status });
  if (status === 404) return new StorageError('That piece is missing from Google Drive.', { fatal: true, status });
  const e = new StorageError(`Google Drive ${verb} failed (${status}${reason ? `, ${reason}` : ''}).`, { status });
  if (status === 400) e.fatal = true;
  return e;
}

export class DriveStore extends Store {
  constructor(cfg, ctx) {
    super(cfg);
    this.g = ctx.google;
    this.vaultId = ctx.vaultId;
    this.anchorId = null;
    this.g?.on('token', () => { if (this.state === 'needs-auth') this.connect().catch(() => {}); });
    this.g?.on('expired', () => this.setState('needs-auth', 'Sign in to Google again to reach Drive.'));
  }

  get maxObject() { return 32 * 1024 * 1024; }
  get parallelUp() { return 4; }
  get parallelDown() { return 6; }
  get capacity() { return this.quota ?? 15e9; }

  auth() {
    const t = this.g?.accessToken();
    if (!t) throw new StorageError('Sign in to Google to reach Drive.', { needsAuth: true });
    return t;
  }

  async connect() {
    if (!this.g?.configured) { this.setState('error', 'Google sign-in isn’t configured (config.js).'); return; }
    if (!this.g.accessToken()) { this.setState('needs-auth', 'Sign in to Google to reach Drive.'); return; }
    try {
      await this.usage();
      this.setState('ready');
    } catch (e) {
      this.setState(e.needsAuth ? 'needs-auth' : 'error', e.message);
    }
  }

  async put(bytes, { signal, onProgress } = {}) {
    return withRetry(async () => {
      const token = this.auth();
      const boundary = `nk${uid(12)}`;
      const meta = JSON.stringify({ name: `nk-c-${uid(12)}`, parents: ['appDataFolder'] });
      const body = new Blob([
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: application/octet-stream\r\n\r\n`,
        bytes, `\r\n--${boundary}--\r\n`,
      ]);
      let sent = 0;
      const t0 = performance.now();
      try {
        const r = await xhr({
          method: 'POST', url: `${API}/upload/drive/v3/files?uploadType=multipart&fields=id`, body, signal, responseType: 'json',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': `multipart/related; boundary=${boundary}` },
          onUploadProgress: (n) => { const add = Math.max(0, Math.min(n, bytes.length - sent)); sent += add; if (add) onProgress?.(add); },
        });
        if (r.status < 200 || r.status >= 300) throw driveError(r.status, r.response, 'upload');
        if (sent < bytes.length) onProgress?.(bytes.length - sent);
        this.record('up', bytes.length, performance.now() - t0);
        return { id: r.response.id };
      } catch (e) {
        if (sent) onProgress?.(-sent);
        if (e.needsAuth) this.setState('needs-auth', e.message);
        throw e;
      }
    }, { signal, label: 'Drive upload' });
  }

  async get(ref, { signal, onProgress } = {}) {
    return withRetry(async () => {
      let got = 0;
      const t0 = performance.now();
      try {
        const res = await this.g.fetch(`${API}/drive/v3/files/${encodeURIComponent(ref.id)}?alt=media`, { signal });
        if (!res.ok) throw driveError(res.status, await res.json().catch(() => null), 'download');
        const bytes = await readBody(res, (n) => { got += n; onProgress?.(n); });
        this.record('down', bytes.length, performance.now() - t0);
        return bytes;
      } catch (e) {
        if (got) onProgress?.(-got);
        if (e.needsAuth) this.setState('needs-auth', e.message);
        throw e;
      }
    }, { signal, label: 'Drive download' });
  }

  async del(ref) {
    try { await this.g.fetch(`${API}/drive/v3/files/${encodeURIComponent(ref.id)}`, { method: 'DELETE' }); } catch {}
  }

  get anchorName() { return `nk-anchor-${this.vaultId}`; }

  async readAnchor() {
    const f = await this.g.find(this.anchorName);
    if (!f) return null;
    this.anchorId = f.id;
    return this.g.read(f.id);
  }

  async writeAnchor(bytes) {
    this.anchorId = await this.g.write(this.anchorName, bytes, this.anchorId);
    return { id: this.anchorId };
  }

  async usage() {
    const r = await this.g.fetch(`${API}/drive/v3/about?fields=storageQuota`);
    if (!r.ok) throw driveError(r.status, await r.json().catch(() => null), 'quota check');
    const q = (await r.json()).storageQuota || {};
    this.quota = q.limit ? Number(q.limit) : null;
    return { used: Number(q.usage || 0), total: this.quota };
  }
}
