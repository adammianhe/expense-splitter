"use client"

import * as api from "@/lib/api"
import { NO_OWNER_ACCESS_MESSAGE } from "@/lib/ownerToken"
import { Payment } from "@/types"

// Payment rounds for one session. Each round is its own row; verify/unverify
// act on that one round. Data comes from the session bundle; writes are RPCs
// (participant actions use the participant id, owner actions the owner token).
export function usePayments(
  sessionId: string,
  payments: Payment[],
  ownerToken: string | null,
  reload: () => Promise<void>
) {
  const owner = () => {
    if (!ownerToken) throw new Error(NO_OWNER_ACCESS_MESSAGE)
    return { sessionId, ownerToken }
  }

  const after = async <T,>(p: Promise<T>) => {
    try {
      await p
    } finally {
      await reload()
    }
  }

  // Claim a payment round. `amount`/`paidItemIds`/etc are the DELTA (what is
  // newly being paid for), computed by the caller from ParticipantBill.unpaid*.
  const claimPayment = async (
    participantId: string,
    amount: number,
    method: "qr" | "cash",
    paidItemIds: string[],
    paidItemQuantities: Record<string, number>,
    paidShareGroupIds: string[]
  ) => {
    await after(
      api.claimPayment(sessionId, participantId, method, {
        amount,
        itemIds: paidItemIds,
        itemQuantities: paidItemQuantities,
        shareGroupIds: paidShareGroupIds,
      })
    )
  }

  const getPayments = (participantId: string): Payment[] =>
    payments.filter((p) => p.participant_id === participantId)

  // Verify a claimed payment (owner action)
  const verifyPayment = async (paymentId: string) => {
    await after(api.verifyPayment(owner(), paymentId))
  }

  // Unverify a payment (owner caught a false claim)
  const unverifyPayment = async (paymentId: string) => {
    await after(api.unverifyPayment(owner(), paymentId))
  }

  // Cancel an unverified payment (participant action). Kept for the owner's
  // history view, excluded everywhere else.
  const cancelPayment = async (participantId: string, paymentId: string) => {
    await after(api.cancelPayment(sessionId, participantId, paymentId))
  }

  // Mark someone as paid in cash (owner action): new verified round.
  const markAsCash = async (
    participantId: string,
    amount: number,
    paidItemIds: string[],
    paidItemQuantities: Record<string, number>,
    paidShareGroupIds: string[]
  ) => {
    await after(
      api.markAsPaid(owner(), participantId, {
        amount,
        itemIds: paidItemIds,
        itemQuantities: paidItemQuantities,
        shareGroupIds: paidShareGroupIds,
      })
    )
  }

  // Owner confirms their own items: straight to verified.
  const ownerConfirmPayment = async (
    participantId: string,
    amount: number,
    paidItemIds: string[],
    paidItemQuantities: Record<string, number>,
    paidShareGroupIds: string[]
  ) => {
    await after(
      api.ownerConfirm(owner(), participantId, {
        amount,
        itemIds: paidItemIds,
        itemQuantities: paidItemQuantities,
        shareGroupIds: paidShareGroupIds,
      })
    )
  }

  return {
    payments,
    claimPayment,
    getPayments,
    verifyPayment,
    unverifyPayment,
    cancelPayment,
    markAsCash,
    ownerConfirmPayment,
  }
}
