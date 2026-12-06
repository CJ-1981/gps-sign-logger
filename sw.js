/* GPS Sign Logger service worker: offline app shell + opportunistic tiles. */

const VERSION = '1.0.11';
const APP_CACHE = `gps-sign-logger-${VERSION}`;
const TILE_CACHE = 'osm-tiles-v1';
const TILE_LIMIT = 500;

const PRECACHE = [
  './',
  './index.html',
  './styles.css?v=1.0.11',
  './manifest.webmanifest',
  './js/app.js?v=1.0.11',
  './js/core.js',
  './js/storage.js',
  './js/dashboard.js',
  './vendor/leaflet.js?v=1.0.11',
  './vendor/leaflet.css',
  './icons/favicon-32.png',
  './icons/apple-touch-icon-180.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(APP_CACHE)
      .then(cache => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys
        .filter(key => key !== APP_CACHE && key !== TILE_CACHE)
        .map(key => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

async function trimCache(cacheName, maxEntries) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  if (keys.length <= maxEntries) return;
  for (const key of keys.slice(0, keys.length - maxEntries)) {
    await cache.delete(key);
  }
}

async function staleWhileRevalidate(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  const network = fetch(request).then(response => {
    if (response && (response.ok || response.type === 'opaque')) {
      cache.put(request, response.clone()).catch(() => {});
    }
    return response;
  }).catch(() => null);
  return cached || network || Response.error();
}

async function networkFirst(request) {
  try {
    const response = await fetch(request);
    if (response && response.ok) {
      const cache = await caches.open(APP_CACHE);
      cache.put(request, response.clone()).catch(() => {});
    }
    return response;
  } catch {
    const cache = await caches.open(APP_CACHE);
    return (await cache.match(request))
      || (await cache.match('./index.html'))
      || Response.error();
  }
}

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  if (url.hostname.endsWith('tile.openstreetmap.org')) {
    event.respondWith(
      staleWhileRevalidate(request, TILE_CACHE)
        .then(response => {
          trimCache(TILE_CACHE, TILE_LIMIT).catch(() => {});
          return response;
        }),
    );
    return;
  }

  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(networkFirst(request));
    return;
  }

  // App shell: network-first so a deploy is picked up on the next load,
  // cache as the offline fallback. Tiles stay stale-while-revalidate.
  event.respondWith(networkFirst(request));
});
