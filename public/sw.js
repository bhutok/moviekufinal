// Service Worker — intercept urls.json dari GitHub ke local
const URLS_JSON_PATTERN = /raw\.githubusercontent\.com\/.*\/urls\.json/;

self.addEventListener("fetch", event => {
  const url = event.request.url;

  // Redirect urls.json dari GitHub ke versi lokal
  if (URLS_JSON_PATTERN.test(url)) {
    event.respondWith(fetch("/providers/urls.json"));
    return;
  }
});

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", event => {
  event.waitUntil(self.clients.claim());
});
