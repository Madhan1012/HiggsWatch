const CACHE_NAME = 'higgswatch-shell-__BUILD_HASH__';
const PRECACHE_URLS = __PRECACHE_URLS__;
const OFFLINE_AUDIO_PREFIX = '/__offline_audio__/';
const OFFLINE_DB_NAME = 'higgswatch_offline_music';
const OFFLINE_DB_VERSION = 1;
const OFFLINE_TRACKS_STORE = 'tracks';

function readOfflineTrackBlob(trackId) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(OFFLINE_DB_NAME, OFFLINE_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('playlists')) {
        db.createObjectStore('playlists', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(OFFLINE_TRACKS_STORE)) {
        const store = db.createObjectStore(OFFLINE_TRACKS_STORE, { keyPath: 'id' });
        store.createIndex('by_playlist', 'playlistId', { unique: false });
      }
    };
    req.onerror = () => reject(req.error || new Error('Failed to open offline music DB'));
    req.onsuccess = () => {
      const db = req.result;
      try {
        const tx = db.transaction([OFFLINE_TRACKS_STORE], 'readonly');
        const getReq = tx.objectStore(OFFLINE_TRACKS_STORE).get(trackId);
        getReq.onerror = () => {
          db.close();
          reject(getReq.error || new Error('Failed to read offline track'));
        };
        getReq.onsuccess = () => {
          const rec = getReq.result;
          db.close();
          resolve(rec && rec.audioBlob ? rec.audioBlob : null);
        };
      } catch (err) {
        db.close();
        reject(err);
      }
    };
  });
}

async function handleOfflineAudioRequest(request, pathname) {
  let rawId = pathname.slice(OFFLINE_AUDIO_PREFIX.length);
  if (rawId.toLowerCase().endsWith('.mp3')) {
    rawId = rawId.slice(0, -4);
  }
  const trackId = decodeURIComponent(rawId);
  if (!trackId) {
    return new Response('Missing track id', { status: 400 });
  }

  let blob;
  try {
    blob = await readOfflineTrackBlob(trackId);
  } catch {
    return new Response('Offline audio store unavailable', { status: 500 });
  }
  if (!blob) {
    return new Response('Offline track not found', { status: 404 });
  }

  const total = blob.size;
  const rangeHeader = request.headers.get('range');

  if (rangeHeader) {
    const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
    if (!match) {
      return new Response(null, {
        status: 416,
        headers: { 'Content-Range': `bytes */${total}` },
      });
    }
    const startStr = match[1];
    const endStr = match[2];
    let start;
    let end;

    if (startStr === '' && endStr !== '') {
      const suffixLen = Number.parseInt(endStr, 10);
      start = Math.max(0, total - suffixLen);
      end = total - 1;
    } else {
      start = startStr === '' ? 0 : Number.parseInt(startStr, 10);
      end = endStr === '' ? total - 1 : Math.min(Number.parseInt(endStr, 10), total - 1);
    }

    if (
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      start < 0 ||
      start >= total ||
      start > end
    ) {
      return new Response(null, {
        status: 416,
        headers: { 'Content-Range': `bytes */${total}` },
      });
    }

    const slice = blob.slice(start, end + 1, 'audio/mpeg');
    return new Response(slice, {
      status: 206,
      statusText: 'Partial Content',
      headers: {
        'Content-Type': 'audio/mpeg',
        'Accept-Ranges': 'bytes',
        'Content-Range': `bytes ${start}-${end}/${total}`,
        'Content-Length': String(end - start + 1),
        'Cache-Control': 'no-store',
      },
    });
  }

  const audioBody = blob.type === 'audio/mpeg' ? blob : blob.slice(0, total, 'audio/mpeg');
  return new Response(audioBody, {
    status: 200,
    headers: {
      'Content-Type': 'audio/mpeg',
      'Accept-Ranges': 'bytes',
      'Content-Length': String(total),
      'Cache-Control': 'no-store',
    },
  });
}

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

  // Zero-network IndexedDB 206 Partial Content audio route for iOS Safari / PWA offline MP3s.
  if (url.pathname.startsWith(OFFLINE_AUDIO_PREFIX)) {
    event.respondWith(handleOfflineAudioRequest(request, url.pathname));
    return;
  }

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
