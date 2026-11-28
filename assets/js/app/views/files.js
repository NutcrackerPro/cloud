// Files — folders and files, list or grid. Also powers Starred and Search.
import { h, formatBytes, fmtDate, fmtNum, kindOf, store } from '../../lib/util.js';
import { icon, fileIcon } from '../../ui/icons.js';
import { openMenu, promptDialog } from '../../ui/components.js';
import { emptyState } from './photos.js';

const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
const SORTS = {
  name: byName,
  date: (a, b) => (b.created || 0) - (a.created || 0),
  size: (a, b) => (b.size || 0) - (a.size || 0),
};
const SORT_LABEL = { name: 'Name', date: 'Date added', size: 'Size' };
const PREVIEWABLE = ['image', 'video', 'audio', 'pdf', 'doc'];

export function renderFiles(app, { folder = null, starred = false, query = '' } = {}) {
  const v = app.v;
  let folders = [], files = [], title, sub, crumbs = null;
  if (query) {
    const q = query.toLowerCase();
    folders = v.allFolders().filter((f) => !f.deleted && f.name.toLowerCase().includes(q));
    files = v.liveFiles().filter((f) => f.name.toLowerCase().includes(q));
    title = 'Search';
    sub = `${fmtNum(folders.length + files.length)} results for “${query}”`;
  } else if (starred) {
    files = v.liveFiles().filter((f) => f.starred);
    title = 'Starred';
    sub = `${fmtNum(files.length)} starred ${files.length === 1 ? 'file' : 'files'}${v.mirrorPolicy === 'starred' && v.mirror ? ` · backed up in ${v.mirror.label}` : ''}`;
  } else {
    const current = folder ? v.folder(folder) : null;
    if (folder && (!current || current.deleted)) { setTimeout(() => { location.hash = '#/files'; }); return h('div'); }
    ({ folders, files } = v.childrenOf(folder));
    title = current ? current.name : 'Files';
    const bytes = files.reduce((a, f) => a + (f.size || 0), 0);
    sub = `${fmtNum(folders.length)} ${folders.length === 1 ? 'folder' : 'folders'} · ${fmtNum(files.length)} ${files.length === 1 ? 'file' : 'files'} · ${formatBytes(bytes)}`;
    if (current) {
      crumbs = h('nav', { class: 'crumbs', 'aria-label': 'Folder path' },
        h('button', { type: 'button', onclick: () => { location.hash = '#/files'; } }, 'Files'),
        ...v.pathOf(folder).flatMap((p, i, arr) => [
          h('span', { html: icon('chevron-right') }),
          i === arr.length - 1 ? h('span', null, p.name) : h('button', { type: 'button', onclick: () => { location.hash = `#/files/${p.id}`; } }, p.name),
        ]));
    }
  }
  folders.sort(byName);
  files.sort(SORTS[app.prefs.sort] || byName);
  const previewList = files.filter((f) => PREVIEWABLE.includes(kindOf(f.type, f.name)));

  const root = h('div');
  const tools = h('div', { class: 'tools' });
  if (!query && !starred) {
    tools.append(h('button', { class: 'btn btn-sm', type: 'button', html: `${icon('folder-plus')}<span>New folder</span>`, onclick: async () => {
      const name = await promptDialog({ title: 'New folder', label: 'Folder name', placeholder: 'Holidays 2026', confirm: 'Create' });
      if (name) v.createFolder(name, folder);
    } }));
  }
  tools.append(
    h('button', { class: 'btn btn-sm', type: 'button', html: `${icon('list')}<span>${SORT_LABEL[app.prefs.sort] || 'Name'}</span>`, onclick: (e) => openMenu(e.currentTarget, Object.keys(SORTS).map((k) => ({
      label: `Sort by ${SORT_LABEL[k].toLowerCase()}`, icon: app.prefs.sort === k ? 'check' : undefined, onClick: () => { app.prefs.sort = k; store.set('nk.view', app.prefs); app.render(); },
    }))) }),
    h('div', { class: 'segmented', role: 'group', 'aria-label': 'Layout' },
      h('button', { type: 'button', 'aria-pressed': String(app.prefs.filesView !== 'grid'), 'aria-label': 'List', html: icon('list'), onclick: () => { app.prefs.filesView = 'list'; store.set('nk.view', app.prefs); app.render(); } }),
      h('button', { type: 'button', 'aria-pressed': String(app.prefs.filesView === 'grid'), 'aria-label': 'Grid', html: icon('grid'), onclick: () => { app.prefs.filesView = 'grid'; store.set('nk.view', app.prefs); app.render(); } })));
  if (!query && !starred) tools.append(h('button', { class: 'btn btn-sm btn-primary', type: 'button', html: `${icon('upload')}<span>Upload</span>`, onclick: (e) => app.uploadMenu(e.currentTarget) }));

  root.append(h('div', { class: 'view-head' }, h('div', null, crumbs, h('p', { class: 'sub' }, sub), h('h1', null, title)), tools));

  if (!folders.length && !files.length) {
    if (query) root.append(emptyState('search', 'Nothing matches.', `No file or folder is named like “${query}”. Search looks at names only — contents stay encrypted.`));
    else if (starred) root.append(emptyState('star', 'No starred files.', 'Star the files you could never replace. If you turn on backup copies for starred files, they get a second home with another company.'));
    else root.append(emptyState('folder-open', folder ? 'This folder is empty.' : 'No files yet.', 'Drop files or whole folders anywhere on this page. They’re encrypted before they leave this device.', [
      h('button', { class: 'btn btn-primary', type: 'button', html: `${icon('upload')}<span>Choose files</span>`, onclick: () => app.inputs.files.click() }),
      h('button', { class: 'btn', type: 'button', html: `${icon('folder')}<span>Upload a folder</span>`, onclick: () => app.inputs.folder.click() }),
    ]));
    return root;
  }

  if (app.prefs.filesView === 'grid') {
    root.append(h('div', { class: 'fgrid' }, ...folders.map((f) => folderCard(app, f)), ...files.map((f) => fileCard(app, f, previewList))));
  } else {
    root.append(h('div', { class: 'flist', role: 'list' },
      h('div', { class: 'frow head', role: 'presentation' }, h('span', { class: 'c-check' }), h('span'), h('span', null, 'Name'), h('span', { class: 'c-size' }, 'Size'), h('span', { class: 'c-date' }, 'Added'), h('span')),
      ...folders.map((f) => folderRow(app, f, query)),
      ...files.map((f) => fileRow(app, f, previewList, query))));
  }
  return root;
}

