// Cryptographic primitives. Everything here runs on the user's device.
//
//   Password hashing : Argon2id (RFC 9106) — 128 MiB memory, 3 passes (username + password)
//   Encryption       : AES-256-GCM (authenticated) via the browser's WebCrypto
//   Key derivation   : HKDF-SHA-256 (RFC 5869)
//   File chunks      : STREAM construction — nonce = 7-byte prefix ‖ 32-bit counter ‖ last-chunk flag,
//                      so chunks cannot be reordered, dropped or truncated without detection.

import { te, randomBytes, concatBytes } from '../lib/util.js';

export const KDF_DEFAULT = { alg: 'argon2id', m: 131072, t: 3, p: 1 }; // m in KiB → 128 MiB (the vault file is public, so make guessing costly)

export class IntegrityError extends Error {
  constructor(message) { super(message); this.name = 'IntegrityError'; }
}

/* ---------- Argon2id (worker first, main thread as a fallback) ---------- */

let worker = null;
let seq = 0;
const pending = new Map();

function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL('./argon-worker.js', import.meta.url));
  worker.onmessage = (e) => {
    const { id, ok, out, error } = e.data;
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    ok ? p.resolve(new Uint8Array(out)) : p.reject(new Error(error));
  };
  worker.onerror = () => {
    for (const p of pending.values()) p.reject(new Error('worker-failed'));
    pending.clear();
    worker = null;
  };
  return worker;
}

let mainArgon = null;
function loadArgonOnMainThread() {
  if (!mainArgon) {
    mainArgon = new Promise((resolve, reject) => {
      if (window.hashwasm?.argon2id) return resolve(window.hashwasm);
      const s = document.createElement('script');
      s.src = new URL('../../vendor/argon2.umd.min.js', import.meta.url).href;
      s.onload = () => (window.hashwasm?.argon2id ? resolve(window.hashwasm) : reject(new Error('Argon2 did not load')));
      s.onerror = () => reject(new Error('Argon2 could not be loaded'));
      document.head.append(s);
    });
  }
  return mainArgon;
}

export function checkKdf(kdf) {
  const ok = kdf && kdf.alg === 'argon2id' && kdf.m >= 19456 && kdf.m <= 1048576 && kdf.t >= 1 && kdf.t <= 12 && kdf.p >= 1 && kdf.p <= 8;
  if (!ok) throw new Error('This vault uses key-derivation settings Nutcracker does not accept.');
}

export async function argon2id(passwordBytes, salt, { m, t, p }) {
  try {
    const w = getWorker();
    const id = ++seq;
    return await new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      w.postMessage({ id, password: passwordBytes, salt, m, t, p });
    });
  } catch (err) {
    const hw = await loadArgonOnMainThread();
    return hw.argon2id({ password: passwordBytes, salt, parallelism: p, iterations: t, memorySize: m, hashLength: 32, outputType: 'binary' });
  }
}

/* ---------- Keys ---------- */

export const aesKey = (raw, usages = ['encrypt', 'decrypt']) =>
  crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, usages);

export async function hkdf(ikm, salt, info, bits = 256) {
  const base = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info: te.encode(info) }, base, bits));
}

export const hmacKey = (raw) => crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
export const hmac = async (key, data) => new Uint8Array(await crypto.subtle.sign('HMAC', key, data));

/* ---------- Sealing small blobs: iv(12) ‖ ciphertext ‖ tag(16) ---------- */

export async function seal(key, plaintext, aad) {
  const iv = randomBytes(12);
  const params = { name: 'AES-GCM', iv };
  if (aad) params.additionalData = aad;
  const ct = new Uint8Array(await crypto.subtle.encrypt(params, key, plaintext));
  return concatBytes(iv, ct);
}

export async function unseal(key, packed, aad) {
  const params = { name: 'AES-GCM', iv: packed.subarray(0, 12) };
  if (aad) params.additionalData = aad;
  try {
    return new Uint8Array(await crypto.subtle.decrypt(params, key, packed.subarray(12)));
  } catch {
    throw new IntegrityError('Decryption failed: wrong key or damaged data.');
  }
}

/* ---------- File chunks (STREAM) ---------- */

export function chunkNonce(prefix, index, last) {
  const n = new Uint8Array(12);
  n.set(prefix.subarray(0, 7), 0);
  n[7] = (index >>> 24) & 255;
  n[8] = (index >>> 16) & 255;
  n[9] = (index >>> 8) & 255;
  n[10] = index & 255;
  n[11] = last ? 1 : 0;
  return n;
}

export async function encryptChunk(key, prefix, index, last, plaintext, aad) {
  return new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: chunkNonce(prefix, index, last), additionalData: aad }, key, plaintext));
}

export async function decryptChunk(key, prefix, index, last, ciphertext, aad) {
  try {
    return new Uint8Array(await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: chunkNonce(prefix, index, last), additionalData: aad }, key, ciphertext));
  } catch {
    throw new IntegrityError(`Piece ${index + 1} failed its integrity check.`);
  }
}

/* ---------- Compression (used for the catalog and pairing links) ---------- */

async function pipe(bytes, transform) {
  const stream = new Blob([bytes]).stream().pipeThrough(transform);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
export const gzip = (bytes) => pipe(bytes, new CompressionStream('gzip'));
export const gunzip = (bytes) => pipe(bytes, new DecompressionStream('gzip'));
