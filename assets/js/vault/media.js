// Thumbnails and photo metadata, generated on this device before upload.
// Thumbnails are encrypted too (packed together, see vault.js) — the cloud never sees a preview.

const THUMB_MAX = 400;
const THUMB_QUALITY = 0.78;

function once(el, evt, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { cleanup(); reject(new Error('timeout')); }, ms);
    const ok = () => { cleanup(); resolve(); };
    const bad = () => { cleanup(); reject(new Error('media error')); };
    const cleanup = () => { clearTimeout(t); el.removeEventListener(evt, ok); el.removeEventListener('error', bad); };
    el.addEventListener(evt, ok, { once: true });
    el.addEventListener('error', bad, { once: true });
  });
}

function canvasJpeg(source, w, h, max = THUMB_MAX) {
  const scale = Math.min(1, max / Math.max(w, h));
  const cw = Math.max(1, Math.round(w * scale));
  const ch = Math.max(1, Math.round(h * scale));
  const c = document.createElement('canvas');
  c.width = cw;
  c.height = ch;
  const ctx = c.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, cw, ch);
  return new Promise((resolve) => c.toBlob((b) => resolve(b), 'image/jpeg', THUMB_QUALITY));
}

// A picture from this device, shrunk for use as an album cover.
export async function coverImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    if (!img.naturalWidth) return null;
    const blob = await canvasJpeg(img, img.naturalWidth, img.naturalHeight, 720);
    return blob ? new Uint8Array(await blob.arrayBuffer()) : null;
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function imageInfo(file) {
  if (file.size > 120e6) return null;
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    const w = img.naturalWidth, h = img.naturalHeight;
    if (!w || !h) return null;
    const blob = await canvasJpeg(img, w, h);
    return { thumb: blob ? new Uint8Array(await blob.arrayBuffer()) : null, w, h };
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function videoInfo(file) {
  const url = URL.createObjectURL(file);
  const v = document.createElement('video');
  v.muted = true;
  v.playsInline = true;
  v.preload = 'metadata';
  v.src = url;
  try {
    await once(v, 'loadedmetadata', 10000);
    const dur = isFinite(v.duration) ? v.duration : null;
    const w = v.videoWidth, h = v.videoHeight;
    let thumb = null;
    if (w && h) {
      v.currentTime = Math.min(1, (dur || 2) / 10);
      try {
        await once(v, 'seeked', 8000);
        const blob = await canvasJpeg(v, w, h);
        thumb = blob ? new Uint8Array(await blob.arrayBuffer()) : null;
      } catch {}
    }
    return { thumb, w, h, dur };
  } catch {
    return null;
  } finally {
    v.removeAttribute('src');
    v.load();
    URL.revokeObjectURL(url);
  }
}

// JPEG EXIF DateTimeOriginal, so photos sort by when they were taken.
async function exifTaken(file) {
  if (!/\.jpe?g$/i.test(file.name) && file.type !== 'image/jpeg') return null;
  try {
    const v = new DataView(await file.slice(0, 256 * 1024).arrayBuffer());
    if (v.getUint16(0) !== 0xffd8) return null;
    let o = 2;
    while (o + 10 < v.byteLength) {
      const marker = v.getUint16(o);
      const len = v.getUint16(o + 2);
      if (marker === 0xffe1 && v.getUint32(o + 4) === 0x45786966) return parseTiff(v, o + 10);
      if ((marker & 0xff00) !== 0xff00) return null;
      o += 2 + len;
    }
  } catch {}
  return null;
}

function parseTiff(v, t) {
  const le = v.getUint16(t) === 0x4949;
  const u16 = (p) => v.getUint16(p, le);
  const u32 = (p) => v.getUint32(p, le);
  const str = (p, n) => { let s = ''; for (let i = 0; i < n; i++) { const c = v.getUint8(p + i); if (!c) break; s += String.fromCharCode(c); } return s; };
  const entries = (ifd) => { const n = u16(ifd); const out = []; for (let i = 0; i < n; i++) out.push(ifd + 2 + i * 12); return out; };
  let exifIfd = null, modified = null, original = null;
  for (const e of entries(t + u32(t + 4))) {
    const tag = u16(e);
    if (tag === 0x8769) exifIfd = t + u32(e + 8);
    if (tag === 0x0132) modified = str(t + u32(e + 8), 19);
  }
  if (exifIfd) for (const e of entries(exifIfd)) if (u16(e) === 0x9003) original = str(t + u32(e + 8), 19);
  const m = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/.exec(original || modified || '');
  if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
  return Number.isFinite(d) && d > 0 ? d : null;
}

export async function describeMedia(file) {
  const type = file.type || '';
  if (type.startsWith('image/') || /\.(jpe?g|png|gif|webp|avif|heic|heif|bmp)$/i.test(file.name)) {
    const [info, taken] = await Promise.all([imageInfo(file), exifTaken(file)]);
    return info || taken ? { ...(info || {}), taken } : null;
  }
  if (type.startsWith('video/') || /\.(mp4|mov|m4v|webm)$/i.test(file.name)) return videoInfo(file);
  return null;
}
