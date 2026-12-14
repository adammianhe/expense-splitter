"use client"

import { useEffect, useState } from "react"
import { useAuth } from "@/contexts/AuthContext"
import { claimLegacyOwner, linkSessionToAccount, recoverOwnerToken, verifyOwnerToken } from "@/lib/api"
import { clearOwnerToken, getOwnerToken, saveOwnerToken } from "@/lib/ownerToken"
import { Participant } from "@/types"

export type OwnerAccess =
  | { status: "not-owner"; token: null }
  | { status: "checking"; token: null }
  | { status: "granted"; token: string }
  | { status: "denied"; token: null }

// Finds the owner token for this device:
//   1. the one saved in localStorage (checked against the server),
//   2. recover_owner_token, if signed in with the account linked as owner,
//   3. claim_legacy_owner, for sessions made before owner tokens existed.
// If all fail the owner screen is read-only.
export function useOwnerAccess(sessionId: string, participant: Participant | null): OwnerAccess {
  const { user, loading: authLoading } = useAuth()
  const isOwner = !!participant?.is_owner
  const participantId = participant?.id ?? null
  const userId = user?.id ?? null
  const key = `${sessionId}:${participantId}`
  const [result, setResult] = useState<{ key: string; access: OwnerAccess } | null>(null)

  useEffect(() => {
    if (!isOwner || !participantId) return
    if (authLoading) return

    let cancelled = false
    const settle = (access: OwnerAccess) => {
      if (!cancelled) setResult({ key, access })
    }
    const grant = (token: string) => {
      saveOwnerToken(sessionId, token)
      settle({ status: "granted", token })
    }

    ;(async () => {
      const saved = getOwnerToken(sessionId)
      if (saved) {
        try {
          if (await verifyOwnerToken(sessionId, saved)) return grant(saved)
          clearOwnerToken(sessionId)
        } catch {
          // Network trouble: keep the saved token and let actions report errors.
          return grant(saved)
        }
      }

      if (userId) {
        try {
          const recovered = await recoverOwnerToken(sessionId)
          if (recovered) return grant(recovered)
        } catch {
          // try the next option
        }
      }

      try {
        const claimed = await claimLegacyOwner(sessionId, participantId)
        if (claimed) {
          if (userId) {
            // Make the account an owner link too, so other devices can recover.
            linkSessionToAccount({ sessionId, participantId, ownerToken: claimed }).catch(() => {})
          }
          return grant(claimed)
        }
      } catch {
        // fall through to denied
      }

      settle({ status: "denied", token: null })
    })()

    return () => {
      cancelled = true
    }
  }, [key, sessionId, isOwner, participantId, userId, authLoading])

  if (!isOwner || !participantId) return { status: "not-owner", token: null }
  if (!result || result.key !== key) return { status: "checking", token: null }
  return result.access
}
