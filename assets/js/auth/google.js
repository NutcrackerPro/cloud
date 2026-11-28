// Google sign-in (Google Identity Services, token model — no server needed).
//
// Scope requested: drive.appdata — a hidden folder inside *your* Google Drive that only this app can
// see. It holds (1) a 256-bit unlock secret and (2) a copy of the vault header, so signing in with
// Google opens the same vault as your password, on any device.

import { Emitter, sha256Hex, te } from '../lib/util.js';
import { StorageError } from '../storage/base.js';

const GIS_SRC = 'https://accounts.google.com/gsi/client';
const API = 'https://www.googleapis.com';
const APPDATA = 'https://www.googleapis.com/auth/drive.appdata';
export const SCOPES = `${APPDATA} openid email`;

export class GoogleAuth extends Emitter {
  constructor({ clientId = '', allowedEmailSha256 = '' } = {}) {
    super();
    this.clientId = clientId;
    this.allowed = (allowedEmailSha256 || '').toLowerCase();
    this.client = null;
    this.token = null;
    this.expires = 0;
    this.email = null;
    this.loading = null;
    this.pending = null;
  }

  get configured() { return Boolean(this.clientId); }

  // Load the Google script ahead of time: the sign-in popup must open synchronously inside a click.
  preload() {
    if (!this.configured) return Promise.resolve(false);
    if (!this.loading) {
      this.loading = new Promise((resolve, reject) => {
        if (window.google?.accounts?.oauth2) return resolve();
        const s = document.createElement('script');
        s.src = GIS_SRC;
        s.async = true;
        s.onload = () => resolve();
        s.onerror = () => reject(new Error('Couldn’t load Google sign-in. Check your connection or content blockers.'));
        document.head.append(s);
      }).then(() => {
        this.client = window.google.accounts.oauth2.initTokenClient({
          client_id: this.clientId,
          scope: SCOPES,
          callback: (resp) => this.onToken(resp),
          error_callback: (err) => this.onError(err),
        });
        return true;
      });
      this.loading.catch(() => { this.loading = null; });
    }
    return this.loading;
  }

  get ready() { return Boolean(this.client); }

  // Call directly from a click/tap handler (no await before it), or browsers will block the popup.
  signIn({ prompt = '' } = {}) {
    if (!this.client) return Promise.reject(new Error('Google sign-in is still loading — try again in a second.'));
    return new Promise((resolve, reject) => {
      this.pending = { resolve, reject };
      this.client.requestAccessToken({ prompt, hint: this.email || undefined });
    });
  }

  onToken(resp) {
    const p = this.pending;
    this.pending = null;
    if (resp.error) { p?.reject(new Error(resp.error_description || 'Google sign-in was cancelled.')); return; }
    if (!window.google.accounts.oauth2.hasGrantedAllScopes(resp, APPDATA)) {
      p?.reject(new Error('Nutcracker needs the “app data” permission to keep your unlock key in Google Drive.'));
      return;
    }
    this.token = resp.access_token;
    this.expires = Date.now() + (Number(resp.expires_in) || 3600) * 1000;
    this.emit('token');
    p?.resolve(this.token);
  }

  onError(err) {
    const p = this.pending;
    this.pending = null;
    const msg = err?.type === 'popup_failed_to_open' ? 'Your browser blocked the Google window. Allow pop-ups for this site and try again.'
      : err?.type === 'popup_closed' ? 'The Google window was closed before sign-in finished.'
      : 'Google sign-in didn’t complete.';
    p?.reject(new Error(msg));
  }

  accessToken() { return this.token && Date.now() < this.expires - 60000 ? this.token : null; }

  async fetch(url, init = {}) {
    const tok = this.accessToken();
    if (!tok) throw new StorageError('Google sign-in has expired.', { needsAuth: true });
    let res;
    try {
      res = await fetch(url, { ...init, headers: { ...(init.headers || {}), Authorization: `Bearer ${tok}` } });
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      throw new StorageError('Couldn’t reach Google.', { cause: e });
    }
    if (res.status === 401) {
      this.token = null;
      this.emit('expired');
      throw new StorageError('Google sign-in has expired.', { needsAuth: true, status: 401 });
    }
    return res;
  }

  async profile() {
    const r = await this.fetch(`${API}/oauth2/v3/userinfo`);
    if (!r.ok) throw new Error('Couldn’t read your Google profile.');
    const p = await r.json();
    this.email = p.email || null;
    return p;
  }

  async isAllowed(email) {
    if (!this.allowed) return true;
    return (await sha256Hex(String(email || '').trim().toLowerCase())) === this.allowed;
  }

  /* ---- hidden app-data folder ---- */

  async list(prefix) {
    const q = encodeURIComponent(`name contains '${prefix}' and trashed = false`);
    const r = await this.fetch(`${API}/drive/v3/files?spaces=appDataFolder&q=${q}&orderBy=modifiedTime desc&pageSize=50&fields=files(id,name,modifiedTime,size)`);
    if (!r.ok) throw new StorageError(`Google Drive list failed (${r.status})`, { status: r.status });
    return (await r.json()).files || [];
  }

  async find(name) {
    const q = encodeURIComponent(`name = '${name}' and trashed = false`);
    const r = await this.fetch(`${API}/drive/v3/files?spaces=appDataFolder&q=${q}&orderBy=modifiedTime desc&pageSize=5&fields=files(id,name,modifiedTime)`);
    if (!r.ok) throw new StorageError(`Google Drive lookup failed (${r.status})`, { status: r.status });
    return (await r.json()).files?.[0] || null;
  }

  async read(id) {
    const r = await this.fetch(`${API}/drive/v3/files/${encodeURIComponent(id)}?alt=media`);
    if (!r.ok) throw new StorageError(`Google Drive read failed (${r.status})`, { status: r.status });
    return new Uint8Array(await r.arrayBuffer());
  }

  async readText(name) {
    const f = await this.find(name);
    return f ? new TextDecoder().decode(await this.read(f.id)) : null;
  }

  async write(name, data, existingId) {
    const bytes = typeof data === 'string' ? te.encode(data) : data;
    const id = existingId || (await this.find(name))?.id;
    if (id) {
      const r = await this.fetch(`${API}/upload/drive/v3/files/${encodeURIComponent(id)}?uploadType=media&fields=id`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/octet-stream' }, body: bytes,
      });
      if (!r.ok) throw new StorageError(`Google Drive update failed (${r.status})`, { status: r.status });
      return id;
    }
    const boundary = `nk${Math.random().toString(36).slice(2)}`;
    const meta = JSON.stringify({ name, parents: ['appDataFolder'] });
    const body = new Blob([
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: application/octet-stream\r\n\r\n`,
      bytes, `\r\n--${boundary}--\r\n`,
    ]);
    const r = await this.fetch(`${API}/upload/drive/v3/files?uploadType=multipart&fields=id`, {
      method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body,
    });
    if (!r.ok) throw new StorageError(`Google Drive upload failed (${r.status})`, { status: r.status });
    return (await r.json()).id;
  }

  async remove(name) {
    const f = await this.find(name);
    if (f) await this.fetch(`${API}/drive/v3/files/${encodeURIComponent(f.id)}`, { method: 'DELETE' });
  }

  signOut() {
    try { if (this.token) window.google?.accounts?.oauth2?.revoke(this.token, () => {}); } catch {}
    this.token = null;
    this.expires = 0;
  }
}

export const unlockFileName = (vaultId) => `nk-unlock-${vaultId}.json`;
export const headerFileName = (vaultId) => `nk-header-${vaultId}.json`;
