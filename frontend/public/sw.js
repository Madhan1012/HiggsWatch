const CACHE_NAME = 'higgswatch-shell-v2';
const SHELL_PRECACHE = [
  '/',
  '/index.html',
  '/manifest.json',
  '/icon.svg',
  '/icon-192.png',
  '/icon-512.png',
  '/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.allSettled(SHELL_PRECACHE.map((path) => cache.add(path)))
    )
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Strictly network-only for API & health endpoints.
  if (url.pathname.startsWith('/api/') || url.pathname === '/healthz') {
    return;
  }

  // Network-first for HTML shell so updates after rebuild appear immediately,
  // falling back to cached shell in Airplane Mode / offline iPhone PWA.
  if (
    request.mode === 'navigate' ||
    url.pathname === '/' ||
    url.pathname === '/index.html'
  ) {
    event.respondWith(
      fetch(request)
        .then((resp) => {
          if (resp.ok) {
            const clone = resp.clone();
            caches
              .open(CACHE_NAME)
              .then((cache) => cache.put('/index.html', clone))
              .catch(() => {});
          }
          return resp;
        })
        .catch(() =>
          caches
            .match(request)
            .then((m) => m || caches.match('/index.html') || caches.match('/'))
        )
    );
    return;
  }

  // Cache-first for immutable hashed assets & static icons/manifest.
  if (
    url.pathname.startsWith('/assets/') ||
    SHELL_PRECACHE.includes(url.pathname)
  ) {
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached;
        return fetch(request).then((resp) => {
          if (resp.ok) {
            const clone = resp.clone();
            caches
              .open(CACHE_NAME)
              .then((cache) => cache.put(request, clone))
              .catch(() => {});
          }
          return resp;
        });
      })
    );
  }
});
