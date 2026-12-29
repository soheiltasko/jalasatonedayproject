/* Meeting Intel — offline app shell.
 *
 * The product is local-first: records live in IndexedDB/localStorage, so a reload without a
 * network must still open the app. Rules, in order of precedence:
 *   1. anything that is not a same-origin GET (API calls to /v1, cross-origin, POST) -> passthrough
 *   2. dev-server paths (/@vite, /@id, /src, /node_modules) -> passthrough, never cached
 *   3. navigations -> network first, cached shell as the offline fallback
 *   4. static assets -> stale-while-revalidate
 */

const VERSION = 'meeting-intel-v1';
const SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './favicon.ico',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(VERSION)
      .then((cache) => Promise.allSettled(SHELL.map((url) => cache.add(url))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== VERSION).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

function isDevPath(pathname) {
  return (
    pathname.startsWith('/@') ||
    pathname.startsWith('/src/') ||
    pathname.startsWith('/node_modules/') ||
    pathname.includes('.vite/')
  );
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (isDevPath(url.pathname)) return;
  // The API is a different concern (and may be a different port): never intercepted.
  if (url.pathname.startsWith('/v1/')) return;

  const navigation = request.mode === 'navigate';
  if (navigation) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches.open(VERSION).then((cache) => cache.put('./index.html', copy));
          return response;
        })
        .catch(() =>
          caches.match('./index.html').then((cached) => cached || Response.error()),
        ),
    );
    return;
  }

  const cacheable = /\.(?:js|css|html|png|jpg|jpeg|webp|svg|woff2?|ico|json|webmanifest)$/.test(
    url.pathname,
  );
  if (!cacheable) return;

  event.respondWith(
    caches.open(VERSION).then(async (cache) => {
      const cached = await cache.match(request);
      const network = fetch(request)
        .then((response) => {
          if (response && response.status === 200 && response.type === 'basic') {
            cache.put(request, response.clone());
          }
          return response;
        })
        .catch(() => null);
      return cached || (await network) || Response.error();
    }),
  );
});
