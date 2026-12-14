import type { NextConfig } from "next"
import { createHash } from "node:crypto"
import { readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import withSerwistInit from "@serwist/next"

const nextConfig: NextConfig = {}

// Files from public/ to precache: icons, favicons and the manifest only.
// (Passing additionalPrecacheEntries turns off Serwist's own public/ glob,
// so the list is built here.)
const publicDir = path.join(process.cwd(), "public")
const publicEntries = readdirSync(publicDir)
  .filter((f) => /\.(png|ico)$/.test(f) || f === "manifest.json")
  .map((f) => ({
    url: `/${f}`,
    revision: createHash("md5").update(readFileSync(path.join(publicDir, f))).digest("hex"),
  }))

// Serwist builds the service worker from app/sw.ts into public/sw.js.
// @serwist/next is a webpack plugin, which is why `npm run build` uses
// `next build --webpack`. It is turned off in development (Turbopack).
const withSerwist = withSerwistInit({
  swSrc: "app/sw.ts",
  swDest: "public/sw.js",
  additionalPrecacheEntries: [
    ...publicEntries,
    // The offline page is rendered by Next, so give it a per-build revision.
    { url: "/~offline", revision: process.env.VERCEL_GIT_COMMIT_SHA || `${Date.now()}` },
  ],
  // Do not reload the page when the connection comes back: someone may be
  // halfway through typing a bill. The realtime hook refetches on reconnect.
  reloadOnOnline: false,
  disable: process.env.NODE_ENV === "development",
})

export default withSerwist(nextConfig)
