import { supabase } from "@/lib/supabase"
import { linkSessionToAccount, unlinkSessionFromAccount } from "@/lib/api"
import { getOwnerToken } from "@/lib/ownerToken"
import { UserSession } from "@/types"

// Links a session to the signed-in account. Writes go through an RPC: an
// owner link needs this device's owner token, so it can't be forged.
// `userId` is kept for callers; the server uses the signed-in user.
export async function addUserSession(params: {
  userId: string
  sessionId: string
  participantId: string
  role: "owner" | "friend"
  joinedAt?: string
}): Promise<{ data?: UserSession; error?: Error }> {
  let ownerToken: string | null = null
  if (params.role === "owner") {
    ownerToken = getOwnerToken(params.sessionId)
    if (!ownerToken) {
      return { error: new Error("This device doesn't have owner access to this session") }
    }
  }
  try {
    const data = await linkSessionToAccount({
      sessionId: params.sessionId,
      participantId: params.participantId,
      ownerToken,
      joinedAt: params.joinedAt,
    })
    return { data }
  } catch (err) {
    return { error: err instanceof Error ? err : new Error(String(err)) }
  }
}

export async function removeUserSession(params: {
  userId: string
  sessionId: string
}): Promise<{ error?: Error }> {
  try {
    await unlinkSessionFromAccount(params.sessionId)
    return {}
  } catch (err) {
    return { error: err instanceof Error ? err : new Error(String(err)) }
  }
}

// Reads stay on the table: RLS only returns the caller's own rows.
export async function getUserSessions(
  userId: string
): Promise<{ data?: UserSession[]; error?: Error }> {
  const { data, error } = await supabase
    .from("user_sessions")
    .select("*")
    .eq("user_id", userId)
    .order("joined_at", { ascending: false })

  if (error) return { error: new Error(error.message) }
  return { data: data ?? [] }
}

export async function userHasSession(params: {
  userId: string
  sessionId: string
}): Promise<boolean> {
  const { data } = await supabase
    .from("user_sessions")
    .select("id")
    .eq("user_id", params.userId)
    .eq("session_id", params.sessionId)
    .maybeSingle()

  return data !== null
}
