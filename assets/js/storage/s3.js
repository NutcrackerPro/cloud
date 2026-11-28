// S3-compatible backend — Cloudflare R2 (10 GB free, free downloads, very fast),
// Backblaze B2 (10 GB free), or any S3 bucket. Requests are signed in the browser
// with AWS Signature Version 4; the bucket needs a CORS rule for this site (see docs/SETUP.md).

import { Store, StorageError, withRetry, xhr, readBody } from './base.js';
import { te, hex, uid, sha256Hex } from '../lib/util.js';

const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

async function hmacRaw(key, msg) {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, typeof msg === 'string' ? te.encode(msg) : msg));
}

// Generic SigV4 signer. Returns the headers to send (without Host, which the browser sets).
export async function signV4({ method, url, headers = {}, payloadHash, region, service, accessKeyId, secretAccessKey, datetime }) {
  const u = new URL(url);
  const amzDate = datetime || new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
  const date = amzDate.slice(0, 8);
  const h = { host: u.host, 'x-amz-date': amzDate };
  for (const [k, v] of Object.entries(headers)) h[k.toLowerCase()] = v;
  if (service === 's3') h['x-amz-content-sha256'] = payloadHash;
  const names = Object.keys(h).sort();
  const canonHeaders = names.map((n) => `${n}:${String(h[n]).trim().replace(/\s+/g, ' ')}\n`).join('');
  const signedHeaders = names.join(';');
  const query = [...u.searchParams].map(([k, v]) => [enc(k), enc(v)])
    .sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : a[0] < b[0] ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`).join('&');
  const creq = [method, u.pathname || '/', query, canonHeaders, signedHeaders, payloadHash].join('\n');
  const scope = `${date}/${region}/${service}/aws4_request`;
  const sts = ['AWS4-HMAC-SHA256', amzDate, scope, await sha256Hex(creq)].join('\n');
  let k = await hmacRaw(te.encode(`AWS4${secretAccessKey}`), date);
  k = await hmacRaw(k, region);
  k = await hmacRaw(k, service);
  k = await hmacRaw(k, 'aws4_request');
  const signature = hex(await hmacRaw(k, sts));
  const out = { ...h };
  delete out.host;
  out.authorization = `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return { headers: out, url: `${u.origin}${u.pathname}${query ? `?${query}` : ''}` };
}

export class S3Store extends Store {
  constructor(cfg, ctx) {
    super(cfg);
    this.endpoint = String(cfg.endpoint || '').replace(/\/+$/, '');
    this.region = cfg.region || 'auto';
    this.bucket = cfg.bucket;
    this.prefix = cfg.prefix ?? 'nutcracker/';
    this.vaultId = ctx.vaultId;
  }

  get maxObject() { return 64 * 1024 * 1024; }
  get parallelUp() { return 6; }
  get parallelDown() { return 8; }
  get capacity() { return this.cfg.quota || 10e9; }

  async req(method, key, { body, signal, onUploadProgress, query = '', contentType } = {}) {
    const url = `${this.endpoint}/${this.bucket}/${key.split('/').map(enc).join('/')}${query ? `?${query}` : ''}`;
    const extra = contentType ? { 'content-type': contentType } : {};
    const signed = await signV4({
      method, url, headers: extra, payloadHash: 'UNSIGNED-PAYLOAD', region: this.region, service: 's3',
      accessKeyId: this.cfg.accessKeyId, secretAccessKey: this.cfg.secretAccessKey,
    });
    let r;
    try {
      r = await xhr({ method, url: signed.url, headers: signed.headers, body, signal, onUploadProgress });
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      throw new StorageError('Couldn’t reach the bucket. Check the endpoint and the bucket’s CORS rule.', { status: 0 });
    }
    if (r.status === 403) throw new StorageError('The bucket refused the request — check the access keys.', { status: 403, fatal: true });
    if (r.status === 404 && method !== 'GET' && method !== 'HEAD') throw new StorageError('Bucket not found.', { status: 404, fatal: true });
    return r;
  }

  async connect() {
    if (!this.endpoint || !this.bucket || !this.cfg.accessKeyId || !this.cfg.secretAccessKey) {
      this.setState('error', 'Bucket settings are incomplete.');
      return;
    }
    try {
      const r = await this.req('HEAD', this.anchorKey);
      if (r.status !== 200 && r.status !== 404) throw new StorageError(`Bucket answered ${r.status}.`, { status: r.status });
      this.setState('ready');
    } catch (e) {
      this.setState('error', e.message);
      throw e;
    }
  }

  async put(bytes, { signal, onProgress } = {}) {
    const key = `${this.prefix}c/${uid(16)}`;
    await withRetry(async () => {
      let sent = 0;
      const t0 = performance.now();
      try {
        const r = await this.req('PUT', key, {
          body: bytes, signal, contentType: 'application/octet-stream',
          onUploadProgress: (n) => { const add = Math.max(0, Math.min(n, bytes.length - sent)); sent += add; if (add) onProgress?.(add); },
        });
        if (r.status < 200 || r.status >= 300) throw new StorageError(`Bucket upload failed (${r.status}).`, { status: r.status });
        if (sent < bytes.length) onProgress?.(bytes.length - sent);
        this.record('up', bytes.length, performance.now() - t0);
      } catch (e) {
        if (sent) onProgress?.(-sent);
        throw e;
      }
    }, { signal, label: 'Bucket upload' });
    return { key };
  }

  async get(ref, { signal, onProgress } = {}) {
    return withRetry(async () => {
      let got = 0;
      const t0 = performance.now();
      try {
        const r = await this.req('GET', ref.key, { signal });
        if (r.status === 404) throw new StorageError('That piece is missing from the bucket.', { status: 404, fatal: true });
        if (r.status < 200 || r.status >= 300) throw new StorageError(`Bucket download failed (${r.status}).`, { status: r.status });
        const bytes = new Uint8Array(r.response);
        got = bytes.length;
        onProgress?.(bytes.length);
        this.record('down', bytes.length, performance.now() - t0);
        return bytes;
      } catch (e) {
        if (got) onProgress?.(-got);
        throw e;
      }
    }, { signal, label: 'Bucket download' });
  }

  async del(ref) { try { await this.req('DELETE', ref.key); } catch {} }

  get anchorKey() { return `${this.prefix}anchor-${this.vaultId}`; }

  async readAnchor() {
    const r = await this.req('GET', this.anchorKey);
    if (r.status === 404) return null;
    if (r.status < 200 || r.status >= 300) throw new StorageError(`Bucket read failed (${r.status}).`, { status: r.status });
    return new Uint8Array(r.response);
  }

  async writeAnchor(bytes) {
    await withRetry(async () => {
      const r = await this.req('PUT', this.anchorKey, { body: bytes, contentType: 'application/octet-stream' });
      if (r.status < 200 || r.status >= 300) throw new StorageError(`Bucket write failed (${r.status}).`, { status: r.status });
    }, { label: 'Bucket write' });
    return { key: this.anchorKey };
  }
}

// Kept for the unit test page: the "get-vanilla" vector from AWS's SigV4 test suite.
export async function selfTest() {
  const { headers } = await signV4({
    method: 'GET', url: 'https://example.amazonaws.com/', region: 'us-east-1', service: 'service',
    accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY', datetime: '20150830T123600Z',
    payloadHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  });
  return headers.authorization.endsWith('Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31');
}

export { readBody };
