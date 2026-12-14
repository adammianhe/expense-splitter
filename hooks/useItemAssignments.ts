"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import * as api from "@/lib/api"
import { ItemAssignment } from "@/types"
import { toast } from "sonner"
import { friendlyError } from "@/lib/errors"

// Claims (solo ticks and share groups) for one session. Data comes from the
// session bundle; writes go through RPCs that enforce the quantity rules on
// the server. Solo +/- stays optimistic so the counter and the bill total
// move instantly, then reconciles when the bundle reloads.
export function useItemAssignments(
  sessionId: string,
  participantId: string | null,
  serverAssignments: ItemAssignment[],
  reload: () => Promise<void>
) {
  const [allAssignments, setAllAssignments] = useState<ItemAssignment[]>(serverAssignments)
  const pendingWrites = useRef(0)
  // Solo writes run one after another so fast taps land in order.
  const soloQueue = useRef<Promise<unknown>>(Promise.resolve())

  // Reconcile from the bundle whenever it changes, unless a write of ours is
  // still in flight (its reload will bring the final state).
  useEffect(() => {
    if (pendingWrites.current === 0) setAllAssignments(serverAssignments)
  }, [serverAssignments])

  // Solo claims map: item_id -> quantity (solo rows only, not rejected)
  const soloQty = useMemo(() => {
    const map = new Map<string, number>()
    if (!participantId) return map
    for (const row of allAssignments) {
      if (
        row.participant_id === participantId &&
        row.share_group_id === null &&
        row.status !== "rejected"
      ) {
        map.set(row.item_id, Number(row.quantity) || 1)
      }
    }
    return map
  }, [allAssignments, participantId])

  const withWrite = async <T,>(fn: () => Promise<T>): Promise<T> => {
    pendingWrites.current++
    try {
      return await fn()
    } finally {
      pendingWrites.current--
      await reload()
    }
  }

  // ============================================
  // SOLO CLAIMS
  // ============================================

  const patchAssignmentsForSolo = (
    prev: ItemAssignment[],
    itemId: string,
    newQty: number
  ): ItemAssignment[] => {
    const idx = prev.findIndex(
      (a) =>
        a.item_id === itemId &&
        a.participant_id === participantId &&
        a.share_group_id === null
    )
    if (newQty <= 0) {
      if (idx === -1) return prev
      const next = [...prev]
      next.splice(idx, 1)
      return next
    }
    if (idx === -1) {
      const now = new Date().toISOString()
      return [
        ...prev,
        {
          id: `optimistic-${itemId}-${participantId}`,
          item_id: itemId,
          participant_id: participantId as string,
          assigned_by_participant_id: participantId,
          status: "confirmed",
          quantity: newQty,
          share_group_id: null,
          created_at: now,
          updated_at: now,
        },
      ]
    }
    const next = [...prev]
    next[idx] = { ...next[idx], quantity: newQty }
    return next
  }

  const setSoloItemQty = async (itemId: string, newQty: number) => {
    if (!participantId) return
    const currentQty = soloQty.get(itemId) || 0
    const target = Math.max(0, newQty)
    if (target === currentQty) return

    setAllAssignments((prev) => patchAssignmentsForSolo(prev, itemId, target))

    // Count the write now, so a reload that lands before it runs does not wipe
    // the optimistic value. On error the reload puts the real numbers back.
    pendingWrites.current++
    const run = soloQueue.current.then(async () => {
      try {
        await api.setSoloQty(sessionId, participantId, itemId, target)
      } catch (err) {
        toast.error(friendlyError(err))
      } finally {
        pendingWrites.current--
        await reload()
      }
    })
    soloQueue.current = run
    await run
  }

  const incrementSolo = async (itemId: string) => {
    const current = soloQty.get(itemId) || 0
    await setSoloItemQty(itemId, current + 1)
  }

  const decrementSolo = async (itemId: string) => {
    const current = soloQty.get(itemId) || 0
    if (current <= 0) return
    await setSoloItemQty(itemId, current - 1)
  }

  // ============================================
  // SHARE GROUPS
  // ============================================

  // Create a new share: creator confirmed, tagged people pending.
  // `takeFromSolo`: how many of the creator's own unpaid solo units this share
  // converts (tick-then-share). The server moves them in the same transaction,
  // so nothing is counted twice (bug #8).
  const createShare = async (
    itemId: string,
    quantity: number,
    taggedParticipantIds: string[],
    takeFromSolo: number = 0
  ) => {
    if (!participantId) return
    if (taggedParticipantIds.length === 0) {
      throw new Error("Tag at least one person")
    }
    if (quantity < 1) {
      throw new Error("Quantity must be at least 1")
    }
    await withWrite(() =>
      api.createShare({
        sessionId,
        participantId,
        itemId,
        qty: quantity,
        tagged: taggedParticipantIds,
        takeFromSolo,
      })
    )
  }

  // Accept, reject and remove are fired from buttons without a catch, so the
  // error is shown here and not rethrown.
  const withErrorToast = async (fn: () => Promise<unknown>, fallback: string) => {
    try {
      await withWrite(fn)
    } catch (err) {
      toast.error(friendlyError(err, fallback))
    }
  }

  const confirmShare = async (shareGroupId: string) => {
    if (!participantId) return
    await withErrorToast(
      () => api.respondShare(sessionId, participantId, shareGroupId, true),
      "Could not accept the share. Please try again."
    )
  }

  const rejectShare = async (shareGroupId: string) => {
    if (!participantId) return
    await withErrorToast(
      () => api.respondShare(sessionId, participantId, shareGroupId, false),
      "Could not reject the share. Please try again."
    )
  }

  // Remove an entire share group (only the creator can do this)
  const removeShare = async (shareGroupId: string) => {
    if (!participantId) return
    await withErrorToast(
      () => api.removeShare(sessionId, participantId, shareGroupId),
      "Could not remove the share. Please try again."
    )
  }

  return {
    soloQty,
    allAssignments,
    incrementSolo,
    decrementSolo,
    setSoloItemQty,
    createShare,
    confirmShare,
    rejectShare,
    removeShare,
  }
}
