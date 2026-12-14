"use client"

import { useEffect, useState } from "react"
import { supabase } from "@/lib/supabase"
import { getStoredSessions, StoredSession } from "@/lib/sessionHistory"
import { computeSessionBills, fromSen } from "@/lib/billing"
import { Session, Item, SessionCharge, Participant, Payment } from "@/types"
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

async function fetchOne(stored: StoredSession): Promise<SessionHistoryItem> {
  const staleResult: SessionHistoryItem = {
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

  try {
    const [sessionRes, itemsRes, chargesRes, assignmentsRes, paymentsRes, participantsRes] =
      await Promise.all([
        supabase
          .from("sessions")
          .select("*")
          .eq("id", stored.sessionId)
          .maybeSingle(),
        supabase
          .from("items")
          .select("*")
          .eq("session_id", stored.sessionId),
        supabase
          .from("session_charges")
          .select("*")
          .eq("session_id", stored.sessionId)
          .order("display_order"),
        supabase
          .from("item_assignments")
          .select("*, items!inner(session_id)")
          .eq("items.session_id", stored.sessionId),
        supabase
          .from("payments")
          .select("*")
          .eq("session_id", stored.sessionId),
        supabase
          .from("participants")
          .select("*")
          .eq("session_id", stored.sessionId),
      ])

    // Network / auth error on the primary session query
    if (sessionRes.error) return cachedErrorItem(stored)

    // Session deleted from DB
    if (!sessionRes.data) return staleResult

    const session = sessionRes.data as Session
    // Use empty arrays for secondary table failures (non-critical)
    const items = (itemsRes.data || []) as Item[]
    const charges = (chargesRes.data || []) as SessionCharge[]
    const allAssignments = assignmentsRes.data || []
    const payments = (paymentsRes.data || []) as Payment[]
    const participants = (participantsRes.data || []) as Participant[]

    // Same engine as the session page, so the list and the page never
    // disagree. "Settled" is computed live (bug #7), never read from
    // sessions.status.
    const result = computeSessionBills({
      session,
      participants,
      items,
      assignments: allAssignments,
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
    if (!mine) return staleResult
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
  } catch {
    return cachedErrorItem(stored)
  }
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
      const results = await Promise.all(merged.map(fetchOne))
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
