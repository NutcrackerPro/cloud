// Background music. On by default; browsers only allow sound after the first click or key press,
// so it starts then, fading in. Your choice is remembered on this device.
import { store } from '../lib/util.js';

const SRC = 'assets/audio/free-bird.mp3';
const VOLUME = 0.42;
const subs = new Set();
let audio = null;
let graph = null;
let armed = false;
let held = false;

const notify = () => subs.forEach((fn) => { try { fn(); } catch {} });

function ensureAudio() {
  if (audio) return audio;
  audio = new Audio(SRC);
  audio.loop = true;
  audio.preload = 'auto';
  audio.addEventListener('play', notify);
  audio.addEventListener('pause', notify);
  audio.addEventListener('playing', notify);
  return audio;
}

// A Web Audio gain node gives smooth fades everywhere (iOS ignores <audio>.volume).
function gainNode() {
  if (graph) return graph.gain;
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    const ctx = new Ctx();
    const src = ctx.createMediaElementSource(ensureAudio());
    const gain = ctx.createGain();
    gain.gain.value = 0;
    src.connect(gain).connect(ctx.destination);
    graph = { ctx, gain };
    return gain;
  } catch {
    return null;
  }
}

function fadeTo(value, seconds) {
  const g = gainNode();
  if (g && graph) {
    if (graph.ctx.state === 'suspended') graph.ctx.resume();
    const t = graph.ctx.currentTime;
    g.gain.cancelScheduledValues(t);
    g.gain.setValueAtTime(g.gain.value, t);
    g.gain.linearRampToValueAtTime(value, t + seconds);
  } else if (audio) {
    audio.volume = value;
  }
  return new Promise((r) => setTimeout(r, seconds * 1000));
}

function armOnGesture() {
  if (armed) return;
  armed = true;
  const go = (e) => {
    if (e.target?.closest?.('#music, .music-btn')) return; // the toggle handles itself
    cleanup();
    if (music.wanted) music.play();
  };
  const cleanup = () => { armed = false; removeEventListener('pointerdown', go, true); removeEventListener('keydown', go, true); };
  addEventListener('pointerdown', go, true);
  addEventListener('keydown', go, true);
}

export const music = {
  title: 'Free Bird',
  get wanted() { return store.get('nk.music', true) !== false; },
  get playing() { return Boolean(audio && !audio.paused); },
  subscribe(fn) { subs.add(fn); fn(); return () => subs.delete(fn); },

  async play() {
    store.set('nk.music', true);
    const a = ensureAudio();
    gainNode();
    try {
      if (graph?.ctx.state === 'suspended') await graph.ctx.resume();
      await a.play();
      fadeTo(VOLUME, 1.8);
    } catch {
      armOnGesture(); // autoplay blocked until the first interaction
    }
    notify();
  },

  async pause() {
    store.set('nk.music', false);
    if (audio && !audio.paused) { await fadeTo(0, 0.6); audio.pause(); }
    notify();
  },

  toggle() { return this.playing ? this.pause() : this.play(); },

  // While a video or song plays in the viewer, the background music steps aside. Your setting stays.
  async hold() {
    if (held || !audio || audio.paused) return;
    held = true;
    await fadeTo(0, 0.4);
    if (held) audio.pause();
    notify();
  },

  async release() {
    if (!held) return;
    held = false;
    if (!this.wanted) return;
    try { await audio.play(); fadeTo(VOLUME, 1.2); } catch {}
    notify();
  },

  // Called once on load: honour the saved preference.
  start() { if (this.wanted) { this.play(); } else notify(); },
};
