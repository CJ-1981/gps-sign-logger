/* GPS Sign Logger service worker: offline app shell + local tile cache.
 *
 * Tiles are cache-FIRST: a tile that was seen once is served from Cache
 * Storage with zero network transfer (OSM raster for a given z/x/y is
 * effectively immutable for field use). Only tiles never seen before cost
 * mobile data. The cache is capped at TILE_LIMIT entries, oldest first out.
 */

const VERSION = '1.3.1';
const APP_CACHE = `gps-sign-logger-${VERSION}`;
const TILE_CACHE = 'osm-tiles-v2';
const TILE_LIMIT = 500;

const PRECACHE = [
  './',
  './index.html',
  './styles.css?v=1.3.1',
  './manifest.webmanifest',
  './js/app.js?v=1.3.1',
  './js/core.js?v=1.3.1',
  './js/storage.js?v=1.3.1',
  './js/dashboard.js?v=1.3.1',
  './js/zip.js?v=1.3.1',
  './vendor/leaflet.js?v=1.3.1',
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

/** Tiles: serve from cache when present; download (and store) only unseen ones.
 *  Tiles are fetched CORS (OSM sends Access-Control-Allow-Origin: *) so the
 *  stored bodies are readable - the dashboard export inlines them into the
 *  report as data URIs; opaque <img> requests would store unreadable bodies. */
async function cacheFirst(request, cacheName, limit) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  if (cached) return cached;
  try {
    const netReq = request.mode === 'no-cors'
      ? new Request(request.url, { mode: 'cors', credentials: 'omit' })
      : request;
    const response = await fetch(netReq);
    if (response && (response.ok || response.type === 'opaque')) {
      cache.put(request, response.clone()).catch(() => {});
      trimCache(cacheName, limit).catch(() => {});
    }
    return response;
  } catch {
    return Response.error();
  }
}

/** App shell: network-first so a deploy is picked up on the next load
 *  (conditional requests keep the transfer tiny when nothing changed),
 *  cache as the offline fallback. */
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
    event.respondWith(cacheFirst(request, TILE_CACHE, TILE_LIMIT));
    return;
  }

  if (url.origin !== self.location.origin) return;

  event.respondWith(networkFirst(request));
});
