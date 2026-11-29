// "Keep this device unlocked": the vault key is wrapped by a random key that lives only in this
// browser's database. Normally that key is NON-EXTRACTABLE (script can use it but never read it out).
// Some browsers can't give such a key back later; if that happens here, the key is kept as plain
// bytes instead. Either way it stays in this browser's private storage and is never sent anywhere.
import { te, store, randomBytes } from '../lib/util.js';
import { seal, unseal, aesKey } from '../crypto/core.js';
import { idbGet, idbSet, idbDel } from '../lib/idb.js';

const aad = (id) => te.encode(`nk1|device|${id}`);
const slot = (id) => `trust:${id}`;
// A note that this device should be remembered, so a lost key can be told apart from "never saved".
const note = (id) => `nk.trust.${id}`;
const PLAIN = 'nk.trustPlain'; // set once a locked key has been lost here

async function openRecord(vaultId, r) {
  const key = r.raw ? await aesKey(new Uint8Array(r.raw)) : r.key;
  return unseal(key, new Uint8Array(r.wrapped), aad(vaultId));
}

export async function trustDevice(vaultId, vmk, days = 30) {
  const expires = Date.now() + days * 86400e3;
  let failure;
  for (const plain of store.get(PLAIN) ? [true] : [false, true]) {
    try {
      const raw = plain ? randomBytes(32) : null;
      const key = plain ? await aesKey(raw) : await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      const wrapped = await seal(key, vmk, aad(vaultId));
      await idbSet(slot(vaultId), { ...(plain ? { raw } : { key }), wrapped, expires, since: Date.now() });
      await openRecord(vaultId, await idbGet(slot(vaultId))); // read it back now, not on the next visit
      store.set(note(vaultId), { expires });
      // Ask the browser not to clear this site's storage when space runs low.
      navigator.storage?.persist?.().catch(() => {});
      return;
    } catch (e) { failure = e; }
  }
  throw failure;
}

// → { vmk } when this device is remembered, otherwise { why: 'none' | 'expired' | 'lost' }.
export async function checkTrust(vaultId) {
  const kept = store.get(note(vaultId));
  try {
    const r = await idbGet(slot(vaultId));
    if (r) {
      if (r.expires < Date.now()) { await forgetDevice(vaultId); return { why: 'expired' }; }
      const vmk = await openRecord(vaultId, r);
      if (!kept) store.set(note(vaultId), { expires: r.expires });
      return { vmk };
    }
  } catch {}
  if (!kept) return { why: 'none' };
  if (kept.expires < Date.now()) return { why: 'expired' };
  store.set(PLAIN, true);
  return { why: 'lost' };
}

export async function trustInfo(vaultId) {
  try { const r = await idbGet(slot(vaultId)); return r && r.expires > Date.now() ? { since: r.since, expires: r.expires } : null; } catch { return null; }
}

export async function forgetDevice(vaultId) {
  store.del(note(vaultId));
  await idbDel(slot(vaultId)).catch(() => {});
}
