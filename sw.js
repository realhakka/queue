self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('push', (e) => {
  let d = {}; try { d = e.data.json(); } catch {}
  e.waitUntil(self.registration.showNotification(d.title || 'Antrian', {
    body: d.body || '', icon: 'icon-192.png', tag: 'queue', renotify: true,
    requireInteraction: d.kind === 'called' || d.kind === 'recall', vibrate: [400, 150, 400, 150, 400],
  }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((all) => {
    const c = all.find((x) => x.url.startsWith(self.registration.scope) && !new URL(x.url).pathname.includes('staff'));
    return c ? c.focus() : self.clients.openWindow('./');
  }));
});
