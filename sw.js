'use strict';

const CACHE  = 'client-timer-v7';
const STATIC = ['./style.css', './reports.css', './icon.svg', './manifest.json'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(STATIC)));
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  // HTML and JS — always from network, fallback to cache
  if (url.pathname.endsWith('.html') || url.pathname.endsWith('.js')) {
    e.respondWith(fetch(e.request).catch(() => caches.match(e.request)));
    return;
  }
  // Static assets — cache first
  e.respondWith(caches.match(e.request).then(cached => cached || fetch(e.request)));
});
