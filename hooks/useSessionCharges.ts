"use client"

import * as api from "@/lib/api"
import { NO_OWNER_ACCESS_MESSAGE } from "@/lib/ownerToken"
import { SessionCharge } from "@/types"

// Tax / service / tip lines (owner only).
export function useSessionCharges(
  sessionId: string,
  charges: SessionCharge[],
  ownerToken: string | null,
  reload: () => Promise<void>
) {
  const owner = () => {
    if (!ownerToken) throw new Error(NO_OWNER_ACCESS_MESSAGE)
    return { sessionId, ownerToken }
  }

  const addCharge = async (
    label: string | null,
    chargeType: "percentage" | "fixed",
    chargeValue: number
  ): Promise<SessionCharge> => {
    try {
      return await api.upsertCharge(owner(), null, label, chargeType, chargeValue)
    } finally {
      await reload()
    }
  }

  const updateCharge = async (
    id: string,
    fields: Partial<Pick<SessionCharge, "label" | "charge_type" | "charge_value">>
  ) => {
    const current = charges.find((c) => c.id === id)
    if (!current) throw new Error("Charge not found")
    const next = { ...current, ...fields }
    try {
      await api.upsertCharge(owner(), id, next.label, next.charge_type, Number(next.charge_value))
    } finally {
      await reload()
    }
  }

  const deleteCharge = async (id: string) => {
    try {
      await api.deleteCharge(owner(), id)
    } finally {
      await reload()
    }
  }

  return { charges, addCharge, updateCharge, deleteCharge }
}
