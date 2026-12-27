/* Offline shell, last-known scorecards, and push notifications. */
const SHELL = 'krikbuzz-shell-v2';
const SHELL_FILES = ['/', '/icon.svg', '/icon-192.png', '/icon-512.png', '/manifest.webmanifest', '/stadium-night.jpg', '/stadium-batter.jpg'];
const DATA = 'krikbuzz-data-v1';
// Public, read-only match data. Anything tied to an account is never cached.
const CACHEABLE = /^\/api\/(matches|teams)(\/[^/]+(\/(balls|scorecard|commentary|leaderboard))?)?$/;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(SHELL_FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== SHELL && k !== DATA).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

async function networkFirst(request, cacheName, key) {
  const cache = await caches.open(cacheName);
  try {
    const res = await fetch(request);
    if (res.ok) {
      await cache.put(key, res.clone());
      const keys = await cache.keys();
      if (keys.length > 80) await cache.delete(keys[0]);
    }
    return res;
  } catch (err) {
    const hit = await cache.match(key);
    if (!hit) throw err;
    const headers = new Headers(hit.headers);
    headers.set('x-from-cache', '1'); // Lets the page say that this is not live.
    return new Response(hit.body, { status: hit.status, headers });
  }
}

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (e.request.mode === 'navigate') e.respondWith(networkFirst(e.request, SHELL, '/'));
  // Icons and images of the app shell: from the network when possible, saved copies otherwise.
  else if (SHELL_FILES.includes(url.pathname) && url.pathname !== '/') e.respondWith(networkFirst(e.request, SHELL, url.pathname));
  else if (url.pathname.startsWith('/assets/')) {
    e.respondWith(caches.open(SHELL).then(async (c) => (await c.match(e.request)) ?? fetch(e.request).then((r) => { if (r.ok) c.put(e.request, r.clone()); return r; })));
  } else if (CACHEABLE.test(url.pathname) && !url.search) e.respondWith(networkFirst(e.request, DATA, url.pathname));
});

self.addEventListener('push', (e) => {
  const d = e.data ? e.data.json() : {};
  e.waitUntil(self.registration.showNotification(d.title ?? 'Krikbuzz Live', { body: d.body, tag: d.tag, icon: '/icon-192.png', badge: '/icon-192.png', data: { url: d.url ?? '/' } }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const target = new URL(e.notification.data.url, location.origin).href;
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then((cs) => { const open = cs.find((c) => c.url === target); return open ? open.focus() : self.clients.openWindow(target); }));
});
