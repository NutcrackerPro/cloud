// The vault header ("vault.json").
//
// It is safe to publish: it only holds a random salt, the Argon2id settings, and the
// vault master key (VMK) wrapped — i.e. encrypted — once per unlock method:
//   slots.password  AES-GCM( Argon2id(password, salt) , VMK )
//   slots.recovery  AES-GCM( HKDF(240-bit recovery key) , VMK )
//   slots.google    AES-GCM( HKDF(256-bit secret in your Google Drive app folder) , VMK )   (optional)
// plus `boot`, the storage settings (bot tokens, bucket keys…) encrypted under the VMK,
// and `mac`, an HMAC over the whole header so tampering is detected after unlock.

import { te, td, randomBytes, b64, unb64, b64url, unb64url, base32Encode, base32Decode } from '../lib/util.js';
import { argon2id, aesKey, hkdf, hmacKey, hmac, seal, unseal, gzip, gunzip, KDF_DEFAULT, checkKdf } from './core.js';

export const FORMAT = 'nutcracker-vault';

export class WrongSecret extends Error {
  constructor(message) { super(message); this.name = 'WrongSecret'; }
}

const slotAad = (id, slot) => te.encode(`nk1|slot|${slot}|${id}`);
const bootAad = (id) => te.encode(`nk1|boot|${id}`);

// Username + password sign-in. The username is mixed into what Argon2id hashes, so it acts as a
// second secret: the published vault file can't be tested against passwords without it too.
// NUL can't be typed, so the join is unambiguous. Vaults made before usernames ("login" unset) use
// the password alone.
export const normalizeUsername = (u) => String(u || '').normalize('NFKC').trim().toLowerCase();
export const usesUsername = (header) => header?.login === 'username';
function loginSecret(header, password, username) {
  if (!usesUsername(header)) return password;
  const user = normalizeUsername(username);
  if (!user) throw new WrongSecret('Enter your username.');
  return `nk-user\u0000${user}\u0000${password}`;
}

async function passwordKek(password, kdf) {
  checkKdf(kdf);
  const raw = await argon2id(te.encode(password.normalize('NFKC')), unb64(kdf.salt), kdf);
  return aesKey(raw);
}
const secretKek = async (secret, id, label) => aesKey(await hkdf(secret, te.encode(id), `nk1 ${label}`));

export async function deriveKeys(vmk, id) {
  const salt = te.encode(id);
  return {
    index: await aesKey(await hkdf(vmk, salt, 'nk1 index')),
    boot: await aesKey(await hkdf(vmk, salt, 'nk1 boot')),
    mac: await hmacKey(await hkdf(vmk, salt, 'nk1 header-mac')),
  };
}

function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}

async function sign(header, keys) {
  const { mac, ...rest } = header;
  header.mac = b64(await hmac(keys.mac, te.encode(canonical(rest))));
  return header;
}

export async function verify(header, keys) {
  const { mac, ...rest } = header;
  if (!mac) return false;
  return crypto.subtle.verify('HMAC', keys.mac, unb64(mac), te.encode(canonical(rest)));
}

const clone = (h) => JSON.parse(JSON.stringify(h));
const bump = (h) => { h.rev = (h.rev || 0) + 1; h.updated = Date.now(); return h; };

export function formatRecovery(bytes) {
  return base32Encode(bytes).match(/.{1,4}/g).join('-');
}

export async function createHeader({ username, password, boot, kdf = KDF_DEFAULT }) {
  const id = b64url(randomBytes(16));
  const vmk = randomBytes(32);
  const recovery = randomBytes(30); // 240 bits → 48 characters
  const now = Date.now();
  const header = {
    format: FORMAT, v: 1, id, rev: 1, created: now, updated: now,
    kdf: { alg: 'argon2id', salt: b64(randomBytes(16)), m: kdf.m, t: kdf.t, p: kdf.p },
    slots: {},
    boot: null,
  };
  if (username !== undefined) header.login = 'username';
  header.slots.password = b64(await seal(await passwordKek(loginSecret(header, password, username), header.kdf), vmk, slotAad(id, 'password')));
  header.slots.recovery = b64(await seal(await secretKek(recovery, id, 'recovery'), vmk, slotAad(id, 'recovery')));
  const keys = await deriveKeys(vmk, id);
  header.boot = b64(await seal(keys.boot, te.encode(JSON.stringify(boot)), bootAad(id)));
  await sign(header, keys);
  return { header, vmk, keys, recoveryText: formatRecovery(recovery) };
}

