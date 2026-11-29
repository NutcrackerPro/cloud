// "Keep this device unlocked": the vault key is wrapped by a random, NON-EXTRACTABLE key that
// lives only in this browser's database. Script can use it but can never read it out.
import { te } from '../lib/util.js';
import { seal, unseal } from '../crypto/core.js';
import { idbGet, idbSet, idbDel } from '../lib/idb.js';

const aad = (id) => te.encode(`nk1|device|${id}`);

export async function trustDevice(vaultId, vmk, days = 30) {
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const wrapped = await seal(key, vmk, aad(vaultId));
  await idbSet(`trust:${vaultId}`, { key, wrapped, expires: Date.now() + days * 86400e3, since: Date.now() });
  // Ask the browser not to clear this site's storage when space runs low.
  navigator.storage?.persist?.().catch(() => {});
}

export async function trustedVmk(vaultId) {
  try {
    const r = await idbGet(`trust:${vaultId}`);
    if (!r) return null;
    if (r.expires < Date.now()) { await idbDel(`trust:${vaultId}`); return null; }
    return await unseal(r.key, r.wrapped instanceof Uint8Array ? r.wrapped : new Uint8Array(r.wrapped), aad(vaultId));
  } catch {
    return null;
  }
}

export async function trustInfo(vaultId) {
  try { const r = await idbGet(`trust:${vaultId}`); return r && r.expires > Date.now() ? { since: r.since, expires: r.expires } : null; } catch { return null; }
}

export const forgetDevice = (vaultId) => idbDel(`trust:${vaultId}`).catch(() => {});
