// Network first, so updates show at once; the cached copy is only for being offline.
const CACHE = 'tallyroam';
const FILES = ['./', 'styles.css', 'icon.svg', 'manifest.webmanifest', 'js/app.js', 'js/model.js', 'js/money.js', 'js/store.js', 'js/sample.js', 'js/ui.js', 'js/cloud.js', 'js/config.js'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (event) => {
  const { request } = event;
  const sdk = request.url.startsWith('https://www.gstatic.com/firebasejs/');
  if (request.method !== 'GET' || (!sdk && new URL(request.url).origin !== location.origin)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    // Firebase files have their version in the address, so a saved one is never out of date.
    const kept = sdk && await cache.match(request);
    if (kept) return kept;
    try {
      const response = await fetch(request);
      if (response.ok) await cache.put(request, response.clone());
      return response;
    } catch (error) {
      const saved = await cache.match(request, { ignoreSearch: true });
      if (saved) return saved;
      throw error;
    }
  })());
});
