// Weekly cleanup of orphaned uploads (see vercel.json).
//
// GET /api/cron/cleanup            delete orphaned files
// GET /api/cron/cleanup?dryRun=1   only report what would be deleted
//
// Requires `Authorization: Bearer <CRON_SECRET>`. Vercel Cron sends this
// header automatically when CRON_SECRET is set in the project. Without the
// variable, every call gets 401.
//
// Deletes Storage files whose folder (the session id) has no row in the
// sessions table. Never deletes sessions or database rows. The rules are in
// lib/uploadCleanup.ts. Uses SUPABASE_SERVICE_ROLE_KEY, server side only.

import { timingSafeEqual } from "node:crypto"
import { createClient } from "@supabase/supabase-js"
import { cleanupOrphanedUploads, type CleanupDeps } from "@/lib/uploadCleanup"

export const maxDuration = 60

const BUCKET = "session-uploads"

function authorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET
  if (!secret) return false
  const given = Buffer.from(request.headers.get("authorization") ?? "")
  const expected = Buffer.from(`Bearer ${secret}`)
  return given.length === expected.length && timingSafeEqual(given, expected)
}

export async function GET(request: Request) {
  if (!authorized(request)) {
    return Response.json({ error: "Unauthorized" }, { status: 401 })
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) {
    return Response.json({ error: "Cleanup is not configured" }, { status: 500 })
  }
  const admin = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  })

  const deps: CleanupDeps = {
    async list(prefix, offset, limit) {
      const { data, error } = await admin.storage
        .from(BUCKET)
        .list(prefix, { limit, offset, sortBy: { column: "name", order: "asc" } })
      if (error || !data) throw new Error(`Storage list failed for "${prefix}"`)
      return data.map((e) => ({ name: e.name, id: e.id ?? null }))
    },
    async existingSessionIds(ids) {
      const { data, error } = await admin.from("sessions").select("id").in("id", ids)
      if (error || !data) throw new Error("Sessions lookup failed")
      return new Set(data.map((r: { id: string }) => r.id))
    },
    async hasAnySession() {
      const { data, error } = await admin.from("sessions").select("id").limit(1)
      if (error || !data) throw new Error("Sessions lookup failed")
      return data.length > 0
    },
    async remove(paths) {
      const { error } = await admin.storage.from(BUCKET).remove(paths)
      if (error) throw new Error("Storage delete failed")
    },
  }

  const dryRun = new URL(request.url).searchParams.get("dryRun") === "1"
  try {
    const summary = await cleanupOrphanedUploads(deps, { dryRun })
    return Response.json(summary)
  } catch (err) {
    const message = err instanceof Error ? err.message : "Cleanup failed"
    return Response.json({ error: message }, { status: 500 })
  }
}
