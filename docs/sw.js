/* Keeps the app itself usable with a poor signal: newest from the network, else the saved copy.
   Map tiles are left to the browser's normal cache (OpenStreetMap's tile usage policy). */
const CACHE = 'streets-seen-v2';
const FILES = ['./', 'index.html', 'style.css', 'streets.js', 'sync.js', 'app.js', 'streets.json', 'manifest.webmanifest',
  'icon-192.png', 'icon-512.png',
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css', 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || (url.origin !== location.origin && url.hostname !== 'unpkg.com')) return;
  event.respondWith(
    fetch(event.request)
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(event.request, copy));
        }
        return response;
      })
      .catch(() => caches.match(event.request).then((hit) => hit || Response.error())),
  );
});
