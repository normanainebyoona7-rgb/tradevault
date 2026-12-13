const CACHE_NAME = 'tradevault-v1';
const ASSETS = ['/', '/manifest.json', '/brand-mark.svg', '/icon-192.png', '/icon-512.png'];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS)));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  if (event.request.mode === 'navigate') {
    event.respondWith(fetch(event.request).catch(() => caches.match('/')));
    return;
  }
  event.respondWith(caches.match(event.request).then((response) => response || fetch(event.request)));
});

// 🚨 ADD THIS: Listen for incoming push notifications
self.addEventListener('push', function (event) {
  if (!event.data) return;
  try {
    const data = event.data.json();
    event.waitUntil(
      self.registration.showNotification(data.title || "TradeVault Alert", {
        body: data.body || "",
        icon: "/icon-192.png",
        badge: "/icon-192.png",
        data: { url: data.url || "/" },
      })
    );
  } catch {
    event.waitUntil(
      self.registration.showNotification("TradeVault Alert", {
        body: event.data.text(),
        icon: "/icon-192.png",
      })
    );
  }
});

// 🚨 ADD THIS: Open the app when the user clicks the notification
self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  event.waitUntil(clients.openWindow(event.notification.data?.url || "/"));
});