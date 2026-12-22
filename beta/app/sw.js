/* Mango purchase history app: lets Android/Chrome install the site as a real app.
   Always loads fresh from the internet; the saved copy is only used if there is no connection.
   Customer data (the database) is never saved here. */
const CACHE = 'mango-app-v1';
const SHELL = ['/', '/index.html', '/app.js', '/orders.js', '/orders.css', '/config.js', '/logo.png', '/icon-192.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).catch(() => {})); self.skipWaiting(); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET' || u.origin !== location.origin) return; // database and other sites: straight to the internet
  e.respondWith(fetch(r).then(res => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(r, copy)).catch(() => {}); }
    return res;
  }).catch(() => caches.match(r).then(m => m || (r.mode === 'navigate' ? caches.match('/index.html') : Response.error()))));
});
