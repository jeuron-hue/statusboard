// statusboard service worker.
//
// What it does, in plain words:
// 1. On install it downloads the app shell (page, styles, scripts, fonts, icons) into a
//    cache, so the app opens at once, even with a weak signal.
// 2. For our own files it answers from that cache first. It never touches any other
//    website: requests to Supabase (the board data and the sign-in) always go to the
//    network and are never stored here, so no board data sits in the cache.
//
// Release rule: CACHE_VERSION must match APP_VERSION in js/app.js and the version line in
// index.html (checks/static.cjs fails if they differ). A new version makes the browser
// install a fresh worker, and the app shows "A new version is ready" with a Reload button.

const CACHE_VERSION = '0.19.0';
const CACHE = 'statusboard-v' + CACHE_VERSION;

const SHELL = [
  './',
  'index.html',
  'manifest.webmanifest',
  'css/app.css',
  'js/logic.js',
  'js/app.js',
  'vendor/supabase-js-2.117.2.umd.js',
  'vendor/fonts/pt-sans-latin-400-normal.woff2',
  'vendor/fonts/pt-sans-latin-700-normal.woff2',
  'vendor/fonts/pt-sans-narrow-latin-700-normal.woff2',
  'vendor/fonts/pt-mono-latin-400-normal.woff2',
  'img/dial.svg',
  'img/dial-dead.svg',
  'img/screw.svg',
  'img/switch.svg',
  'icons/icon-panel-16.png',
  'icons/icon-panel-24.png',
  'icons/icon-panel-32.png',
  'icons/icon-panel-48.png',
  'icons/icon-panel-64.png',
  'icons/icon-panel-96.png',
  'icons/icon-panel-128.png',
  'icons/icon-panel-192.png',
  'icons/icon-panel-256.png',
  'icons/icon-panel-512.png',
  'icons/icon-panel-maskable-512.png',
  'icons/apple-touch-icon-panel.png',
];

self.addEventListener('install', (event) => {
  // cache: 'reload' skips the browser's HTTP cache so a release never stores a stale file.
  event.waitUntil(caches.open(CACHE).then((cache) =>
    cache.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))));
  // No skipWaiting here: the new worker waits until Gary taps Reload in the app.
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith('statusboard-v') && k !== CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data === 'skip-waiting') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // never handle other origins
  if (req.method !== 'GET') return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(req, { ignoreSearch: req.mode === 'navigate' });
    return hit || fetch(req);
  })());
});
