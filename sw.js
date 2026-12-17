// Service worker for the expense tracker. It lets the app open without internet.
//
//  - Your own files (page, styles, scripts): network first. When you are online you always get the
//    newest version, so updates show up by themselves. When offline, the last saved copy is used.
//  - Firebase's script files from Google (their addresses contain the version, so they never
//    change): cache first.
//  - Everything else (Google sign-in, Firestore data) is not touched and goes straight to the network.
//
// Change VERSION only when you add or rename files in the PRECACHE list.

const VERSION = 'v2';
const APP_CACHE = 'expense-tracker-app-' + VERSION;
const SDK_CACHE = 'expense-tracker-sdk-v1'; // the same name is used in js/sync.js

const PRECACHE = [
  './',
  'index.html',
  'css/style.css',
  'js/app.js',
  'js/sync.js',
  'js/firebase-config.js',
  'manifest.webmanifest',
  'icons/icon.svg',
  'icons/icon-192.png',
  'icons/icon-512.png'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(APP_CACHE).then(function (cache) {
      // One missing file must not stop the whole install, so each one is added on its own
      return Promise.all(PRECACHE.map(function (path) {
        return cache.add(path).catch(function () { /* skip it */ });
      }));
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (names) {
      return Promise.all(names.map(function (name) {
        if (name !== APP_CACHE && name !== SDK_CACHE) return caches.delete(name);
        return null;
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (event) {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin === self.location.origin) {
    event.respondWith(networkFirst(request));
  } else if (url.origin === 'https://www.gstatic.com' && url.pathname.indexOf('/firebasejs/') === 0) {
    event.respondWith(cacheFirst(request));
  }
  // anything else: do nothing, the browser handles it normally
});

async function networkFirst(request) {
  const cache = await caches.open(APP_CACHE);
  try {
    // 'no-cache' asks the server whether the file changed, instead of trusting the browser's own copy
    const response = await fetch(request, { cache: 'no-cache' });
    if (response && response.ok) cache.put(request, response.clone());
    return response;
  } catch (err) {
    const saved = await cache.match(request, { ignoreSearch: true });
    if (saved) return saved;
    if (request.mode === 'navigate') {
      const page = (await cache.match('index.html')) || (await cache.match('./'));
      if (page) return page;
    }
    throw err;
  }
}

async function cacheFirst(request) {
  const saved = await caches.match(request);
  if (saved) return saved;
  const response = await fetch(request);
  if (response && response.ok) {
    const cache = await caches.open(SDK_CACHE);
    cache.put(request, response.clone());
  }
  return response;
}