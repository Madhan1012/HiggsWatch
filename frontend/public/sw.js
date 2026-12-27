const CACHE_NAME = 'higgswatch-shell-__BUILD_HASH__';
const PRECACHE_URLS = __PRECACHE_URLS__;

self.addEventListener('install', (event) => {
  self.skipWaiting();
  const urls = Array.isArray(PRECACHE_URLS)
    ? PRECACHE_URLS
    : ['/', '/index.html', '/manifest.json', '/icon.svg'];
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.allSettled(
        urls.map((url) =>
          cache.add(new Request(url, { cache: 'reload' })).catch(() => {})
        )
      )
    )
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith('higgswatch-shell-') && k !== CACHE_NAME)
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Strictly Network-Only for API & health endpoints (never served stale by SW).
  if (url.pathname.startsWith('/api/') || url.pathname === '/healthz') {
    return;
  }

  // Strictly Cache-First for HTML navigation so iPhone PWA boots instantaneously
  // (< 50ms) when Tailscale is OFF instead of hanging on .ts.net DNS.
  if (
    request.mode === 'navigate' ||
    url.pathname === '/' ||
    url.pathname === '/index.html'
  ) {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) =>
        cache.match('/index.html', { ignoreSearch: true }).then((cached) => {
          const networkUpdate = fetch(new Request('/index.html', { cache: 'no-cache' }))
            .then((resp) => {
              if (resp && resp.ok) {
                void cache.put('/index.html', resp.clone());
              }
              return resp;
            })
            .catch(() => undefined);

          if (cached) {
            event.waitUntil(networkUpdate);
            return cached;
          }
          return networkUpdate.then((resp) => resp || caches.match('/'));
        })
      )
    );
    return;
  }

  // Strictly Cache-First for same-origin static assets (JS/CSS chunks, icons, manifest, fonts).
  event.respondWith(
    caches.open(CACHE_NAME).then((cache) =>
      cache.match(request, { ignoreSearch: false }).then((cached) => {
        if (cached) return cached;
        return fetch(request).then((resp) => {
          if (resp && resp.ok) {
            void cache.put(request, resp.clone());
          }
          return resp;
        });
      })
    )
  );
});
