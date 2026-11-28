// Tiny synthesized sounds (no audio files). Off by default; the toggle lives on the front door.
import { store } from '../lib/util.js';

let ctx = null;
const ac = () => {
  if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
};

export const sound = {
  get on() { return store.get('nk.sound', false) === true; },
  set on(v) { store.set('nk.sound', Boolean(v)); if (v) { try { ac(); } catch {} } },
};

// A dry "crack" followed by a soft low knock — the shell giving way.
export function playCrack() {
  if (!sound.on) return;
  try {
    const a = ac();
    const t = a.currentTime + 0.01;
    const len = Math.floor(0.22 * a.sampleRate);
    const buf = a.createBuffer(1, len, a.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      const env = (1 - i / len) ** 7;
      d[i] = (Math.random() * 2 - 1) * env * (i % 89 < 4 ? 1 : 0.5);
    }
    const src = a.createBufferSource();
    src.buffer = buf;
    const hp = a.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 1700;
    const g = a.createGain();
    g.gain.value = 0.42;
    src.connect(hp).connect(g).connect(a.destination);
    src.start(t);

    const o = a.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(150, t + 0.03);
    o.frequency.exponentialRampToValueAtTime(52, t + 0.32);
    const og = a.createGain();
    og.gain.setValueAtTime(0.0001, t + 0.03);
    og.gain.exponentialRampToValueAtTime(0.45, t + 0.045);
    og.gain.exponentialRampToValueAtTime(0.0001, t + 0.42);
    o.connect(og).connect(a.destination);
    o.start(t + 0.03);
    o.stop(t + 0.45);

    [880, 1320, 1760].forEach((f, i) => {
      const s = a.createOscillator();
      s.type = 'sine';
      const st = t + 0.16 + i * 0.07;
      s.frequency.setValueAtTime(f, st);
      s.frequency.exponentialRampToValueAtTime(f * 1.5, st + 0.12);
      const sg = a.createGain();
      sg.gain.setValueAtTime(0.0001, st);
      sg.gain.exponentialRampToValueAtTime(0.05, st + 0.01);
      sg.gain.exponentialRampToValueAtTime(0.0001, st + 0.14);
      s.connect(sg).connect(a.destination);
      s.start(st);
      s.stop(st + 0.16);
    });
  } catch {}
}

// Two soft notes when a batch of uploads finishes.
export function playDone() {
  if (!sound.on) return;
  try {
    const a = ac();
    const t = a.currentTime + 0.01;
    [659.25, 987.77].forEach((f, i) => {
      const o = a.createOscillator();
      o.type = 'triangle';
      o.frequency.value = f;
      const g = a.createGain();
      const st = t + i * 0.11;
      g.gain.setValueAtTime(0.0001, st);
      g.gain.exponentialRampToValueAtTime(0.08, st + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, st + 0.5);
      o.connect(g).connect(a.destination);
      o.start(st);
      o.stop(st + 0.55);
    });
  } catch {}
}
