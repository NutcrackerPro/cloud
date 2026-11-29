// Offline shell for the installed app. Only this site's own files are cached — never your data,
// never anything from Telegram, Google or a bucket (those requests aren't touched at all).
const CACHE = 'nutcracker-shell-v16'; // bump whenever the site changes so installed apps refresh
const SHELL = [
  './', 'index.html', 'config.js', 'manifest.webmanifest',
  'assets/css/base.css', 'assets/css/front.css', 'assets/css/app.css',
  'assets/js/boot-theme.js', 'assets/js/main.js',
  'assets/fonts/bodoni-moda-var.woff2', 'assets/fonts/bodoni-moda-var-italic.woff2', 'assets/fonts/geist-var.woff2', 'assets/fonts/geist-mono-var.woff2',
  'assets/img/vault-ring.svg', 'assets/img/vault-core.svg', 'assets/img/vault-card.svg',
  'assets/img/landing.webp', 'assets/img/avatar.webp', 'assets/img/icon-192.png', 'assets/img/favicon.svg',
  'assets/vendor/argon2.umd.min.js',
];

self.addEventListener('install', (e) => {
  // cache: 'reload' — GitHub Pages lets browsers keep files for 10 minutes; a new version must not pick up old copies.
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.endsWith('.mp3')) return; // let the browser stream music with range requests

  // Pages, config and the vault file: always try the network first so updates land immediately.
  if (req.mode === 'navigate' || /\/(config\.js|vault\.json)$/.test(url.pathname)) {
    e.respondWith(fetch(req).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req).then((hit) => hit || caches.match('index.html'))));
    return;
  }

  // Everything else: serve from cache instantly, refresh it in the background.
  e.respondWith(caches.open(CACHE).then(async (c) => {
    const hit = await c.match(req);
    // 'no-cache' = check with the server (cheap when unchanged), so updates aren't stuck behind the browser cache.
    const fresh = fetch(req.url, { cache: 'no-cache' }).then((res) => { if (res.ok) c.put(req, res.clone()); return res; }).catch(() => hit);
    return hit || fresh;
  }));
});
