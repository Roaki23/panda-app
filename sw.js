const CACHE = 'panda-v13';
const DATEIEN = ['./', './index.html', './dashboard.css', './statistik.js', './live.js', './ereignisse.js', './app.js', './manifest.webmanifest', './icon-192.png', './icon-512.png'];
const URLs = new Set(DATEIEN.map(p => new URL(p, self.registration.scope).href));
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(DATEIEN)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('panda-v') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  // Ausschließlich die Oberfläche cachen; niemals Status, Bilder, Befehle oder Zugangsdaten.
  if (e.request.method !== 'GET' || !URLs.has(e.request.url)) return;
  e.respondWith(caches.open(CACHE).then(async cache => (await cache.match(e.request)) || fetch(e.request)));
});
