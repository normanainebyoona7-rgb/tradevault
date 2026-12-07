// Minimal service worker — required for PWA installability
self.addEventListener("install", (event) => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

// A fetch handler is required for the browser to consider the app installable
self.addEventListener("fetch", (event) => {
  // Pass-through — no caching, just satisfy the installability requirement
  return;
});