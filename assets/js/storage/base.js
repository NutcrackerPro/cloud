// Shared plumbing for storage backends.
//
// Every backend stores opaque, already-encrypted byte blobs and returns a small "ref"
// object that the encrypted catalog remembers. Backends never see a file name, a key,
// or a single readable byte.
//
// Interface:
//   connect()                → verifies credentials, sets state 'ready' | 'needs-auth' | 'error'
//   put(bytes, {signal, onProgress}) → ref
//   get(ref,   {signal, onProgress}) → Uint8Array
//   del(ref)
//   readAnchor() / writeAnchor(bytes)  → the pointer to the newest catalog
//   usage()                  → { used, total } when the provider can tell us

import { Emitter, concatBytes, sleep } from '../lib/util.js';

export class StorageError extends Error {
  constructor(message, { status, fatal = false, needsAuth = false, cause } = {}) {
    super(message);
    this.name = 'StorageError';
    this.status = status;
    this.fatal = fatal;
    this.needsAuth = needsAuth;
    if (cause) this.cause = cause;
  }
}

export const backoff = (attempt) => Math.min(30000, 600 * 2 ** attempt) * (0.75 + Math.random() * 0.5);
export const isAbort = (e) => e?.name === 'AbortError';

export class Store extends Emitter {
  constructor(cfg) {
    super();
    this.cfg = cfg;
    this.id = cfg.id;
    this.kind = cfg.kind;
    this.label = cfg.label || cfg.kind;
    this.state = 'idle';
    this.message = '';
    this.meter = { up: { bytes: 0, ms: 0 }, down: { bytes: 0, ms: 0 } };
  }
  setState(state, message = '') {
    this.state = state;
    this.message = message;
    this.emit('state', state, message);
  }
  get ready() { return this.state === 'ready'; }
  get maxObject() { return 16 * 1024 * 1024; }
  get parallelUp() { return 4; }
  get parallelDown() { return 6; }
  get capacity() { return this.cfg.quota || null; }
  record(dir, bytes, ms) { const m = this.meter[dir]; m.bytes += bytes; m.ms += ms; }
  // Average throughput seen so far, used to pick the fastest copy when downloading.
  speed(dir = 'down') { const m = this.meter[dir]; return m.ms > 0 ? (m.bytes / m.ms) * 1000 : 0; }
  async connect() { this.setState('ready'); }
  async usage() { return null; }
}

// Read a fetch() body while reporting progress.
export async function readBody(res, onProgress) {
  if (!res.body || !onProgress) {
    const b = new Uint8Array(await res.arrayBuffer());
    onProgress?.(b.length);
    return b;
  }
  const reader = res.body.getReader();
  const parts = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    onProgress(value.length);
  }
  return parts.length === 1 ? parts[0] : concatBytes(...parts);
}

// XMLHttpRequest wrapper — used where we want upload progress events and the
// server handles CORS preflights (Google Drive, S3-compatible buckets).
export function xhr({ method, url, headers = {}, body, signal, onUploadProgress, onDownloadProgress, responseType = 'arraybuffer' }) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open(method, url);
    x.responseType = responseType;
    for (const [k, v] of Object.entries(headers)) x.setRequestHeader(k, v);
    let lastUp = 0, lastDown = 0;
    if (onUploadProgress) x.upload.onprogress = (e) => { onUploadProgress(e.loaded - lastUp); lastUp = e.loaded; };
    if (onDownloadProgress) x.onprogress = (e) => { onDownloadProgress(e.loaded - lastDown); lastDown = e.loaded; };
    x.onload = () => resolve({ status: x.status, response: x.response, header: (n) => x.getResponseHeader(n), uploaded: lastUp });
    x.onerror = () => reject(new StorageError('Network error', { status: 0 }));
    x.ontimeout = () => reject(new StorageError('Request timed out', { status: 0 }));
    if (signal) {
      if (signal.aborted) { reject(new DOMException('Aborted', 'AbortError')); return; }
      signal.addEventListener('abort', () => { x.abort(); reject(new DOMException('Aborted', 'AbortError')); }, { once: true });
    }
    x.send(body ?? null);
  });
}

// Generic retry loop for transient failures (network, 429, 5xx).
export async function withRetry(fn, { signal, attempts = 5, label = 'request' } = {}) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn(i);
    } catch (e) {
      if (isAbort(e) || signal?.aborted) throw e;
      if (e instanceof StorageError && (e.fatal || e.needsAuth)) throw e;
      lastErr = e;
      if (i < attempts - 1) await sleep(e.retryAfterMs || backoff(i), signal);
    }
  }
  throw lastErr || new StorageError(`${label} failed`);
}

// Anchor container: "NKA1" ‖ u32 length ‖ JSON meta ‖ payload
const MAGIC = [0x4e, 0x4b, 0x41, 0x31];
export function packAnchor(meta, payload = new Uint8Array(0)) {
  const json = new TextEncoder().encode(JSON.stringify(meta));
  const head = new Uint8Array(8);
  head.set(MAGIC, 0);
  new DataView(head.buffer).setUint32(4, json.length, false);
  return concatBytes(head, json, payload);
}
export function unpackAnchor(bytes) {
  if (!bytes || bytes.length < 8 || MAGIC.some((m, i) => bytes[i] !== m)) throw new StorageError('Catalog pointer is unreadable');
  const len = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4, false);
  const meta = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + len)));
  return { meta, payload: bytes.subarray(8 + len) };
}
