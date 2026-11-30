/* Web Push handlers, loaded into the generated Workbox service worker
   through `workbox.importScripts` in vite.config.ts. */

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : "" };
  }

  const title = data.title || "ThinkCards";
  event.waitUntil(
    self.registration.showNotification(title, {
      body: data.body || "",
      icon: "/images/logo.png",
      badge: "/images/logo.png",
      tag: data.tag || "study-reminder",
      data: { url: data.url || "/dashboard" },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();

  const target = new URL(
    (event.notification.data && event.notification.data.url) || "/dashboard",
    self.location.origin,
  ).href;

  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });
      const existing = windows.find(
        (client) => new URL(client.url).origin === self.location.origin,
      );
      if (!existing) return self.clients.openWindow(target);

      // Focus first: browsers only allow it while handling the click.
      const focused = (await existing.focus().catch(() => null)) || existing;
      if (focused.url !== target) {
        await focused.navigate(target).catch(() => self.clients.openWindow(target));
      }
    })(),
  );
});
