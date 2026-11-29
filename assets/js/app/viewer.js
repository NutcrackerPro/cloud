// Full-screen viewer: decrypts on this device, shows the thumbnail while the full file arrives,
// arrows / swipe to move between items.
import { h, formatBytes, fmtDate, kindOf } from '../lib/util.js';
import { icon, fileIcon } from '../ui/icons.js';
import { toast } from '../ui/components.js';
import { music } from '../ui/music.js';
import { forPhotos, shareFile, sharePhotos } from './save-photos.js';

const TEXT_MAX = 2e6;
const PREVIEW_MAX = { image: 300e6, video: 1.5e9, audio: 600e6, pdf: 300e6, doc: TEXT_MAX };

export function openViewer(app, list, startId) {
  let index = Math.max(0, list.findIndex((f) => f.id === startId));
  let ctrl = null;
  let url = null;
  let infoOpen = false;
  let player = null; // the video or song on screen
  let turn = 0; // goes up on every move; a slower, older load sees it and gives up
  let onScreen = null; // { id, file } once the photo or video being viewed has fully arrived

  // On iPhone the share menu ("Save Image") has to open straight from the tap.
  async function download() {
    const f = list[index];
    if (forPhotos(f) && onScreen?.id === f.id) {
      if ((await sharePhotos([onScreen.file])) !== 'failed') return;
    }
    app.downloadFile(f);
  }

  const title = h('div', { class: 'title' });
  const stage = h('div', { class: 'viewer-stage' });
  const starBtn = h('button', { class: 'btn btn-icon', type: 'button', 'aria-label': 'Star' });
  const bar = h('div', { class: 'viewer-bar' },
    h('button', { class: 'btn btn-icon', type: 'button', 'aria-label': 'Close', html: icon('x'), onclick: () => close() }),
    title,
    starBtn,
    h('button', { class: 'btn btn-icon', type: 'button', 'aria-label': 'Details', html: icon('info'), onclick: () => { infoOpen = !infoOpen; renderInfo(); } }),
    h('button', { class: 'btn btn-icon', type: 'button', 'aria-label': 'Download', html: icon('download'), onclick: () => download() }),
    h('button', { class: 'btn btn-icon', type: 'button', 'aria-label': 'Move to trash', html: icon('trash'), onclick: () => { const f = list[index]; app.trashItems([f.id]); list.splice(index, 1); if (!list.length) close(); else show(Math.min(index, list.length - 1)); } }));
  const el = h('div', { class: 'viewer', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Viewer' }, bar, stage);
  const prev = h('button', { class: 'viewer-nav prev', type: 'button', 'aria-label': 'Previous', html: icon('chevron-left'), onclick: () => show(index - 1) });
  const next = h('button', { class: 'viewer-nav next', type: 'button', 'aria-label': 'Next', html: icon('chevron-right'), onclick: () => show(index + 1) });
  document.body.append(el);
  document.documentElement.style.overflow = 'hidden';

  const onKey = (e) => {
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowLeft') show(index - 1);
    else if (e.key === 'ArrowRight') show(index + 1);
  };
  addEventListener('keydown', onKey);

  let sx = null, sy = 0;
  stage.addEventListener('touchstart', (e) => { sx = e.touches[0].clientX; sy = e.touches[0].clientY; }, { passive: true });
  stage.addEventListener('touchend', (e) => {
    if (sx === null) return;
    const dx = e.changedTouches[0].clientX - sx, dy = e.changedTouches[0].clientY - sy;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) show(index + (dx < 0 ? 1 : -1));
    else if (dy > 110 && Math.abs(dy) > Math.abs(dx) * 1.5) close();
    sx = null;
  });

  // Stop sound and picture for real: a video taken off the screen can otherwise keep playing.
  function cleanupMedia() {
    turn++;
    ctrl?.abort();
    ctrl = null;
    for (const m of new Set([player, ...el.querySelectorAll('video, audio')])) {
      if (!m) continue;
      try { m.pause(); m.removeAttribute('src'); m.load(); } catch {}
    }
    player = null;
    onScreen = null;
    if (url) URL.revokeObjectURL(url);
    url = null;
  }

  function close() {
    cleanupMedia();
    music.release();
    removeEventListener('keydown', onKey);
    el.remove();
    document.documentElement.style.overflow = '';
  }

  function renderInfo() {
    stage.querySelector('.viewer-info')?.remove();
    if (!infoOpen) return;
    const f = list[index];
    const row = (k, val) => (val ? h('div', null, h('dt', null, k), h('dd', null, val)) : null);
    const pieces = f.chunks?.length || 0;
    const where = Object.keys(f.chunks?.[0] || {}).map((id) => app.v.stores.get(id)?.label || id).join(' + ');
    stage.append(h('dl', { class: 'viewer-info' },
      row('Name', f.name), row('Size', formatBytes(f.size)), row('Type', f.type || '—'),
      row('Taken', f.taken ? fmtDate(f.taken, { dateStyle: 'medium', timeStyle: 'short' }) : null),
      row('Added', fmtDate(f.created, { dateStyle: 'medium', timeStyle: 'short' })),
      row('Dimensions', f.w && f.h ? `${f.w} × ${f.h}` : null),
      row('Folder', app.v.pathOf(f.folder).map((p) => p.name).join(' / ') || 'Files'),
      row('Stored in', `${where} · ${pieces} encrypted ${pieces === 1 ? 'piece' : 'pieces'}`),
      row('Encryption', 'AES-256-GCM, own 256-bit key')));
  }

  async function show(i) {
    if (i < 0 || i >= list.length) return;
    index = i;
    cleanupMedia();
    const mine = turn;
    const f = list[index];
    const kind = kindOf(f.type, f.name);
    if (kind !== 'video' && kind !== 'audio') music.release();
    title.replaceChildren(h('b', null, f.name), h('small', null, `${formatBytes(f.size)} · ${fmtDate(f.taken || f.created)}`));
    starBtn.innerHTML = icon('star', f.starred ? 'fill' : '');
    starBtn.classList.toggle('on', Boolean(f.starred));
    starBtn.onclick = () => { app.v.star([f.id], !f.starred); starBtn.innerHTML = icon('star', f.starred ? 'fill' : ''); starBtn.classList.toggle('on', Boolean(f.starred)); };
    stage.replaceChildren();
    if (list.length > 1) stage.append(prev, next);
    prev.hidden = index === 0;
    next.hidden = index === list.length - 1;

    if (!PREVIEW_MAX[kind] || f.size > PREVIEW_MAX[kind]) {
      stage.prepend(h('div', { class: 'viewer-other' }, h('span', { html: icon(fileIcon(kind), 'duo') }),
        h('p', null, f.size > (PREVIEW_MAX[kind] || 0) && PREVIEW_MAX[kind] ? 'Too large to preview here.' : 'No preview for this kind of file.'),
        h('button', { class: 'btn', type: 'button', html: `${icon('download')}<span>Download ${formatBytes(f.size)}</span>`, onclick: () => app.downloadFile(f) })));
      renderInfo();
      return;
    }

    const thumbUrl = await app.v.thumbs.url(f).catch(() => null);
    if (mine !== turn) return;
    const placeholder = thumbUrl ? h('img', { class: 'blur', src: thumbUrl, alt: '' }) : null;
    const barEl = h('div', { class: 'bar' }, h('i'));
    const label = h('span', null, 'Opening');
    const loader = h('div', { class: 'viewer-load' }, label, barEl);
    if (placeholder) stage.prepend(placeholder);
    stage.append(loader);
    renderInfo();

    ctrl = new AbortController();
    const total = f.size + 16 * (f.chunks?.length || 1);
    let got = 0;
    try {
      const blob = await app.t.read(f.id, {
        signal: ctrl.signal,
        onProgress: (d) => { got += d; barEl.firstChild.style.width = `${Math.min(100, (got / total) * 100).toFixed(1)}%`; label.textContent = `Downloading from Telegram · ${formatBytes(got)} of ${formatBytes(total)}`; },
      });
      if (mine !== turn) return;
      if (forPhotos(f)) onScreen = { id: f.id, file: shareFile(blob, f.name, f.type) };
      url = URL.createObjectURL(blob);
      let media;
      if (kind === 'image') {
        media = h('img', { src: url, alt: f.name, draggable: 'false' });
        await media.decode().catch(() => {});
      } else if (kind === 'video') media = h('video', { src: url, controls: true, autoplay: true, playsinline: true });
      else if (kind === 'audio') media = h('audio', { src: url, controls: true, autoplay: true });
      else if (kind === 'pdf') media = h('iframe', { src: url, title: f.name });
      else media = h('pre', null, await blob.text());
      if (mine !== turn) return;
      loader.remove();
      placeholder?.remove();
      stage.prepend(media);
      if (kind === 'video' || kind === 'audio') {
        player = media;
        media.addEventListener('play', () => music.hold());
      }
    } catch (e) {
      if (e.name === 'AbortError' || mine !== turn) return;
      loader.remove();
      stage.prepend(h('div', { class: 'viewer-other' }, h('span', { html: icon('warning-circle', 'duo') }), h('p', null, e.message || 'Couldn’t open this file.'),
        h('button', { class: 'btn', type: 'button', onclick: () => show(index) }, 'Try again')));
      toast(e.message || 'Couldn’t open this file.', { tone: 'bad' });
    }
  }

  show(index);
}
