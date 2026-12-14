// Image uploads for the session-uploads bucket.
//
// POST   { sessionId, ownerToken, contentType, size? }
//        -> { path, token, publicUrl }  (signed upload URL, file goes straight to Storage)
// DELETE { sessionId, ownerToken, url }  -> { ok: true }
//
// Only the session owner (proved by the owner token) can upload or delete.
// The server picks the file path, so nobody can write outside their session
// folder. Uses SUPABASE_SERVICE_ROLE_KEY, which must stay server side.
//
// POST is rate limited per client IP and per session, and refused once the
// session folder holds MAX_FILES_PER_SESSION files. The rate limits are in
// memory, so they are per serverless instance and best effort only (see
// lib/rateLimit.ts). The file cap is exact: it counts files in Storage.

import { createClient } from "@supabase/supabase-js"
import { clientIp, createRateLimiter, type RateLimitResult } from "@/lib/rateLimit"

const BUCKET = "session-uploads"
const MAX_BYTES = 5 * 1024 * 1024

// A full session can hold 31 images (1 QR, 20 receipts, 10 payment QRs) and
// they are all uploaded right after create, so the IP limit sits above that.
const WINDOW_MS = 10 * 60 * 1000
const uploadsPerIp = createRateLimiter({ limit: 40, windowMs: WINDOW_MS })
const uploadsPerSession = createRateLimiter({ limit: 30, windowMs: WINDOW_MS })
const MAX_FILES_PER_SESSION = 30

const EXT_BY_TYPE: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/heic": "heic",
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const TOKEN_RE = /^[0-9a-f]{64}$/

function fail(status: number, error: string) {
  return Response.json({ error }, { status })
}

function tooMany(result: RateLimitResult) {
  const seconds = Math.max(1, Math.ceil(result.retryAfterMs / 1000))
  return Response.json(
    { error: "Too many uploads. Please wait a few minutes and try again." },
    { status: 429, headers: { "Retry-After": String(seconds) } }
  )
}

// Number of files directly in the session folder, or null if Storage could
// not be read.
async function countSessionFiles(admin: Admin, sessionId: string): Promise<number | null> {
  const { data, error } = await admin.storage
    .from(BUCKET)
    .list(sessionId, { limit: MAX_FILES_PER_SESSION + 1 })
  if (error || !data) return null
  // Folder placeholders have no id; only count real files.
  return data.filter((f) => f.id).length
}

function adminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) return null
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
}

type Admin = NonNullable<ReturnType<typeof adminClient>>

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body = await request.json()
    return body && typeof body === "object" ? (body as Record<string, unknown>) : null
  } catch {
    return null
  }
}

// Returns an error Response, or null when the caller owns the session.
async function checkOwner(
  admin: Admin,
  sessionId: unknown,
  ownerToken: unknown
): Promise<Response | null> {
  if (typeof sessionId !== "string" || !UUID_RE.test(sessionId)) {
    return fail(400, "Invalid session")
  }
  if (typeof ownerToken !== "string" || !TOKEN_RE.test(ownerToken)) {
    return fail(403, "Only the session owner can upload images")
  }
  const { data, error } = await admin.rpc("verify_owner_token", {
    p_session_id: sessionId,
    p_owner_token: ownerToken,
  })
  if (error) return fail(500, "Could not check owner access")
  if (data !== true) return fail(403, "Only the session owner can upload images")
  return null
}

// Paths a session may delete: its own folder, plus the older layouts.
function isSessionPath(sessionId: string, path: string): boolean {
  if (path.includes("..") || path.startsWith("/")) return false
  const sid = sessionId.toLowerCase()
  const p = path.toLowerCase()
  return (
    p.startsWith(`${sid}/`) ||
    p.startsWith(`receipts/${sid}/`) ||
    p.startsWith(`payment-methods/${sid}/`)
  )
}

function pathFromPublicUrl(url: string): string | null {
  const marker = `/storage/v1/object/public/${BUCKET}/`
  const i = url.indexOf(marker)
  if (i === -1) return null
  try {
    return decodeURIComponent(url.slice(i + marker.length).split("?")[0])
  } catch {
    return null
  }
}

export async function POST(request: Request) {
  // Checked first, so bad tokens and bad bodies also count.
  const perIp = uploadsPerIp.check(`ip:${clientIp(request)}`)
  if (!perIp.ok) return tooMany(perIp)

  const admin = adminClient()
  if (!admin) return fail(500, "Uploads are not configured")

  const body = await readBody(request)
  if (!body) return fail(400, "Invalid request")

  const denied = await checkOwner(admin, body.sessionId, body.ownerToken)
  if (denied) return denied
  const sessionId = body.sessionId as string

  const perSession = uploadsPerSession.check(`session:${sessionId.toLowerCase()}`)
  if (!perSession.ok) return tooMany(perSession)

  const contentType = typeof body.contentType === "string" ? body.contentType.toLowerCase() : ""
  const ext = EXT_BY_TYPE[contentType]
  if (!ext) return fail(400, "Only JPEG, PNG, WebP or HEIC images are allowed")

  if (body.size !== undefined) {
    const size = Number(body.size)
    if (!Number.isFinite(size) || size <= 0) return fail(400, "Invalid file size")
    if (size > MAX_BYTES) return fail(400, "Image too large (max 5 MB)")
  }

  const fileCount = await countSessionFiles(admin, sessionId)
  if (fileCount === null) return fail(500, "Could not start the upload")
  if (fileCount >= MAX_FILES_PER_SESSION) {
    return fail(
      409,
      `This session already has ${MAX_FILES_PER_SESSION} images. Delete one before adding more.`
    )
  }

  const path = `${sessionId}/${crypto.randomUUID()}.${ext}`
  const { data, error } = await admin.storage.from(BUCKET).createSignedUploadUrl(path)
  if (error || !data) return fail(500, "Could not start the upload")

  const { data: pub } = admin.storage.from(BUCKET).getPublicUrl(path)
  return Response.json({ path: data.path, token: data.token, publicUrl: pub.publicUrl })
}

export async function DELETE(request: Request) {
  const admin = adminClient()
  if (!admin) return fail(500, "Uploads are not configured")

  const body = await readBody(request)
  if (!body) return fail(400, "Invalid request")

  const denied = await checkOwner(admin, body.sessionId, body.ownerToken)
  if (denied) return denied
  const sessionId = body.sessionId as string

  const path = typeof body.url === "string" ? pathFromPublicUrl(body.url) : null
  if (!path || !isSessionPath(sessionId, path)) {
    return fail(400, "That file does not belong to this session")
  }

  const { error } = await admin.storage.from(BUCKET).remove([path])
  if (error) return fail(500, "Could not delete the file")
  return Response.json({ ok: true })
}