function folderMenu(app, f, anchor) {
  openMenu(anchor, [
    { label: 'Open', icon: 'folder-open', onClick: () => { location.hash = `#/files/${f.id}`; } },
    { label: 'Rename', icon: 'edit', onClick: async () => { const n = await promptDialog({ title: 'Rename folder', label: 'Name', value: f.name, confirm: 'Rename' }); if (n) app.v.renameFolder(f.id, n); } },
    { label: 'Move to…', icon: 'move', onClick: async () => (await import('../dialogs.js')).moveDialog(app, [f.id]) },
    '-',
    { label: 'Move to trash', icon: 'trash', danger: true, onClick: () => app.trashItems([f.id]) },
  ]);
}

function dropTarget(el, folderId) {
  el.dataset.dropFolder = folderId;
  el.addEventListener('dragenter', () => el.classList.add('over'));
  el.addEventListener('dragleave', (e) => { if (!el.contains(e.relatedTarget)) el.classList.remove('over'); });
  el.addEventListener('drop', () => el.classList.remove('over'));
}

function folderRow(app, f, query) {
  const kids = app.v.childrenOf(f.id);
  const n = kids.files.length + kids.folders.length;
  const where = query ? app.v.pathOf(f.parent).map((p) => p.name).join(' / ') || 'Files' : null;
  const row = h('div', { class: 'frow', role: 'listitem', tabindex: '0', dataset: { id: f.id } },
    h('span', { class: 'c-check' }),
    h('span', { class: 'ico folder', html: icon('folder', 'duo') }),
    h('div', { class: 'name' }, h('b', null, f.name), h('small', null, where ? `In ${where}` : `${fmtNum(n)} ${n === 1 ? 'item' : 'items'}`)),
    h('span', { class: 'meta c-size' }, `${fmtNum(n)} ${n === 1 ? 'item' : 'items'}`),
    h('span', { class: 'meta c-date' }, fmtDate(f.created)),
    h('button', { class: 'btn btn-ghost btn-icon btn-sm', type: 'button', 'aria-label': 'Folder actions', html: icon('more'), onclick: (e) => { e.stopPropagation(); folderMenu(app, f, e.currentTarget); } }));
  row.addEventListener('click', () => { location.hash = `#/files/${f.id}`; });
  row.addEventListener('keydown', (e) => { if (e.key === 'Enter') row.click(); });
  row.addEventListener('contextmenu', (e) => { e.preventDefault(); folderMenu(app, f, row); });
  dropTarget(row, f.id);
  return row;
}

