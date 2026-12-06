// Cache shell assets for offline use. Prefer fresh network responses when online.
const VERSION = "triad-v7";
const ASSETS = ["./", "./index.html", "./styles.css", "./app.js", "./cloud.js", "./supabase-config.js", "./manifest.json", "./icon.svg"];
const SDK = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.95.3/dist/umd/supabase.js";
const SDK_INTEGRITY = "sha384-g8TQpKstPpyDTjwOLNQvGR++9KAGGvtxWv+P5XmDd3QZQx1jie8r1hx0gVpD+cdb";

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(VERSION).then(async (cache) => {
    await cache.addAll(ASSETS);
    await cache.add(new Request(SDK, {
      mode: "cors", credentials: "omit", integrity: SDK_INTEGRITY, signal: AbortSignal.timeout(8000),
    })).catch(() => {});
    await self.skipWaiting();
  }));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => /^triad-v\d+$/.test(key) && key !== VERSION).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method === "GET" && request.url === SDK) {
    event.respondWith(caches.open(VERSION).then(async (cache) => {
      const cached = await cache.match(request);
      if (cached) return cached;
      const response = await fetch(new Request(request, { integrity: SDK_INTEGRITY }));
      if (response.ok) await cache.put(request, response.clone()).catch(() => {});
      return response;
    }));
    return;
  }
  if (request.method !== "GET" || new URL(request.url).origin !== self.location.origin) return;

  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          event.waitUntil(caches.open(VERSION).then((cache) => cache.put(request, copy)));
        }
        return response;
      })
      .catch(async () => {
        const cached = await caches.match(request);
        if (cached) return cached;
        if (request.mode === "navigate") {
          const shell = await caches.match("./index.html");
          if (shell) return shell;
        }
        return Response.error();
      }),
  );
});
