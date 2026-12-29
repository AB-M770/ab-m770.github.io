// Always tries the network first, so everyone gets a new version on their next open. The saved copy only opens the
// screens when the connection is down. Team data never passes through here.
const SAVED = "nightagent";
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  e.respondWith((async () => {
    const saved = await caches.open(SAVED);
    try {
      const fresh = await fetch(e.request, { cache: "no-cache" });
      if (fresh.ok) saved.put(e.request, fresh.clone());
      return fresh;
    } catch (error) {
      const old = await saved.match(e.request, { ignoreSearch: true });
      if (old) return old;
      throw error;
    }
  })());
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: "window" }).then((w) => (w[0] ? w[0].focus() : self.clients.openWindow("./"))));
});
