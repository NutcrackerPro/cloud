// Trash — restorable for 30 days, then the pieces are deleted and the keys destroyed.
import { h, formatBytes, relTime, fmtNum, kindOf } from '../../lib/util.js';
import { icon, fileIcon } from '../../ui/icons.js';
import { confirmDialog, openMenu, toast } from '../../ui/components.js';
import { TRASH_TTL } from '../../vault/vault.js';
import { emptyState } from './photos.js';

export function renderTrash(app) {
  const v = app.v;
  const folders = v.allFolders().filter((f) => f.deleted && !v.folder(f.parent)?.deleted);
  const files = v.allFiles().filter((f) => f.deleted && !v.folder(f.folder)?.deleted).sort((a, b) => b.deleted - a.deleted);
  const total = files.reduce((a, f) => a + (f.size || 0), 0);
  const root = h('div');
  const empty = h('button', { class: 'btn btn-sm btn-danger', type: 'button', html: `${icon('trash')}<span>Empty trash</span>`, onclick: async () => {
    if (!(await confirmDialog({ title: 'Empty the trash?', message: 'Everything here is deleted from storage and its keys are destroyed. This can’t be undone.', confirm: 'Delete forever', danger: true }))) return;
    v.emptyTrash();
    toast('Trash emptied.');
  } });
  root.append(h('div', { class: 'view-head' },
    h('div', null, h('p', { class: 'sub' }, `${fmtNum(files.length + folders.length)} items · ${formatBytes(total)} · kept for 30 days`), h('h1', null, 'Trash')),
    h('div', { class: 'tools' }, files.length || folders.length ? empty : null)));
  if (!files.length && !folders.length) {
    root.append(emptyState('trash', 'Nothing in the trash.', 'Deleted files wait here for 30 days, then they’re removed for good — pieces deleted, keys destroyed.'));
    return root;
  }
  const list = h('div', { class: 'flist' });
  const left = (ts) => {
    const days = Math.max(0, Math.ceil((ts + TRASH_TTL - Date.now()) / 86400e3));
    return `${days} ${days === 1 ? 'day' : 'days'} left`;
  };
  for (const f of folders) {
    list.append(h('div', { class: 'frow', dataset: { id: f.id } },
      h('span', { class: 'c-check' }),
      h('span', { class: 'ico folder', html: icon('folder', 'duo') }),
      h('div', { class: 'name' }, h('b', null, f.name), h('small', null, `Folder · deleted ${relTime(f.deleted)}`)),
      h('span', { class: 'meta c-size' }, 'Folder'),
      h('span', { class: 'meta c-date' }, left(f.deleted)),
      h('button', { class: 'btn btn-ghost btn-icon btn-sm', type: 'button', 'aria-label': 'More', html: icon('more'), onclick: (e) => { e.stopPropagation(); openMenu(e.currentTarget, [
        { label: 'Restore', icon: 'restore', onClick: () => { v.restoreFolder(f.id); toast('Folder restored.'); } },
        { label: 'Delete forever', icon: 'trash', danger: true, onClick: async () => { if (await confirmDialog({ title: `Delete “${f.name}” forever?`, message: 'The folder and everything in it are removed from storage. This can’t be undone.', confirm: 'Delete forever', danger: true })) v.purgeFolder(f.id); } },
      ]); } })));
  }
  for (const f of files) {
    const kind = kindOf(f.type, f.name);
    list.append(h('div', { class: 'frow', dataset: { id: f.id }, onclick: () => app.toggleSelect(f.id) },
      h('label', { class: 'check c-check', onclick: (e) => e.stopPropagation() }, h('input', { type: 'checkbox', onchange: () => app.toggleSelect(f.id), checked: app.selection.has(f.id) })),
      h('span', { class: 'ico', html: icon(fileIcon(kind), 'duo') }),
      h('div', { class: 'name' }, h('b', null, f.name), h('small', null, `${formatBytes(f.size)} · deleted ${relTime(f.deleted)}`)),
      h('span', { class: 'meta c-size' }, formatBytes(f.size)),
      h('span', { class: 'meta c-date' }, left(f.deleted)),
      h('button', { class: 'btn btn-ghost btn-icon btn-sm', type: 'button', 'aria-label': 'More', html: icon('more'), onclick: (e) => { e.stopPropagation(); openMenu(e.currentTarget, [
        { label: 'Restore', icon: 'restore', onClick: () => { v.restore([f.id]); toast('Restored.'); } },
        { label: 'Delete forever', icon: 'trash', danger: true, onClick: async () => { if (await confirmDialog({ title: `Delete “${f.name}” forever?`, message: 'Its pieces are removed from storage and its key is destroyed. This can’t be undone.', confirm: 'Delete forever', danger: true })) v.purge([f.id]); } },
      ]); } })));
  }
  root.append(list);
  return root;
}
