// "This device" backend — keeps encrypted pieces in the browser's own database.
// Useful for trying Nutcracker out; it does use this device's disk, so it's not a cloud.

import { Store, StorageError } from './base.js';
import { idbGet, idbSet, idbDel } from '../lib/idb.js';
import { uid } from '../lib/util.js';

const own = (b) => (b.byteOffset === 0 && b.byteLength === b.buffer.byteLength ? b : b.slice());

export class LocalStore extends Store {
  constructor(cfg, ctx) {
    super(cfg);
    this.vaultId = ctx.vaultId;
  }

  get maxObject() { return 32 * 1024 * 1024; }
  get capacity() { return this.total ?? null; }

  async connect() {
    if (!('indexedDB' in window)) { this.setState('error', 'This browser has no local database.'); return; }
    this.setState('ready');
  }

  async put(bytes, { onProgress } = {}) {
    const key = `o:${uid(12)}`;
    const t0 = performance.now();
    await idbSet(key, own(bytes), 'objects');
    this.record('up', bytes.length, performance.now() - t0);
    onProgress?.(bytes.length);
    return { key };
  }

  async get(ref, { onProgress } = {}) {
    const t0 = performance.now();
    const v = await idbGet(ref.key, 'objects');
    if (!v) throw new StorageError('That piece is missing from this device.', { fatal: true, status: 404 });
    const bytes = v instanceof Uint8Array ? v : new Uint8Array(v);
    this.record('down', bytes.length, performance.now() - t0);
    onProgress?.(bytes.length);
    return bytes;
  }

  async del(ref) { await idbDel(ref.key, 'objects'); }

  async readAnchor() {
    const v = await idbGet(`anchor:${this.vaultId}`, 'objects');
    return v ? new Uint8Array(v) : null;
  }

  async writeAnchor(bytes) {
    await idbSet(`anchor:${this.vaultId}`, own(bytes), 'objects');
    return { key: `anchor:${this.vaultId}` };
  }

  async usage() {
    const est = await navigator.storage?.estimate?.();
    if (!est) return null;
    this.total = est.quota;
    return { used: est.usage, total: est.quota };
  }
}
