// Offline-fallback only: never cache dashboard or API responses, so usage data
// can never be shown stale. Only top-level navigations are intercepted.
const CACHE = 'ocd-offline-v3';
const OFFLINE = '/offline.html';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll([OFFLINE]))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith('ocd-') && key !== CACHE)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET' || request.mode !== 'navigate') return;
  if (new URL(request.url).origin !== self.location.origin) return;

  event.respondWith(
    // no-store bypasses Chrome's HTTP cache, which would otherwise serve a
    // stale copy of the page when the server is down instead of rejecting.
    fetch(request, { cache: 'no-store' }).catch(async () => {
      const cached = await caches.match(OFFLINE);
      if (cached) return cached;
      return new Response(
        '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Dashboard offline</title><body style="margin:0;background:#0a0a0a;color:#eee;font:16px/1.5 system-ui,sans-serif;padding:24px"><h1 style="font-family:Georgia,serif;font-weight:400">Server is offline</h1><p>The dashboard runs on your PC. Turn the PC on and start the dashboard, then try again.</p></body>',
        { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
      );
    }),
  );
});
