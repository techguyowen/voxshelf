/* VoxShelf PWA service worker — per-user offline audio + asset support.
 *
 * - /api/auth/*, /api/account/*, /api/admin/* are strictly network-only.
 * - /api/audio/* is served network-first with read-only fallback to the active
 *   user's cache (populated solely by offlineStore.ts's Download to Device).
 * - Stale-while-revalidate for static assets (_next/static, fonts, icons).
 * - Network-first for navigations with a friendly offline fallback page.
 */

const DEFAULT_AUDIO_CACHE = "voxshelf-offline-audio-v1";
const AUDIO_CACHE_PREFIX = "voxshelf-offline-audio-v1-";
const STATIC_CACHE = "voxshelf-v5";

let activeAudioCache = DEFAULT_AUDIO_CACHE;

function isAllowedAudioCache(name) {
  return (
    typeof name === "string" &&
    (name === DEFAULT_AUDIO_CACHE || name.startsWith(AUDIO_CACHE_PREFIX))
  );
}

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names
          .filter(
            (n) =>
              n !== DEFAULT_AUDIO_CACHE &&
              !n.startsWith(AUDIO_CACHE_PREFIX) &&
              n !== STATIC_CACHE &&
              (n.startsWith("voxshelf-") || n.startsWith("vocalflow-")),
          )
          .map((n) => caches.delete(n)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("message", (event) => {
  const data = event.data;
  if (!data || typeof data !== "object") return;
  if (data.type === "SET_ACTIVE_USER_CACHE") {
    if (isAllowedAudioCache(data.cacheName)) {
      activeAudioCache = data.cacheName;
    }
    return;
  }
  if (data.type === "CLEAR_AUDIO_CACHE") {
    const target = isAllowedAudioCache(data.cacheName)
      ? data.cacheName
      : activeAudioCache;
    event.waitUntil(caches.delete(target).catch(() => {}));
  }
});

function offlinePage() {
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>VoxShelf — Offline</title>
<style>
  body{font-family:system-ui,sans-serif;background:#09090b;color:#e4e4e7;
    display:flex;min-height:100vh;margin:0;align-items:center;justify-content:center}
  main{text-align:center;padding:2rem;max-width:26rem}
  h1{font-size:1.25rem;margin:0 0 .5rem}
  p{color:#a1a1aa;font-size:.9rem;line-height:1.6}
  a{display:inline-block;margin-top:1rem;background:#10b981;color:#fff;
    padding:.6rem 1.25rem;border-radius:.6rem;text-decoration:none;font-weight:600}
</style></head>
<body><main>
  <div style="font-size:2.5rem">📱</div>
  <h1>You're offline</h1>
  <p>The VoxShelf server is unreachable. Books you saved with
  &ldquo;Download to Device&rdquo; are still available &mdash; go back to the
  library and open one from the &ldquo;📱 On Device&rdquo; tab.</p>
  <a href="/">Back to library</a>
</main></body></html>`;
  return new Response(html, {
    status: 200,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

function isStaticAsset(pathname) {
  if (pathname.startsWith("/_next/static/")) return true;
  if (
    pathname === "/manifest.json" ||
    pathname === "/favicon.svg" ||
    pathname === "/sw.js"
  )
    return true;
  return /\.(?:js|css|svg|png|jpg|jpeg|webp|gif|ico|woff2?|ttf|otf)$/.test(
    pathname,
  );
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  let url;
  try {
    url = new URL(req.url);
  } catch {
    return;
  }
  if (url.origin !== self.location.origin) return;

  // Auth, account, and admin endpoints are strictly network-only.
  if (
    url.pathname.startsWith("/api/auth/") ||
    url.pathname.startsWith("/api/account/") ||
    url.pathname === "/api/account" ||
    url.pathname.startsWith("/api/admin/")
  ) {
    event.respondWith(fetch(req, { cache: "no-store" }));
    return;
  }

  // Offline audio: network-first, falling back read-only to the active user's cache.
  // Explicit downloads in offlineStore.ts are the sole writers to per-user caches.
  if (url.pathname.startsWith("/api/audio/")) {
    event.respondWith(
      (async () => {
        try {
          return await fetch(req);
        } catch {
          try {
            const cache = await caches.open(activeAudioCache);
            const hit = await cache.match(req.url);
            if (hit) return hit;
          } catch {
            // ignore
          }
          return new Response("Audio unavailable offline.", { status: 504 });
        }
      })(),
    );
    return;
  }

  // Network-only API metadata/config routes.
  const NETWORK_ONLY_API_PATHS = new Set([
    "/api/models",
    "/api/voices",
    "/api/settings",
    "/api/health",
  ]);
  if (NETWORK_ONLY_API_PATHS.has(url.pathname)) {
    event.respondWith(
      fetch(req, { cache: "no-store" }).catch(
        () =>
          new Response(
            JSON.stringify({ ok: false, error: "Network unavailable" }),
            {
              status: 503,
              headers: {
                "Content-Type": "application/json",
                "Cache-Control": "no-store",
              },
            },
          ),
      ),
    );
    return;
  }

  if (url.pathname.startsWith("/api/")) return;

  // Navigations: network-first, offline fallback page when unreachable.
  if (req.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          return await fetch(req);
        } catch {
          return offlinePage();
        }
      })(),
    );
    return;
  }

  // Static assets: stale-while-revalidate.
  if (isStaticAsset(url.pathname)) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(STATIC_CACHE);
        const hit = await cache.match(req.url);
        const network = fetch(req)
          .then((res) => {
            if (res && res.ok) {
              cache.put(req.url, res.clone()).catch(() => {});
            }
            return res;
          })
          .catch(() => null);
        if (hit) return hit;
        const res = await network;
        return (
          res ?? new Response("Asset unavailable offline.", { status: 504 })
        );
      })(),
    );
  }
});
