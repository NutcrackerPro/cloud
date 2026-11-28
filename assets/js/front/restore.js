// Restore a vault on a brand-new device from a file, with no other device needed:
//   • the catalog pinned in your Telegram vault channel (nk-anchor-….bin) — it carries the encrypted vault header
//   • a saved vault.json
//   • a text file containing a pairing link
// Everything in these files is encrypted; your password is still needed to open the vault.
import { parseHeader, decodePairing } from '../crypto/header.js';
import { unpackAnchor } from '../storage/base.js';

const isAnchor = (b) => b.length > 8 && b[0] === 0x4e && b[1] === 0x4b && b[2] === 0x41 && b[3] === 0x31; // "NKA1"

export async function headerFromFile(file) {
  if (!file || !file.size) throw new Error('That file is empty.');
  if (file.size > 64 * 1024 * 1024) throw new Error('That file is too large to be a vault file.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (isAnchor(bytes)) {
    let meta;
    try { ({ meta } = unpackAnchor(bytes)); } catch { throw new Error('That Telegram file is damaged. Try the pinned file again.'); }
    if (!meta.header) throw new Error('That file is an older catalog without a vault header. Use the pinned one.');
    return parseHeader(meta.header);
  }
  const text = new TextDecoder().decode(bytes.subarray(0, 512 * 1024));
  try { return parseHeader(text); } catch {}
  const m = /pair=([A-Za-z0-9_-]+)/.exec(text);
  if (m) {
    try { return await decodePairing(m[1]); } catch {}
  }
  throw new Error('That isn’t a Nutcracker vault file. Use the pinned file from your Telegram vault channel.');
}
