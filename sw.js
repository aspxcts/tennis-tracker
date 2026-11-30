const VERSION = "b3-be2a144d5f62";
const PREFIX = `tennis-tracker-shell-${encodeURIComponent(self.registration.scope)}:`;
const CACHE = `${PREFIX}${VERSION}`;
const ASSETS = [
  "./", "./index.html", "./TennisTracker582-4.html", "./cloud.js", "./cloud-core.js", "./integrate.js",
  "./chatgpt-contract.js", "./update-ui.js", "./cloud.css", "./config.js", "./manifest.webmanifest", "./icons/icon-192.png", "./icons/icon-512.png"
];
const assetUrls = new Set(ASSETS.map(path => new URL(path, self.registration.scope).href));

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(ASSETS.map(path => new Request(new URL(path, self.registration.scope), { cache: "reload" })));
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith(PREFIX) && name !== CACHE) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

self.addEventListener("message", event => {
  if (event.data?.type === "ACTIVATE_UPDATE") void self.skipWaiting();
});

self.addEventListener("fetch", event => {
  // Only public application assets are cached, never auth/API responses or backups.
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  url.search = "";
  url.hash = "";
  if (!assetUrls.has(url.href)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(url.href);
    if (cached) return cached;
    return fetch(event.request);
  })());
});
