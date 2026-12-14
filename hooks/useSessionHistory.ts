"use client"

import { useEffect, useState } from "react"
import { getSessionBundles, SessionBundle } from "@/lib/api"
import { getStoredSessions, StoredSession } from "@/lib/sessionHistory"
import { computeSessionBills, fromSen } from "@/lib/billing"
import { useAuth } from "@/contexts/AuthContext"
import { useUserSessions } from "@/hooks/useUserSessions"

export type SessionHistoryItem = {
  sessionId: string
  participantId: string
  sessionName: string
  role: "owner" | "friend"
  joinedAt: string
  lastVisitedAt: string
  createdAt: string
  status: "settled" | "pending" | "active"
  outstandingAmount: number
  totalAmount: number
  isStale: boolean
  fetchError: boolean
}

function cachedErrorItem(stored: StoredSession): SessionHistoryItem {
  return {
    sessionId: stored.sessionId,
    participantId: stored.participantId,
    sessionName: stored.sessionName,
    role: stored.role,
    joinedAt: stored.joinedAt,
    lastVisitedAt: stored.lastVisitedAt || stored.joinedAt,
    createdAt: stored.joinedAt,
    status: "active",
    outstandingAmount: 0,
    totalAmount: 0,
    isStale: false,
    fetchError: true,
  }
}

function staleItem(stored: StoredSession): SessionHistoryItem {
  return {
    sessionId: stored.sessionId,
    participantId: stored.participantId,
    sessionName: stored.sessionName,
    role: stored.role,
    joinedAt: stored.joinedAt,
    lastVisitedAt: stored.lastVisitedAt || stored.joinedAt,
    createdAt: stored.joinedAt,
    status: "active",
    outstandingAmount: 0,
    totalAmount: 0,
    isStale: true,
    fetchError: false,
  }
}

function toHistoryItem(stored: StoredSession, bundle: SessionBundle): SessionHistoryItem {
  const { session, items, charges, assignments, payments, participants } = bundle

  // Same engine as the session page, so the list and the page never
  // disagree. "Settled" is computed live (bug #7), never read from
  // sessions.status.
  const result = computeSessionBills({
    session,
    participants,
    items,
    assignments,
    payments,
    charges,
  })

  const base = {
    sessionId: stored.sessionId,
    participantId: stored.participantId,
    sessionName: session.name,
    joinedAt: stored.joinedAt,
    lastVisitedAt: stored.lastVisitedAt || stored.joinedAt,
    createdAt: session.created_at,
    isStale: false,
    fetchError: false,
  }

  if (stored.role === "owner") {
    return {
      ...base,
      role: "owner",
      status: result.settled ? "settled" : "pending",
      outstandingAmount: fromSen(Math.max(0, result.totalBillSen - result.collectedSen)),
      totalAmount: fromSen(result.totalBillSen),
    }
  }

  const mine = result.bills.find((b) => b.participant.id === stored.participantId)
  if (!mine) return staleItem(stored)
  const owedSen = Math.max(mine.amountOwedSen, mine.unpaid.totalSen)
  let status: "settled" | "pending" | "active"
  if (owedSen > 0 || mine.totals.pendingSen > 0) status = "pending"
  else if (mine.totals.verifiedSen > 0) status = "settled"
  else status = "active"

  return {
    ...base,
    role: "friend",
    status,
    outstandingAmount: fromSen(owedSen),
    totalAmount: fromSen(mine.bill.totalSen),
  }
}

// Loads all sessions in batches of 50 (the RPC limit). A failed batch marks
// only its own sessions as fetch errors.
async function fetchAll(stored: StoredSession[]): Promise<SessionHistoryItem[]> {
  const out: SessionHistoryItem[] = []
  for (let i = 0; i < stored.length; i += 50) {
    const chunk = stored.slice(i, i + 50)
    try {
      const bundles = await getSessionBundles(chunk.map((s) => s.sessionId))
      const byId = new Map(bundles.map((b) => [b.session.id, b]))
      for (const s of chunk) {
        const bundle = byId.get(s.sessionId)
        // Missing from the result: session deleted from DB
        out.push(bundle ? toHistoryItem(s, bundle) : staleItem(s))
      }
    } catch {
      out.push(...chunk.map(cachedErrorItem))
    }
  }
  return out
}

export function useSessionHistory() {
  const { user } = useAuth()
  const { userSessions, loading: userSessionsLoading } = useUserSessions()

  const [items, setItems] = useState<SessionHistoryItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  // Read localStorage synchronously on init so page can skip skeletons
  // when there are truly no stored sessions (avoids layout flicker)
  const [storedCount] = useState<number>(() => {
    if (typeof window === "undefined") return 0
    try {
      const raw = localStorage.getItem("splitto:sessions")
      return raw ? (JSON.parse(raw) as unknown[]).length : 0
    } catch {
      return 0
    }
  })

  const load = async () => {
    setLoading(true)
    setError(null)
    try {
      const stored = getStoredSessions()

      // Merge localStorage + DB sources, deduped by sessionId. localStorage
      // wins on conflict since it carries the user's own device state.
      const sessionMap = new Map<string, StoredSession>()
      for (const s of stored) {
        sessionMap.set(s.sessionId, s)
      }
      if (user) {
        for (const us of userSessions) {
          if (!sessionMap.has(us.session_id)) {
            sessionMap.set(us.session_id, {
              sessionId: us.session_id,
              participantId: us.participant_id,
              role: us.role,
              sessionName: "Session",
              joinedAt: us.joined_at,
              lastVisitedAt: us.joined_at,
            })
          }
        }
      }

      const merged = Array.from(sessionMap.values())
      if (merged.length === 0) {
        setItems([])
        setLoading(false)
        return
      }
      const results = await fetchAll(merged)
      results.sort((a, b) => {
        const aTime = a.lastVisitedAt || a.joinedAt
        const bTime = b.lastVisitedAt || b.joinedAt
        return new Date(bTime).getTime() - new Date(aTime).getTime()
      })
      setItems(results)
    } catch (e: any) {
      // Total failure (e.g. Supabase down) — fall back to cached names with fetchError
      const stored = getStoredSessions()
      setItems(stored.map(cachedErrorItem))
      setError(e?.message || "Failed to load sessions")
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    // Wait for user_sessions to resolve before merging, so signed-in loads
    // don't briefly show a localStorage-only list then jump.
    if (user && userSessionsLoading) {
      setLoading(true)
      return
    }
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, userSessions, userSessionsLoading])

  return { items, loading, error, storedCount, refresh: load }
}
