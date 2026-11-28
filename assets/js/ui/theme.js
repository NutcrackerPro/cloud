// Themes: six palettes + any accent colour. Prefs live in the encrypted catalog (synced to every
// device) and are mirrored to this device so the front door matches before you unlock.
import { store } from '../lib/util.js';

export const THEMES = {
  vault: { name: 'Vault', mode: 'dark', bg: '#0b0d11', bg2: '#12151b', ink: '#f3efe7', accent: '#c9a86a' },
  midnight: { name: 'Midnight', mode: 'dark', bg: '#070c1c', bg2: '#0d1428', ink: '#edf0fa', accent: '#7f9dff' },
  graphite: { name: 'Graphite', mode: 'dark', bg: '#101010', bg2: '#171717', ink: '#eeece8', accent: '#e8e4da' },
  ivory: { name: 'Ivory', mode: 'light', bg: '#f3efe7', bg2: '#fbf9f4', ink: '#16140f', accent: '#9c7a3c' },
  tide: { name: 'Tide', mode: 'light', bg: '#edf1f8', bg2: '#ffffff', ink: '#0a1730', accent: '#1f55e0' },
  paper: { name: 'Paper', mode: 'light', bg: '#ffffff', bg2: '#f0f0f0', ink: '#0b0b0b', accent: '#0b0b0b' },
};

export const ACCENTS = ['#8fb0ff', '#5ec2f0', '#4fc3a1', '#c9a86a', '#e8865c', '#e5679c', '#a58bff', '#f3efe7'];

const systemDark = () => window.matchMedia?.('(prefers-color-scheme: dark)').matches;

function inkFor(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return '#ffffff';
  const n = parseInt(m[1], 16);
  const lin = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const L = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  return L > 0.42 ? '#0a0c10' : '#ffffff';
}

export function resolveTheme(prefs = {}) {
  const p = { theme: 'vault', followSystem: false, lightTheme: 'ivory', darkTheme: 'vault', accent: null, density: 'comfortable', ...prefs };
  let active = THEMES[p.theme] ? p.theme : 'vault';
  if (p.followSystem) active = systemDark() ? (THEMES[p.darkTheme] ? p.darkTheme : 'vault') : (THEMES[p.lightTheme] ? p.lightTheme : 'ivory');
  return { ...p, active };
}

export function applyTheme(prefs = {}) {
  const r = resolveTheme(prefs);
  const root = document.documentElement;
  root.dataset.theme = r.active;
  root.dataset.density = r.density === 'compact' ? 'compact' : 'comfortable';
  if (r.accent && /^#[0-9a-f]{6}$/i.test(r.accent)) {
    root.style.setProperty('--accent', r.accent);
    root.style.setProperty('--accent-ink', inkFor(r.accent));
  } else {
    root.style.removeProperty('--accent');
    root.style.removeProperty('--accent-ink');
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = THEMES[r.active].bg;
  return r;
}

export function saveLocalTheme(prefs) {
  const { theme, followSystem, lightTheme, darkTheme, accent, density } = prefs;
  store.set('nk.theme', { theme, followSystem, lightTheme, darkTheme, accent, density });
}

let watching = false;
export function watchSystemTheme(getPrefs) {
  if (watching || !window.matchMedia) return;
  watching = true;
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => applyTheme(getPrefs()));
}
