// Service worker: pushmeldingen + offline tonen van de laatst geladen planning.
const CACHE = 'dagplanning-v4';
const STATISCH = ['/styles.css', '/monteur.js', '/icons/hevotec-192.png', '/img/hevotec.svg', '/img/heftruck.webp', '/img/werkplaats.webp', '/fonts/hanken-grotesk.woff2'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(STATISCH)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Netwerk eerst; bij geen verbinding de laatst bekende versie uit de cache.
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  const cachebaar = url.pathname.startsWith('/m/') || STATISCH.includes(url.pathname) ||
    /^\/api\/m\/[^/]+\/planning$/.test(url.pathname);
  if (!cachebaar) return;

  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res.ok) {
          const kopie = res.clone();
          caches.open(CACHE).then((c) => c.put(e.request, kopie));
        }
        return res;
      })
      .catch(() => caches.match(e.request).then((r) => r || Response.error()))
  );
});

self.addEventListener('push', (e) => {
  let data = {};
  try { data = e.data.json(); } catch { data = { title: 'Dagplanning', body: e.data?.text() || '' }; }
  e.waitUntil(
    self.registration.showNotification(data.title || 'Dagplanning', {
      body: data.body || '',
      tag: data.tag,
      renotify: true,
      icon: '/icons/hevotec-192.png',
      badge: '/icons/hevotec-badge-96.png',
      data: { url: data.url || '/' },
    })
  );
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = e.notification.data?.url || '/';
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((lijst) => {
      const open = lijst.find((c) => new URL(c.url).pathname === url);
      if (open) {
        open.postMessage({ type: 'vernieuw' });
        return open.focus();
      }
      return self.clients.openWindow(url);
    })
  );
});
