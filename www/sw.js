// sw.js — cache the complete app shell (including UI libraries) so the UI opens
// and works offline. API calls are deliberately never cached.
const CACHE = 'smartpos-shell-v2';
const SHELL = [
  './', './index.html', './app.js', './config.js', './style.css',
  './manifest.webmanifest',
  './vendor/bootstrap.min.css', './vendor/fontawesome.all.min.css',
  './vendor/html5-qrcode.min.js', './vendor/capacitor-bluetooth-le.js',
  './vendor/webfonts/fa-solid-900.woff2',
  './vendor/webfonts/fa-brands-400.woff2',
  './vendor/webfonts/fa-regular-400.woff2',
  './icons/icon-192.png', './icons/icon-512.png'
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  // Never cache API calls — they must always hit the live backend.
  if (url.pathname.includes('/api/')) return;
  if (event.request.method !== 'GET') return;
  event.respondWith(
    fetch(event.request).then(response => {
      if (response.ok) {
        const copy = response.clone();
        caches.open(CACHE).then(cache => cache.put(event.request, copy)).catch(() => {});
      }
      return response;
    }).catch(() => caches.match(event.request).then(cached => cached || caches.match('./index.html')))
  );
});
