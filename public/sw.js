// Boardle service worker: offline app shell + cached puzzle data.
//
// Strategy: network-first for same-origin GETs so online players always get
// the latest build and daily schedule, with the cached copy as an offline
// fallback. Analytics and cross-origin BGG images are never intercepted.
//
// Bump CACHE_NAME whenever APP_SHELL changes so old caches are cleaned up.

const CACHE_NAME = "boardle-shell-v3";

const APP_SHELL = [
  "/",
  "/css/site.css",
  "/theme-boot.js",
  "/js/app.js",
  "/init.js",
  "/data/games.edn",
  "/data/daily.edn",
  "/site.webmanifest",
  "/favicon.svg",
  "/favicon-32.png",
  "/apple-touch-icon.png",
  "/icon-192.png",
  "/icon-512.png",
  "/icon-maskable-192.png",
  "/icon-maskable-512.png",
  "/logo.svg",
  "/fonts/outfit-latin.woff2",
  "/fonts/outfit-latin-ext.woff2",
  "/fonts/plus-jakarta-sans-latin.woff2",
  "/fonts/plus-jakarta-sans-latin-ext.woff2",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith("boardle-") && key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

async function networkFirst(request, cacheKey) {
  const cache = await caches.open(CACHE_NAME);
  try {
    const response = await fetch(request);
    if (response && response.ok) {
      await cache.put(cacheKey, response.clone());
      return response;
    }
    const cached = await cache.match(cacheKey);
    return cached || response;
  } catch (error) {
    const cached = await cache.match(cacheKey);
    if (cached) return cached;
    throw error;
  }
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) return;
  if (url.pathname === "/sw.js") return;

  if (request.mode === "navigate") {
    // Cache navigations under "/" so query-string entry points (?c=, ?d=,
    // ?seed=) all fall back to the cached app shell when offline.
    event.respondWith(networkFirst(request, "/"));
    return;
  }

  event.respondWith(networkFirst(request, request));
});
