// Entry point: find the vault file, show the front door, open the vault after unlock.
import config from '../../config.js';
import { store } from './lib/util.js';
import { parseHeader, decodePairing } from './crypto/header.js';
import { applyTheme, watchSystemTheme } from './ui/theme.js';
import { GoogleAuth } from './auth/google.js';
import { scroller } from './ui/smooth.js';
import { initCursor } from './ui/cursor.js';
import { initLanding } from './front/landing.js';
import { initScenes } from './front/scenes.js';
import { initUnlock } from './front/unlock.js';
import { crackOpen } from './front/crack.js';

const localPrefs = () => store.get('nk.theme', {}) || {};
applyTheme(localPrefs());
watchSystemTheme(() => window.__nkPrefs || localPrefs());

scroller.init();
initCursor();

const google = new GoogleAuth(config.google || {});
google.preload().catch(() => {});

// Where is the (encrypted) vault file? A pairing link, this device, or a published vault.json.
async function locateVault() {
  const out = { header: null, published: null };
  const m = /[#&]pair=([A-Za-z0-9_-]+)/.exec(location.hash);
  if (m) {
    try { store.set('nk.header', await decodePairing(m[1])); out.justPaired = true; }
    catch { out.pairError = true; }
    history.replaceState(null, '', location.pathname + location.search);
  }
  let local = null;
  try { const raw = store.get('nk.header'); if (raw) local = parseHeader(raw); } catch {}
  let pub = null;
  try {
    const r = await fetch(config.vaultFile || 'vault.json', { cache: 'no-store' });
    if (r.ok) pub = parseHeader(await r.text());
  } catch {}
  if (local && pub && pub.id === local.id) out.header = pub.rev > local.rev ? pub : local;
  else out.header = local || pub;
  out.published = pub;
  return out;
}

const ctx = { config, google, ...(await locateVault()) };
initLanding(ctx);
initScenes();
initUnlock(ctx, { onUnlocked: enter });

async function enter(vault) {
  const { mountApp } = await import('./app/app.js');
  await crackOpen(async () => {
    document.getElementById('front').hidden = true;
    window.scrollTo(0, 0);
    scroller.target = scroller.current = 0;
    await mountApp(vault, ctx);
  });
}

if ('serviceWorker' in navigator && !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)) {
  // When an updated version of the site takes over, reload once so the old cached code never runs —
  // but only while you're still at the front door (never mid-setup, mid-typing or inside the vault).
  const hadController = Boolean(navigator.serviceWorker.controller);
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloaded) return;
    const busy = document.querySelector('.setup') || !document.getElementById('app')?.hidden
      || [...document.querySelectorAll('.login input, .login textarea')].some((i) => i.value);
    if (busy) return;
    reloaded = true;
    location.reload();
  });
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
