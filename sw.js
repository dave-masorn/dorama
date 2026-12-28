/* sw.js — Offline-capable, update-friendly Service Worker for DoRaMa432 */

const CACHE_NAME = 'dorama432-v20261228-1';

const APP_SHELL_URLS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/tokens.css',
  './css/styles.css',
  './js/embeds.js',
  './js/storage.js',
  './js/app.js',
  './icons/DRM432-1.png',
  './icons/favicon-32.png',
  './icons/apple-touch-icon.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/banner-1280x720.png',
  './fpic-ads.user.js',
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE_NAME).then(function (cache) {
      return cache.addAll(APP_SHELL_URLS);
    }).then(function () {
      return self.skipWaiting();
    })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(
        keys.map(function (key) {
          if (key !== CACHE_NAME && key.startsWith('dorama432-')) {
            return caches.delete(key);
          }
          return Promise.resolve();
        })
      );
    }).then(function () {
      return self.clients.claim();
    })
  );
});

function canonicalCacheKey(url) {
  return url.origin + url.pathname;
}

async function networkFirst(request, cacheKey) {
  const cache = await caches.open(CACHE_NAME);
  try {
    const response = await fetch(request);
    if (response && response.ok && response.type === 'basic') {
      cache.put(cacheKey, response.clone()).catch(function () {});
    }
    return response;
  } catch (err) {
    const cached = (await cache.match(cacheKey)) || (await cache.match(request, { ignoreSearch: true }));
    if (cached) return cached;
    throw err;
  }
}

self.addEventListener('fetch', function (event) {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Never intercept cross-origin requests (GitHub API, video streams, CDNs, fonts, favicons)
  if (url.origin !== self.location.origin) return;

  // Navigation requests (SPA entry): network-first with index.html offline fallback
  if (request.mode === 'navigate') {
    event.respondWith(
      networkFirst(request, './index.html').catch(function () {
        return caches.match('./index.html');
      })
    );
    return;
  }

  // Watchlist JSON: always hit network first so Smart TV sees latest commits; cache only as offline fallback
  if (url.pathname.endsWith('/data/dramas.json')) {
    event.respondWith(networkFirst(request, canonicalCacheKey(url)));
    return;
  }

  // Same-origin app shell & icons: network-first so versioned pushes show up immediately on reload
  event.respondWith(networkFirst(request, canonicalCacheKey(url)));
});
