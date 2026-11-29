// Albums — named groups of photos and files, like a phone's photo albums.
// All Photos always shows everything; an album is a view onto some of it.
import { h, fmtNum, kindOf } from '../../lib/util.js';
import { icon } from '../../ui/icons.js';
import { openDialog, promptDialog, confirmDialog, toast } from '../../ui/components.js';
import { emptyState } from './photos.js';

const plural = (n, one, many = `${one}s`) => `${fmtNum(n)} ${n === 1 ? one : many}`;
const when = (f) => f.taken || f.modified || f.created || 0;

// Newest picture in the album, for its cover.
function coverFile(app, id) {
  return app.v.albumFiles(id).filter((f) => f.thumb || ['image', 'video'].includes(kindOf(f.type, f.name))).sort((a, b) => when(b) - when(a))[0] || null;
}

function cover(app, id, cls = 'album-cover') {
  const inside = app.v.albumFiles(id);
  const music = inside.length && inside.every((x) => kindOf(x.type, x.name) === 'audio');
  const box = h('span', { class: cls, html: icon(music ? 'music' : 'photos', 'duo') });
  const f = coverFile(app, id);
  if (f) {
    app.v.thumbs.url(f).then((url) => {
      if (!url) return;
      const img = h('img', { alt: '', decoding: 'async', src: url });
      box.replaceChildren(img);
    }).catch(() => {});
  }
  return box;
}

/* ---------- "Where should these go?" ---------- */

// Applies an album choice to an upload batch: finished files join now, the rest join as they finish.
export function applyAlbum(app, batch, albumId) {
  const done = [...batch.existing];
  for (const job of batch.jobs) {
    if (job.fileId && app.v.file(job.fileId)) done.push(job.fileId);
    else job.albums = [...new Set([...(job.albums || []), albumId])];
  }
  if (done.length) app.v.addToAlbum(done, albumId);
  else { const a = app.v.album(albumId); if (a) { a.touched = Date.now(); app.v.changed(); } }
}

// Picker: an existing album, a new one, or nothing (keep it in All Photos). Resolves to an album id or null.
export function pickAlbum(app, { title, keepLabel = 'Keep in All Photos', intro } = {}) {
  return new Promise((resolve) => {
    let picked = null;
    const name = h('input', { class: 'input', placeholder: 'New album name', 'aria-label': 'New album name', maxlength: '80', autocapitalize: 'words' });
    const create = h('button', { class: 'btn btn-primary', type: 'button', html: `${icon('plus')}<span>Create</span>` });
    const makeNew = () => {
      const n = name.value.trim();
      if (!n) { name.focus(); return; }
      picked = app.v.createAlbum(n);
      d.close('picked');
    };
    create.addEventListener('click', makeNew);
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); makeNew(); } });

    const albums = app.v.allAlbums();
    const list = albums.length ? h('div', { class: 'album-pick', role: 'list' }, ...albums.map((a) => h('button', {
      type: 'button', class: 'album-row', role: 'listitem',
      onclick: () => { picked = a.id; d.close('picked'); },
    }, cover(app, a.id, 'album-thumb'), h('span', { class: 'album-row-text' }, h('strong', null, a.name), h('small', null, plural(app.v.albumFiles(a.id).length, 'item'))), h('span', { class: 'album-row-go', html: icon('chevron-right') })))) : null;

    const d = openDialog({
      title,
      className: 'album-dlg',
      body: [
        intro ? h('p', { class: 'muted' }, intro) : null,
        list,
        h('div', { class: 'album-new' }, h('span', { class: 'label' }, albums.length ? 'Or a new album' : 'New album'), h('div', { class: 'album-new-row' }, name, create)),
      ],
      actions: [{ label: keepLabel, ghost: true, value: null }],
      onClose: () => resolve(picked),
    });
  });
}

// Shown right after you choose things to upload. The upload carries on underneath.
export async function askAlbumForBatch(app, batch) {
  const n = batch.jobs.length + batch.existing.length;
  if (!n) return;
  const albumId = await pickAlbum(app, {
    title: `Put ${n === 1 ? 'it' : `these ${fmtNum(n)}`} in an album?`,
    intro: 'Your upload has already started. Everything also stays in All Photos.',
  });
  if (!albumId) return;
  applyAlbum(app, batch, albumId);
  const a = app.v.album(albumId);
  const pending = batch.jobs.filter((j) => !j.fileId).length;
  toast(pending ? `Adding to “${a?.name}” as each one finishes uploading.` : `Added to “${a?.name}”.`, {
    action: 'Open', onAction: () => { location.hash = `#/album/${albumId}`; },
  });
}

