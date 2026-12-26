/*
 * Shows "your turn" notifications. Nothing else: no caching, no fetch handler,
 * so it can never serve a phone an old version of the game.
 */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("push", (e) => {
  let nudge = {};
  try {
    nudge = e.data.json();
  } catch {
    /* show the plain version */
  }
  e.waitUntil(
    (async () => {
      const pages = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      // With the game on screen the page itself flashes and buzzes. Safari can't
      // buzz, and drops sites that take a push without showing it, so always show it there.
      const safari = !/Chrome|Firefox/.test(self.navigator.userAgent);
      if (!safari && pages.some((p) => p.visibilityState === "visible")) return;
      await self.registration.showNotification(nudge.title || "Your turn", {
        body: nudge.body || "Open the game.",
        icon: "/icon-192.png",
        tag: "turn", // a new turn replaces the last one rather than piling up
        renotify: true,
        vibrate: [200, 100, 200],
      });
    })()
  );
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(
    (async () => {
      const [page] = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      if (page) await page.focus();
      else await self.clients.openWindow("/");
    })()
  );
});
