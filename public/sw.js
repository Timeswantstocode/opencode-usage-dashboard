// Offline-fallback only: never cache dashboard or API responses, so usage data
// can never be shown stale. Only top-level navigations are intercepted.
const CACHE = 'ocd-offline-v5';
const OFFLINE = '/offline.html';
// The offline page's brand mark; cached with it so the fallback renders whole.
const OFFLINE_ICON = '/icons/icon-192.png';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll([OFFLINE, OFFLINE_ICON]))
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
        '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Dashboard offline</title><body style="margin:0;background:#0a0a0b;color:#f5f5f7;font:16px/1.5 system-ui,sans-serif;padding:24px"><h1 style="font-weight:650;letter-spacing:-0.02em">Server is offline</h1><p>The dashboard runs on your PC. Turn the PC on and start the dashboard, then try again.</p></body>',
        { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
      );
    }),
  );
});
