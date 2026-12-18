// Makes the site cross-origin isolated on hosts that can't set headers (GitHub Pages): it re-serves our own
// pages with COOP/COEP, which BrowserPod (RunProject's inline runs) needs for SharedArrayBuffer.
// Cross-origin requests (CDNs, APIs) go straight to the network; the ones lessons use send CORP/CORS headers.
// Registered by CrossOriginIsolation.astro. Bump SW_VERSION there when this file changes.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (new URL(req.url).origin !== self.location.origin) return;
  if (req.cache === 'only-if-cached' && req.mode !== 'same-origin') return;
  event.respondWith(fetch(req).then((res) => {
    if (res.status === 0) return res;                       // opaque: can't be rewritten
    const headers = new Headers(res.headers);
    headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
    headers.set('Cross-Origin-Opener-Policy', 'same-origin');
    headers.set('Cross-Origin-Resource-Policy', 'cross-origin');
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  }));
});