function fileRow(app, f, previewList, query) {
  const kind = kindOf(f.type, f.name);
  const ico = h('span', { class: 'ico', html: icon(fileIcon(kind), 'duo') });
  const where = query ? app.v.pathOf(f.folder).map((p) => p.name).join(' / ') || 'Files' : null;
  const row = h('div', { class: `frow${app.selection.has(f.id) ? ' selected' : ''}`, role: 'listitem', tabindex: '0', dataset: { id: f.id } },
    h('label', { class: 'check c-check', onclick: (e) => e.stopPropagation() }, h('input', { type: 'checkbox', 'aria-label': `Select ${f.name}`, checked: app.selection.has(f.id), onchange: () => app.toggleSelect(f.id) })),
    ico,
    h('div', { class: 'name' }, h('b', null, f.name, f.starred ? h('span', { html: icon('star', 'fill fav-i') }) : null), h('small', null, where ? `In ${where} · ${formatBytes(f.size)}` : `${formatBytes(f.size)} · ${fmtDate(f.created)}`)),
    h('span', { class: 'meta c-size' }, formatBytes(f.size)),
    h('span', { class: 'meta c-date' }, fmtDate(f.created)),
    h('button', { class: 'btn btn-ghost btn-icon btn-sm', type: 'button', 'aria-label': 'File actions', html: icon('more'), onclick: (e) => { e.stopPropagation(); app.fileMenu(e.currentTarget, f.id); } }));
  row.addEventListener('click', () => (app.selecting ? app.toggleSelect(f.id) : app.open(f, previewList)));
  row.addEventListener('keydown', (e) => { if (e.key === 'Enter') row.click(); });
  row.addEventListener('contextmenu', (e) => { e.preventDefault(); app.fileMenu(row, f.id); });
  if (f.thumb) {
    row._load = async () => { const url = await app.v.thumbs.url(f).catch(() => null); if (url) ico.replaceChildren(h('img', { src: url, alt: '' })); };
    app.io.observe(row);
  }
  return row;
}

function folderCard(app, f) {
  const kids = app.v.childrenOf(f.id);
  const n = kids.files.length + kids.folders.length;
  const card = h('div', { class: 'fcard', tabindex: '0', dataset: { id: f.id } },
    h('div', { class: 'thumb folder', html: icon('folder', 'duo') }),
    h('div', { class: 'cap' }, h('b', null, f.name), h('small', null, `${fmtNum(n)} ${n === 1 ? 'item' : 'items'}`)));
  card.addEventListener('click', () => { location.hash = `#/files/${f.id}`; });
  card.addEventListener('contextmenu', (e) => { e.preventDefault(); folderMenu(app, f, card); });
  dropTarget(card, f.id);
  return card;
}

function fileCard(app, f, previewList) {
  const kind = kindOf(f.type, f.name);
  const thumb = h('div', { class: 'thumb', html: icon(fileIcon(kind), 'duo') });
  const card = h('div', { class: `fcard${app.selection.has(f.id) ? ' selected' : ''}`, tabindex: '0', dataset: { id: f.id } },
    thumb, h('div', { class: 'cap' }, h('b', null, f.name), h('small', null, formatBytes(f.size))));
  card.addEventListener('click', () => (app.selecting ? app.toggleSelect(f.id) : app.open(f, previewList)));
  card.addEventListener('contextmenu', (e) => { e.preventDefault(); app.fileMenu(card, f.id); });
  if (f.thumb) {
    card._load = async () => { const url = await app.v.thumbs.url(f).catch(() => null); if (url) thumb.replaceChildren(h('img', { src: url, alt: '' })); };
    app.io.observe(card);
  }
  return card;
}
