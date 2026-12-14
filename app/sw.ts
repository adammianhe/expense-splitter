// Service worker source. @serwist/next compiles this to public/sw.js during
// `next build` (webpack only, see next.config.ts).
//
// Rules:
// - Precache only the build's static assets (/_next/static), the icons and
//   manifest, and the offline page.
// - Everything else is network only: pages, RSC payloads, /api/*, Supabase
//   (REST, RPC, Storage, Auth) and analytics. Bill data must never come from
//   a cache, and an upload response must never be replayed.
// - The Supabase Realtime websocket is never seen by a service worker
//   (browsers do not route WebSocket traffic through fetch events).
// - If a page load fails because the device is offline, show /~offline.

import type { PrecacheEntry, SerwistGlobalConfig } from "serwist"
import { NetworkOnly, Serwist } from "serwist"

declare global {
  interface WorkerGlobalScope extends SerwistGlobalConfig {
    __SW_MANIFEST: (PrecacheEntry | string)[] | undefined
  }
}

declare const self: ServiceWorkerGlobalScope

const OFFLINE_URL = "/~offline"

const serwist = new Serwist({
  precacheEntries: self.__SW_MANIFEST,
  precacheOptions: { cleanupOutdatedCaches: true },
  skipWaiting: true,
  clientsClaim: true,
  navigationPreload: true,
  disableDevLogs: true,
  runtimeCaching: [
    // Catch-all, for every method. Precached files are matched first by the
    // precache route, so this only sees requests that should hit the network.
    ...(["GET", "POST", "PUT", "PATCH", "DELETE"] as const).map((method) => ({
      matcher: () => true,
      method,
      handler: new NetworkOnly(),
    })),
  ],
  fallbacks: {
    entries: [
      {
        url: OFFLINE_URL,
        matcher: ({ request }) => request.destination === "document",
      },
    ],
  },
})

// The old next-pwa worker left runtime caches behind (including one for
// /api responses). Drop every cache that is not ours when this worker takes
// over, so nothing stale can be served again.
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((key) => !key.startsWith("serwist-")).map((key) => caches.delete(key))
        )
      )
  )
})

serwist.addEventListeners()
