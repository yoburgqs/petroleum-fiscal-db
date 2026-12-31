/* ORCA Service Worker
 * The page itself is NETWORK-FIRST. It was cache-first under a cache name that never changed,
 * so a returning visitor was served the build from their first visit forever, running old code
 * against freshly fetched JSON. Only version-named files may be cache-first.
 */
const CACHE_NAME = 'orca-v1101';
const BASE = '/petroleum-fiscal-db';
const PAGE = BASE + '/';

const PRECACHE = [
  PAGE,
  BASE + '/countries-110m.json',
  BASE + '/lib/chart-4.4.0.umd.min.js',
  BASE + '/lib/chartjs-plugin-annotation-3.0.1.min.js',
  BASE + '/lib/xlsx-0.18.5.full.min.js',
  BASE + '/lib/d3-7.9.0.min.js',
  BASE + '/lib/topojson-client-3.1.0.min.js',
];

self.addEventListener('install', event => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => cache.addAll(PRECACHE).catch(() => { /* non-fatal */ }))
  );
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    const hadStuckBuild = keys.includes('orca-v309');
    await Promise.all(keys.filter(k => k.startsWith('orca-') && k !== CACHE_NAME).map(k => caches.delete(k)));
    await self.clients.claim();
    /* One time only: a tab open now was served by the stuck worker, so it shows an old build.
     * Not awaited — the navigation waits on this activation and would deadlock. */
    if (hadStuckBuild) {
      const tabs = await self.clients.matchAll({ type: 'window' });
      tabs.forEach(t => { t.navigate(t.url).catch(() => {}); });
    }
  })());
});

self.addEventListener('fetch', event => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin || !url.pathname.startsWith(PAGE)) return;

  /* Every shared link (?compare=…) is the same document: keep one offline copy, not one per link. */
  const isPage = url.pathname === PAGE || url.pathname === BASE + '/index.html';
  const key = isPage ? PAGE : req;

  const fromNetwork = () => fetch(req).then(res => {
    if (res.ok) {
      const copy = res.clone();
      event.waitUntil(caches.open(CACHE_NAME).then(c => c.put(key, copy)).catch(() => {}));
    }
    return res;
  });

  const immutable = url.pathname.startsWith(BASE + '/lib/') || url.pathname === BASE + '/countries-110m.json';
  event.respondWith(immutable
    ? caches.match(key).then(hit => hit || fromNetwork())
    : fromNetwork().catch(() => caches.match(key).then(hit => hit || Response.error())));
});
