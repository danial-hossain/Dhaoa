// ধাওয়া service worker — app shell + map packs, cached for fast repeat
// loads and offline play. index.html is always fetched fresh first
// (network-first) so updates still arrive; the game server itself is
// still needed for matches (WebSocket), so offline means the lobby
// opens, not a full match.
const SHELL_CACHE = 'dhaoa-shell-v48';
const PACK_CACHE = 'dhaoa-packs-v2';
const PRECACHE = ['/', '/manifest.webmanifest', '/icons/icon.svg'];

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const c = await caches.open(SHELL_CACHE);
    await Promise.all(PRECACHE.map(u => c.add(u).catch(() => {})));
    self.skipWaiting();
  })());
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k.startsWith('dhaoa-') && k !== SHELL_CACHE && k !== PACK_CACHE).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', e => {
  if (e.data && e.data.type === 'SKIP_WAITING') self.skipWaiting();
});

const sameOrigin = u => u.origin === self.location.origin;
const cacheFirst = async (req, cacheName) => {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(req);
  if (hit) { // serve now, refresh in the background
    fetch(req).then(r => { if (r && r.ok) cache.put(req, r); }).catch(() => {});
    return hit;
  }
  const res = await fetch(req);
  if (res && res.ok) cache.put(req, res.clone());
  return res;
};

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (!sameOrigin(url)) return;
  // Health probes and the game socket must never be cached.
  if (url.pathname === '/health') return;
  // App shell: network-first, so a new deploy always wins; fall back to
  // the cached shell when offline.
  if (req.mode === 'navigate' || url.pathname === '/' || url.pathname.endsWith('index.html')) {
    e.respondWith((async () => {
      try {
        const res = await fetch(req);
        if (res && res.ok) {
          const c = await caches.open(SHELL_CACHE);
          c.put(req, res.clone());
        }
        return res;
      } catch {
        const cached = await caches.match(req) || await caches.match('/');
        if (cached) return cached;
        throw new Error('offline');
      }
    })());
    return;
  }
  // Map packs + overview: cache-first (they change only on a new deploy,
  // and the packs are the slowest part of the first load).
  if (url.pathname.startsWith('/map/')) {
    e.respondWith(cacheFirst(req, PACK_CACHE));
    return;
  }
  // Versioned bundles, icons and character models: cache-first.
  if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/icons/')
    || url.pathname.startsWith('/characters/') || /\.(js|css|woff2?|glb|svg|png)$/.test(url.pathname)) {
    e.respondWith(cacheFirst(req, SHELL_CACHE));
  }
});
