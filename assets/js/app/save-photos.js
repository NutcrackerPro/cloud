// Saving into the iPhone's Photos app. iPhone won't let a website put a picture there by itself; the
// one way is the share menu, where "Save Image" / "Save Video" does it. A website may only open that
// menu straight from a tap, so: a picture already on screen opens it at once, and anything else is
// downloaded first and then waits behind a "Save to Photos" button.
import { h, kindOf } from '../lib/util.js';
import { icon } from '../ui/icons.js';
import { toast } from '../ui/components.js';

export const IOS = /iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Mac/.test(navigator.userAgent));

// Should this file go to Photos (rather than an ordinary download)?
export const forPhotos = (f) => IOS && typeof navigator.canShare === 'function' && ['image', 'video'].includes(kindOf(f.type, f.name));

export const shareFile = (blob, name, type) => new File([blob], name, { type: blob.type || type || 'application/octet-stream' });

// Opens the share menu. Call it directly from a tap. → 'done' | 'closed' (menu dismissed) | 'failed'
export function sharePhotos(files) {
  if (!navigator.canShare?.({ files })) return Promise.resolve('failed');
  return navigator.share({ files }).then(() => 'done', (e) => (e?.name === 'AbortError' ? 'closed' : 'failed'));
}

const waiting = new Map(); // file id → File, downloaded and ready
let bar = null;

const isVideo = (file) => file.type.startsWith('video/');

// The words the iPhone's share menu uses, in the phone's language.
function menuLabel(files) {
  const n = files.length;
  const zh = /^zh/i.test(navigator.language);
  const videos = files.every(isVideo), images = !files.some(isVideo);
  if (n === 1) return videos ? (zh ? '保存视频' : 'Save Video') : (zh ? '保存图像' : 'Save Image');
  if (images) return zh ? `保存${n}张图像` : `Save ${n} Images`;
  if (videos) return zh ? `保存${n}个视频` : `Save ${n} Videos`;
  return zh ? `保存${n}项` : `Save ${n} Items`;
}

function draw() {
  if (!waiting.size) { bar?.remove(); bar = null; return; }
  if (!bar) { bar = h('div', { class: 'savebar', role: 'status' }); document.body.append(bar); }
  const files = [...waiting.values()];
  const n = files.length;
  bar.replaceChildren(
    h('div', { class: 'savebar-text' }, h('strong', null, n > 1 ? `${n} ready to save` : 'Ready to save'), h('small', null, `In the menu, choose “${menuLabel(files)}”.`)),
    h('button', { class: 'btn btn-primary btn-sm', type: 'button', html: `${icon('download')}<span>Save to Photos</span>`, onclick: async () => {
      const result = await sharePhotos(files);
      if (result === 'done') { waiting.clear(); draw(); }
      else if (result === 'failed') toast('The share menu didn’t open. Try saving fewer at once.', { tone: 'bad' });
    } }),
    h('button', { class: 'btn btn-ghost btn-icon btn-sm', type: 'button', 'aria-label': 'Dismiss', html: icon('x'), onclick: () => { waiting.clear(); draw(); } }));
}

export function addToSave(id, file) {
  waiting.set(id, file);
  draw();
}

export function clearToSave() {
  waiting.clear();
  draw();
}
