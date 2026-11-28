// Offline copy: decrypt everything into a folder you pick (an external drive is ideal), keeping your
// folder structure. Runs entirely on this device. Re-running it skips files that are already there.
import { h, formatBytes, formatSpeed, fmtNum } from '../lib/util.js';
import { icon } from '../ui/icons.js';
import { openDialog, toast } from '../ui/components.js';

const safe = (name) => String(name).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+$/, '_').slice(0, 200) || 'Untitled';

export function exportDialog(app) {
  const v = app.v;
  const files = v.liveFiles();
  const bytes = files.reduce((a, f) => a + (f.size || 0), 0);
  const supported = typeof window.showDirectoryPicker === 'function';
  const status = h('div', { style: 'display:grid;gap:8px' });
  let ctrl = null;

  const d = openDialog({
    title: 'Export an offline copy', wide: true,
    body: [
      h('p', null, `Decrypts all ${fmtNum(files.length)} files (${formatBytes(bytes)}) into a folder you choose, as normal files you can open anywhere — no internet, no account, no app needed.`),
      h('div', { class: 'note' }, h('span', { html: icon('info') }), h('div', null, 'Pick a folder on an external drive and keep it somewhere safe at home. Anyone who has that drive can read the files, so treat it like a photo album. Run the export again any time; files already copied are skipped.')),
      supported ? null : h('div', { class: 'note warn' }, h('span', { html: icon('warning') }), h('div', null, 'This browser can’t write to folders. Open your vault in Chrome or Edge on a computer to export everything at once.')),
      status,
    ],
    actions: [
      { label: 'Close', ghost: true, onClick: () => { ctrl?.abort(); return true; } },
      { label: 'Choose folder & export', primary: true, onClick: async ({ button }) => {
        if (!supported) return false;
        let root;
        try { root = await window.showDirectoryPicker({ mode: 'readwrite', id: 'nutcracker-export' }); }
        catch { return false; }
        button.disabled = true;
        ctrl = new AbortController();
        try { await run(app, root, files, status, ctrl.signal); }
        catch (e) { if (e.name !== 'AbortError') toast(e.message, { tone: 'bad' }); }
        finally { button.disabled = false; ctrl = null; }
        return false;
      } },
    ],
  });
  return d;
}

async function run(app, root, files, status, signal) {
  const v = app.v;
  const vaultDir = await root.getDirectoryHandle('Nutcracker', { create: true });
  const dirCache = new Map();
  const dirFor = async (folderId) => {
    if (!folderId) return vaultDir;
    if (dirCache.has(folderId)) return dirCache.get(folderId);
    let dir = vaultDir;
    for (const p of v.pathOf(folderId)) dir = await dir.getDirectoryHandle(safe(p.name), { create: true });
    dirCache.set(folderId, dir);
    return dir;
  };
  const total = files.reduce((a, f) => a + (f.size || 0), 0);
  let done = 0, copied = 0, skipped = 0;
  const started = performance.now();
  const bar = h('div', { class: 'bar gold' }, h('i'));
  const line = h('p', { class: 'mono', style: 'font-size:12.5px;color:var(--ink-2)' });
  const now = h('p', { style: 'font-size:13.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap' });
  status.replaceChildren(bar, now, line);
  const paint = (name) => {
    const secs = (performance.now() - started) / 1000;
    bar.firstChild.style.width = `${total ? Math.min(100, (done / total) * 100).toFixed(1) : 100}%`;
    line.textContent = `${fmtNum(copied + skipped)} of ${fmtNum(files.length)} files · ${formatBytes(done)} of ${formatBytes(total)} · ${formatSpeed(done / Math.max(secs, 0.5))}`;
    if (name) now.textContent = name;
  };
  for (const f of files) {
    if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
    const dir = await dirFor(f.folder);
    const name = safe(f.name);
    try {
      const existing = await dir.getFileHandle(name);
      if ((await existing.getFile()).size === f.size) { skipped++; done += f.size; paint(`Already there: ${f.name}`); continue; }
    } catch {}
    paint(`Decrypting ${f.name}`);
    const handle = await dir.getFileHandle(name, { create: true });
    const w = await handle.createWritable();
    try {
      await app.t.decryptFile(f, { signal, onProgress: () => {}, sink: async (plain) => { await w.write(plain); done += plain.length; paint(); } });
      await w.close();
      copied++;
    } catch (e) {
      await w.abort?.().catch(() => {});
      throw e;
    }
  }
  paint('Finished.');
  now.textContent = `Done — ${fmtNum(copied)} copied, ${fmtNum(skipped)} were already there.`;
  toast('Offline copy finished.');
}