// Selection bar → "Album".
export async function addSelectionToAlbum(app, ids) {
  const files = ids.filter((id) => app.v.file(id));
  if (!files.length) { toast('Pick files or photos — folders can’t go in albums.'); return; }
  const albumId = await pickAlbum(app, { title: `Add ${plural(files.length, 'item')} to an album`, keepLabel: 'Cancel' });
  if (!albumId) return;
  const added = app.v.addToAlbum(files, albumId);
  app.clearSelection();
  const a = app.v.album(albumId);
  toast(added ? `Added ${plural(added, 'item')} to “${a?.name}”.` : `Already in “${a?.name}”.`, { action: 'Open', onAction: () => { location.hash = `#/album/${albumId}`; } });
}

/* ---------- Album shelf on the Photos page ---------- */

export function renderAlbumShelf(app) {
  const albums = app.v.allAlbums();
  const add = h('button', { class: 'album-card album-card-new', type: 'button', onclick: async () => {
    const n = await promptDialog({ title: 'New album', label: 'Album name', placeholder: 'e.g. Japan 2026', confirm: 'Create' });
    if (n) { const id = app.v.createAlbum(n); location.hash = `#/album/${id}`; }
  } }, h('span', { class: 'album-cover', html: icon('plus') }), h('strong', null, 'New album'), h('small', null, ' '));
  return h('section', { class: 'albums' },
    h('div', { class: 'month-head' }, h('h2', null, 'Albums'), h('span', null, albums.length ? plural(albums.length, 'album') : 'None yet')),
    h('div', { class: 'album-shelf' },
      ...albums.map((a) => h('a', { class: 'album-card', href: `#/album/${a.id}` },
        cover(app, a.id), h('strong', null, a.name), h('small', null, plural(app.v.albumFiles(a.id).length, 'item')))),
      add));
}

/* ---------- One album ---------- */

export function renderAlbum(app, id) {
  const a = app.v.album(id);
  if (!a) {
    return emptyState('photos', 'This album is gone.', 'It may have been deleted on another device. The photos in it are still in All Photos.', [
      h('a', { class: 'btn btn-primary', href: '#/photos' }, 'Back to Photos'),
    ]);
  }
  const items = app.v.albumFiles(id).sort((x, y) => when(y) - when(x));
  const size = app.prefs.photoSize || 'm';
  const back = h('a', { class: 'btn btn-sm btn-ghost', href: '#/photos', html: `${icon('chevron-left')}<span>Photos</span>` });
  const addFiles = h('button', { class: 'btn btn-sm btn-primary', type: 'button', html: `${icon('upload')}<span>Add files</span>`, onclick: () => app.inputs.files.click() });
  const more = h('button', { class: 'btn btn-sm btn-icon', type: 'button', 'aria-label': 'Album options', html: icon('more'), onclick: async (e) => {
    const { openMenu } = await import('../../ui/components.js');
    openMenu(e.currentTarget, [
      { label: 'Rename album', icon: 'edit', onClick: async () => { const n = await promptDialog({ title: 'Rename album', label: 'Album name', value: a.name, confirm: 'Rename' }); if (n) app.v.renameAlbum(id, n); } },
      { label: 'Delete album', icon: 'trash', danger: true, onClick: async () => {
        if (!(await confirmDialog({ title: `Delete “${a.name}”?`, message: 'Only the album goes. Every photo and file in it stays in your vault and in All Photos.', confirm: 'Delete album', danger: true }))) return;
        app.v.deleteAlbum(id);
        location.hash = '#/photos';
        toast(`Deleted the album “${a.name}”. Its photos are still in All Photos.`);
      } },
    ]);
  } });
  const select = h('button', { class: `btn btn-sm ${app.selecting ? 'btn-primary' : ''}`, type: 'button', onclick: () => {
    if (app.selecting) app.clearSelection(); else { app.selecting = true; app.syncSelectionMarks(); }
    app.render();
  } }, app.selecting ? 'Done' : 'Select');

  const root = h('div');
  root.append(h('div', { class: 'view-head' },
    h('div', null, h('p', { class: 'sub' }, h('span', null, back)), h('h1', null, a.name), h('p', { class: 'sub' }, plural(items.length, 'item'))),
    h('div', { class: 'tools' }, items.length ? select : null, addFiles, more)));
  if (!items.length) {
    root.append(emptyState('photos', 'Nothing in this album yet.', 'Add files straight into it, or go to Photos or Files, tap Select, pick some, and choose Album.', [
      h('button', { class: 'btn btn-primary', type: 'button', html: `${icon('upload')}<span>Add files</span>`, onclick: () => app.inputs.files.click() }),
    ]));
    return root;
  }
  root.append(h('div', { class: 'pgrid', 'data-size': size }, ...items.map((f) => app.tile(f, () => app.open(f, items)))));
  return root;
}
