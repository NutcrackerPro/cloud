// Keeps uploads and downloads going when you switch apps or lock the phone.
//
// Web apps on iPhone are frozen in the background — except while they play sound. So while files are
// moving, Nutcracker plays silence on a loop and shows the progress on the lock screen, like a song.
// It also stops the screen dimming while the app is open. It all switches off the moment transfers end.
// Side effect worth knowing: like any audio, it pauses music from other apps while it runs.
// iPhone can still pause it (more so from a home-screen icon), so on return we say what happened.
import { formatBytes } from '../lib/util.js';
import { toast } from './components.js';

const MOBILE = /iPhone|iPad|Android/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Mac/.test(navigator.userAgent));
const PREF = 'nk.bgTransfers';
const ARTWORK = [{ src: new URL('assets/img/icon-512.png', document.baseURI).href, sizes: '512x512', type: 'image/png' }];

// Two seconds of 8 kHz, 8-bit silence (~16 KB), as a WAV.
function silentWav(seconds = 2, rate = 8000) {
  const n = seconds * rate;
  const buf = new ArrayBuffer(44 + n);
  const v = new DataView(buf);
  const ascii = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  ascii(0, 'RIFF'); v.setUint32(4, 36 + n, true); ascii(8, 'WAVE'); ascii(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true);
  ascii(36, 'data'); v.setUint32(40, n, true);
  new Uint8Array(buf, 44).fill(128);
  return new Blob([buf], { type: 'audio/wav' });
}

const RETRYABLE = /reach|network|timed out|answering|load failed|fetch|connection|offline/i;

export class KeepAlive {
  constructor(transfers) {
    this.t = transfers;
    this.on = false;
    this.primed = false;
    this.audio = null;
    this.lock = null;
    this.timer = 0;
    this.userPaused = false;
    let stored = null;
    try { stored = localStorage.getItem(PREF); } catch {}
    this.enabled = stored === null ? MOBILE : stored === '1';

    // iPhone only lets a page start sound from a tap, so get the player ready on the first tap.
    const prime = () => this.prime();
    document.addEventListener('pointerdown', prime, { capture: true, passive: true });
    document.addEventListener('keydown', prime, { capture: true });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        this.away = MOBILE && this.busy ? { at: Date.now(), marks: this.t.active.map((j) => [j, j.done || 0]) } : null;
        return;
      }
      this.report();
      if (this.on) this.wake();
      // Back in the app: anything that failed while the phone was asleep gets another go.
      for (const j of this.t.jobs) if (j.state === 'error' && RETRYABLE.test(j.error || '')) this.t.retry(j);
    });
    transfers.on('update', () => this.update());
    transfers.on('idle', () => this.update());
  }

  // Back in the app after being away during transfers: did they carry on?
  report() {
    const away = this.away;
    this.away = null;
    if (!away) return;
    const secs = (Date.now() - away.at) / 1000;
    const moved = away.marks.reduce((a, [j, done]) => a + Math.max(0, (j.done || 0) - done), 0);
    if (moved > 0 && secs >= 10) toast(`Kept going while you were away: ${formatBytes(moved)} more.`, { duration: 9000 });
    else if (moved === 0 && secs >= 90) toast('Your phone paused the transfers while you were away. They’re carrying on now.', { duration: 9000 });
  }

  setEnabled(on) {
    this.enabled = Boolean(on);
    try { localStorage.setItem(PREF, on ? '1' : '0'); } catch {}
    if (on) this.prime();
    this.update();
  }

  player() {
    if (!this.audio) {
      const a = new Audio();
      a.loop = true;
      a.preload = 'auto';
      a.setAttribute('playsinline', '');
      a.src = URL.createObjectURL(silentWav());
      this.audio = a;
    }
    return this.audio;
  }

  prime() {
    if (this.primed || !this.enabled) return;
    const a = this.player();
    const p = a.play();
    if (p) p.then(() => { this.primed = true; if (!this.on) a.pause(); }).catch(() => {});
  }

  get busy() { return this.t.active.length > 0; }

  update() {
    const want = this.enabled && this.busy && !this.userPaused;
    if (want && !this.on) this.start();
    else if (!want && this.on) this.stop();
    if (!this.busy) this.userPaused = false;
  }

  start() {
    this.on = true;
    this.player().play().catch(() => {});
    this.wake();
    const ms = navigator.mediaSession;
    if (ms) {
      try {
        ms.setActionHandler('pause', () => { this.userPaused = true; this.stop(); });
        ms.setActionHandler('play', () => { this.userPaused = false; this.update(); });
      } catch {}
    }
    this.progress();
    clearInterval(this.timer);
    this.timer = setInterval(() => this.progress(), 2000);
  }

  stop() {
    this.on = false;
    clearInterval(this.timer);
    this.audio?.pause();
    try { this.lock?.release(); } catch {}
    this.lock = null;
    const ms = navigator.mediaSession;
    if (ms) { try { ms.metadata = null; ms.playbackState = 'none'; } catch {} }
  }

  async wake() {
    if (!('wakeLock' in navigator) || document.hidden || this.lock) return;
    try {
      this.lock = await navigator.wakeLock.request('screen');
      this.lock.addEventListener('release', () => { this.lock = null; });
    } catch { this.lock = null; }
  }

  progress() {
    const ms = navigator.mediaSession;
    if (!ms || typeof MediaMetadata === 'undefined') return;
    const active = this.t.active;
    const total = active.reduce((a, j) => a + (j.total || j.size || 0), 0);
    const done = active.reduce((a, j) => a + (j.done || 0), 0);
    const ups = active.filter((j) => j.kind === 'up').length;
    const downs = active.filter((j) => j.kind === 'down').length;
    const pct = total ? Math.floor((done / total) * 100) : 0;
    const what = ups && downs ? `Moving ${active.length} files` : ups ? `Uploading ${ups} ${ups === 1 ? 'file' : 'files'}` : downs ? `Downloading ${downs} ${downs === 1 ? 'file' : 'files'}` : 'Making backup copies';
    try {
      ms.metadata = new MediaMetadata({ title: `${what} · ${pct}%`, artist: 'Nutcracker', album: 'Keep this running — it’s working', artwork: ARTWORK });
      ms.playbackState = 'playing';
    } catch {}
  }
}

export const backgroundCapable = MOBILE;
