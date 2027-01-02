// 앱 화면을 휴대폰에 저장해 인터넷 없이도 열리게 하고, '공유'로 받은 파일을 앱에 넘긴다.
const VERSION = 'trip-v8';
const SHELL = ['./', 'app.js', 'map.js', 'store.js', 'sync.js', 'exif.js', 'places.js', 'regions.js', 'spots.js', 'seasons.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'icon-mask.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(ks => Promise.all(ks.filter(k => k.startsWith('trip-v') && k !== VERSION).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

async function takeShare(req) {
  const form = await req.formData();
  const box = await caches.open('trip-shared');
  let i = 0;
  for (const f of form.getAll('files')) {
    if (!(f instanceof File)) continue;
    await box.put(`./shared/${Date.now()}-${i++}`, new Response(f, {
      headers: { 'Content-Type': f.type || 'application/octet-stream', 'X-Name': encodeURIComponent(f.name), 'X-Time': String(f.lastModified) },
    }));
  }
  return Response.redirect('./#shared', 303);
}

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return;
  if (e.request.method === 'POST' && url.pathname.endsWith('/share')) { e.respondWith(takeShare(e.request)); return; }
  if (e.request.method !== 'GET') return;
  e.respondWith(caches.open(VERSION).then(async c =>
    (await c.match(e.request, { ignoreSearch: true })) || fetch(e.request)));
});