export async function unlockWithPassword(header, password, username) {
  const kek = await passwordKek(loginSecret(header, password, username), header.kdf);
  try { return await unseal(kek, unb64(header.slots.password), slotAad(header.id, 'password')); }
  catch { throw new WrongSecret(usesUsername(header) ? 'That username and password don’t open this vault.' : 'That password doesn’t open this vault.'); }
}

export async function unlockWithRecovery(header, text) {
  let bytes;
  try { bytes = base32Decode(text); } catch (e) { throw new WrongSecret(e.message); }
  if (bytes.length !== 30) throw new WrongSecret('A recovery key is 48 characters, in 12 groups of four.');
  try { return await unseal(await secretKek(bytes, header.id, 'recovery'), unb64(header.slots.recovery), slotAad(header.id, 'recovery')); }
  catch { throw new WrongSecret('That recovery key doesn’t match this vault.'); }
}

export async function unlockWithGoogle(header, secret) {
  if (!header.slots.google) throw new WrongSecret('Google sign-in isn’t switched on for this vault.');
  try { return await unseal(await secretKek(secret, header.id, 'google'), unb64(header.slots.google), slotAad(header.id, 'google')); }
  catch { throw new WrongSecret('This Google account’s key doesn’t match this vault.'); }
}

// After any unlock: derive working keys, verify the header was not tampered with, read storage settings.
export async function openHeader(header, vmk) {
  const keys = await deriveKeys(vmk, header.id);
  if (!(await verify(header, keys))) {
    throw new Error('This vault file has been altered since it was created. Nutcracker refused to open it.');
  }
  const boot = JSON.parse(td.decode(await unseal(keys.boot, unb64(header.boot), bootAad(header.id))));
  return { keys, boot };
}

export async function withBoot(header, keys, boot) {
  const h = bump(clone(header));
  h.boot = b64(await seal(keys.boot, te.encode(JSON.stringify(boot)), bootAad(h.id)));
  return sign(h, keys);
}

export async function withPassword(header, vmk, keys, newPassword, username) {
  const h = bump(clone(header));
  h.kdf = { ...h.kdf, salt: b64(randomBytes(16)) };
  h.slots.password = b64(await seal(await passwordKek(loginSecret(h, newPassword, username), h.kdf), vmk, slotAad(h.id, 'password')));
  return sign(h, keys);
}

export async function withNewRecovery(header, vmk, keys) {
  const h = bump(clone(header));
  const recovery = randomBytes(30);
  h.slots.recovery = b64(await seal(await secretKek(recovery, h.id, 'recovery'), vmk, slotAad(h.id, 'recovery')));
  return { header: await sign(h, keys), recoveryText: formatRecovery(recovery) };
}

export async function withGoogle(header, vmk, keys, secret) {
  const h = bump(clone(header));
  if (secret) h.slots.google = b64(await seal(await secretKek(secret, h.id, 'google'), vmk, slotAad(h.id, 'google')));
  else delete h.slots.google;
  return sign(h, keys);
}

export function parseHeader(input) {
  const h = typeof input === 'string' ? JSON.parse(input) : input;
  if (!h || h.format !== FORMAT || h.v !== 1 || !h.id || !h.kdf || !h.slots?.password || !h.boot || !h.mac) {
    throw new Error('That isn’t a Nutcracker vault file.');
  }
  return h;
}

export const serializeHeader = (h) => `${JSON.stringify(h, null, 2)}\n`;

// Pairing: the whole (already encrypted) header travels in a link fragment, which browsers never send to a server.
export async function encodePairing(header) {
  return b64url(await gzip(te.encode(JSON.stringify(header))));
}
export async function decodePairing(text) {
  return parseHeader(td.decode(await gunzip(unb64url(text.trim()))));
}
