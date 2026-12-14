// Client side of /api/upload. The server checks the owner token, picks the
// path and hands back a signed upload URL; the file then goes straight to
// Supabase Storage without passing through our server.

import { supabase } from "@/lib/supabase"

const BUCKET = "session-uploads"
const MAX_BYTES = 5 * 1024 * 1024
const ALLOWED = ["image/jpeg", "image/png", "image/webp", "image/heic"]

async function errorFrom(res: Response): Promise<Error> {
  try {
    const body = await res.json()
    if (body?.error) return new Error(body.error)
  } catch {
    // fall through
  }
  if (res.status === 429) {
    return new Error("Too many uploads. Please wait a few minutes and try again.")
  }
  return new Error(`Upload failed (${res.status})`)
}

/** Uploads one image for a session and returns its public URL. */
export async function uploadSessionImage(
  sessionId: string,
  ownerToken: string,
  file: File
): Promise<string> {
  const contentType = (file.type || "").toLowerCase()
  if (!ALLOWED.includes(contentType)) {
    throw new Error("Only JPEG, PNG, WebP or HEIC images are allowed")
  }
  if (file.size > MAX_BYTES) {
    throw new Error("Image too large (max 5 MB)")
  }

  const res = await fetch("/api/upload", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sessionId, ownerToken, contentType, size: file.size }),
  })
  if (!res.ok) throw await errorFrom(res)
  const { path, token, publicUrl } = (await res.json()) as {
    path: string
    token: string
    publicUrl: string
  }

  const { error } = await supabase.storage
    .from(BUCKET)
    .uploadToSignedUrl(path, token, file, { contentType, cacheControl: "3600" })
  if (error) throw new Error(error.message)

  return publicUrl
}

/** Best-effort delete of a session image by its public URL. */
export async function deleteSessionImage(
  sessionId: string,
  ownerToken: string,
  url: string
): Promise<void> {
  const res = await fetch("/api/upload", {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sessionId, ownerToken, url }),
  })
  if (!res.ok) throw await errorFrom(res)
}
