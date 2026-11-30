// Offline support: everything the app needs is saved on the device after the first visit.
const CACHE = 'funny-face-v2';
const FILES = [
  './',
  './index.html',
  './style.css',
  './app.js',
  './manifest.webmanifest',
  './icons/icon-180.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './vendor/vision_bundle.mjs',
  './vendor/face_landmarker.task',
  './vendor/wasm/vision_wasm_internal.js',
  './vendor/wasm/vision_wasm_internal.wasm',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  const fromNetwork = () =>
    fetch(req).then((res) => {
      if (res.ok) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(req, copy));
      }
      return res;
    });
  const fromCache = () => caches.match(req, { ignoreSearch: true });

  if (req.url.includes('/vendor/')) {
    // Big face tracking files never change: use the saved copy first.
    event.respondWith(fromCache().then((hit) => hit || fromNetwork()));
  } else {
    // App files: get the newest when online, fall back to the saved copy when offline.
    event.respondWith(fromNetwork().catch(() => fromCache()));
  }
});
