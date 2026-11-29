// Photos — your albums, then every image and video (All Photos), newest first, grouped by month.
import { h, fmtNum, fmtDate, kindOf, store } from '../../lib/util.js';
import { icon } from '../../ui/icons.js';
import { renderAlbumShelf } from './albums.js';

const when = (f) => f.taken || f.modified || f.created || 0;

export function emptyState(ic, title, text, actions = []) {
  return h('div', { class: 'empty' }, h('span', { class: 'mark', html: icon(ic, 'duo') }), h('h2', null, title), h('p', null, text),
    actions.length ? h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;justify-content:center;margin-top:6px' }, ...actions) : null);
}

export function renderPhotos(app) {
  const media = app.v.liveFiles().filter((f) => ['image', 'video'].includes(kindOf(f.type, f.name))).sort((a, b) => when(b) - when(a));
  const size = app.prefs.photoSize || 'm';
  const root = h('div');

  const seg = h('div', { class: 'segmented', role: 'group', 'aria-label': 'Thumbnail size' }, ...[['s', 'S'], ['m', 'M'], ['l', 'L']].map(([k, label]) => h('button', {
    type: 'button', 'aria-pressed': String(size === k), onclick: () => { app.prefs.photoSize = k; store.set('nk.view', app.prefs); app.render(); },
  }, label)));
  const select = h('button', { class: `btn btn-sm ${app.selecting ? 'btn-primary' : ''}`, type: 'button', onclick: () => {
    if (app.selecting) app.clearSelection(); else { app.selecting = true; app.syncSelectionMarks(); }
    app.render();
  } }, app.selecting ? 'Done' : 'Select');
  const upload = h('button', { class: 'btn btn-sm', type: 'button', html: `${icon('upload')}<span>Add photos</span>`, onclick: () => app.inputs.media.click() });

  root.append(h('div', { class: 'view-head' },
    h('div', null, h('p', { class: 'sub' }, `${fmtNum(media.length)} photos and videos`), h('h1', null, 'Photos')),
    h('div', { class: 'tools' }, media.length ? seg : null, media.length ? select : null, upload)));

  if (media.length || app.v.allAlbums().length) root.append(renderAlbumShelf(app));
  if (media.length) root.append(h('div', { class: 'month-head all-head' }, h('h2', null, 'All Photos'), h('span', null, `${fmtNum(media.length)} ${media.length === 1 ? 'item' : 'items'}`)));

  if (!media.length) {
    root.append(emptyState('photos', 'No photos yet.', 'Add them from your phone or drop a whole folder here. Every picture is sealed before it leaves this device — then you can free up the space.', [
      h('button', { class: 'btn btn-primary', type: 'button', html: `${icon('upload')}<span>Add photos</span>`, onclick: () => app.inputs.media.click() }),
    ]));
    return root;
  }

  const groups = new Map();
  for (const f of media) {
    const d = new Date(when(f));
    const key = `${d.getFullYear()}-${d.getMonth()}`;
    if (!groups.has(key)) groups.set(key, { date: d, items: [] });
    groups.get(key).items.push(f);
  }
  for (const { date, items } of groups.values()) {
    root.append(h('section', { class: 'month' },
      h('div', { class: 'month-head' }, h('h2', null, fmtDate(date, { month: 'long', year: 'numeric' })), h('span', null, `${fmtNum(items.length)} ${items.length === 1 ? 'item' : 'items'}`)),
      h('div', { class: 'pgrid', 'data-size': size }, ...items.map((f) => app.tile(f, () => app.open(f, media))))));
  }
  return root;
}
