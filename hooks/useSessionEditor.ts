"use client"

import * as api from "@/lib/api"
import { NO_OWNER_ACCESS_MESSAGE } from "@/lib/ownerToken"
import { Payment } from "@/types"
import type { AssignmentRow } from "@/lib/billing"

// Owner edits to items and people. The server enforces the same rules
// (paid items can't change, people with ticks or payments can't be removed);
// the checks here only keep the UI from offering what will fail.
export function useSessionEditor(
  sessionId: string,
  payments: Payment[],
  ownerToken: string | null,
  onChangeReload: () => Promise<void>
) {
  const owner = () => {
    if (!ownerToken) throw new Error(NO_OWNER_ACCESS_MESSAGE)
    return { sessionId, ownerToken }
  }

  const after = async (p: Promise<unknown>) => {
    try {
      await p
    } finally {
      await onChangeReload()
    }
  }

  // Check if item is locked (paid by anyone)
  const isItemLocked = (itemId: string): boolean =>
    payments.some((p) => p.paid_item_ids?.includes(itemId))

  const addItem = async (name: string, price: number, quantity: number = 1) => {
    if (!name.trim()) throw new Error("Item name required")
    if (price < 0) throw new Error("Price cannot be negative")
    if (quantity < 1) throw new Error("Quantity must be at least 1")
    await after(api.addItem(owner(), name.trim(), price, quantity))
  }

  const updateItem = async (itemId: string, name: string, price: number, quantity: number = 1) => {
    if (isItemLocked(itemId)) {
      throw new Error("Cannot edit, item already paid by someone")
    }
    if (!name.trim()) throw new Error("Item name required")
    if (price < 0) throw new Error("Price cannot be negative")
    if (quantity < 1) throw new Error("Quantity must be at least 1")
    await after(api.updateItem(owner(), itemId, name.trim(), price, quantity))
  }

  const deleteItem = async (itemId: string) => {
    if (isItemLocked(itemId)) {
      throw new Error("Cannot delete, item already paid by someone")
    }
    await after(api.deleteItem(owner(), itemId))
  }

  const canDeleteParticipant = (
    participantId: string,
    allAssignments: AssignmentRow[]
  ): boolean => {
    const hasTicks = allAssignments.some(
      (a) => a.participant_id === participantId && a.status !== "rejected"
    )
    const hasPayment = payments.some((p) => p.participant_id === participantId)
    return !hasTicks && !hasPayment
  }

  const addParticipant = async (name: string) => {
    if (!name.trim()) throw new Error("Name required")
    await after(api.addParticipant(owner(), name.trim()))
  }

  const deleteParticipant = async (participantId: string) => {
    await after(api.deleteParticipant(owner(), participantId))
  }

  return {
    isItemLocked,
    addItem,
    updateItem,
    deleteItem,
    canDeleteParticipant,
    addParticipant,
    deleteParticipant,
  }
}
