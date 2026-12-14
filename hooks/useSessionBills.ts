"use client"

import { useMemo } from "react"
import { Item, Participant, Session, Payment, SessionCharge } from "@/types"
import { ChargeLine } from "@/lib/utils"
import {
  AssignmentRow,
  ChargeLineSen,
  ParticipantBillSen,
  SessionBillsSen,
  computeSessionBills,
  fromSen,
} from "@/lib/billing"

// RM-denominated view of lib/billing's results. All the rules live in
// lib/billing.ts; this hook only memoises and converts sen -> RM for the UI.
export type ParticipantBill = {
  participant: Participant
  subtotal: number
  chargeLines: ChargeLine[]
  totalCharges: number
  total: number

  payments: Payment[]
  claimedPayments: Payment[]
  verifiedPayments: Payment[]
  unverifiedPayments: Payment[]

  verifiedAmount: number
  pendingAmount: number
  unverifiedAmount: number
  overpaidAmount: number

  isClaimed: boolean
  isVerified: boolean
  isUnverified: boolean
  hasTicked: boolean
  amountPaid: number
  amountOwed: number
  hasPendingShares: boolean

  paidItemQuantities: Record<string, number>
  paidShareGroupIds: Set<string>

  unpaidItemIds: string[]
  unpaidItemQuantities: Record<string, number>
  unpaidShareGroupIds: string[]
  unpaidSubtotal: number
  unpaidChargeLines: ChargeLine[]
  unpaidTotal: number

  /** Sen this person absorbs from share rounding (shown as a small label). */
  roundingAbsorbed: number
  /** Raw sen-level result, for helpers like canMarkAsPaid. */
  raw: ParticipantBillSen
}

export type SessionSummary = {
  totalBill: number
  itemsSubtotal: number
  chargeLines: ChargeLine[]
  totalCollected: number
  totalPending: number
  totalOutstanding: number
  unclaimedTotal: number
  settled: boolean
}

const toLines = (lines: ChargeLineSen[]): ChargeLine[] =>
  lines.map(({ amountSen, ...rest }) => ({ ...rest, amount: fromSen(amountSen) }))

function toParticipantBill(b: ParticipantBillSen): ParticipantBill {
  return {
    participant: b.participant,
    subtotal: fromSen(b.bill.subtotalSen),
    chargeLines: toLines(b.bill.chargeLines),
    totalCharges: fromSen(b.bill.chargesSen),
    total: fromSen(b.bill.totalSen),
    payments: b.payments,
    claimedPayments: b.payments.filter((p) => p.status === "claimed"),
    verifiedPayments: b.payments.filter((p) => p.status === "verified"),
    unverifiedPayments: b.payments.filter((p) => p.status === "unverified"),
    verifiedAmount: fromSen(b.totals.verifiedSen),
    pendingAmount: fromSen(b.totals.pendingSen),
    unverifiedAmount: fromSen(b.totals.unverifiedSen),
    overpaidAmount: fromSen(b.overpaidSen),
    isClaimed: b.isClaimed,
    isVerified: b.isVerified,
    isUnverified: b.isUnverified,
    hasTicked: b.hasTicked,
    amountPaid: fromSen(b.totals.verifiedSen),
    amountOwed: fromSen(b.amountOwedSen),
    hasPendingShares: b.claim.hasPendingShares,
    paidItemQuantities: b.totals.paidItemQuantities,
    paidShareGroupIds: b.totals.paidShareGroupIds,
    unpaidItemIds: b.unpaid.itemIds,
    unpaidItemQuantities: b.unpaid.itemQuantities,
    unpaidShareGroupIds: b.unpaid.shareGroupIds,
    unpaidSubtotal: fromSen(b.unpaid.subtotalSen),
    unpaidChargeLines: toLines(b.unpaid.chargeLines),
    unpaidTotal: fromSen(b.unpaid.totalSen),
    roundingAbsorbed: fromSen(b.claim.roundingAbsorbedSen),
    raw: b,
  }
}

function toSummary(r: SessionBillsSen): SessionSummary {
  return {
    totalBill: fromSen(r.totalBillSen),
    itemsSubtotal: fromSen(r.itemsSubtotalSen),
    chargeLines: toLines(r.chargeLines),
    totalCollected: fromSen(r.collectedSen),
    totalPending: fromSen(r.pendingSen),
    totalOutstanding: fromSen(r.outstandingSen),
    unclaimedTotal: fromSen(r.unclaimedSen),
    settled: r.settled,
  }
}

export function useSessionBills(
  session: Session | null,
  participants: Participant[],
  items: Item[],
  allAssignments: AssignmentRow[],
  payments: Payment[],
  charges: SessionCharge[] = []
): { bills: ParticipantBill[]; summary: SessionSummary } {
  return useMemo(() => {
    if (!session) {
      return {
        bills: [],
        summary: {
          totalBill: 0,
          itemsSubtotal: 0,
          chargeLines: [],
          totalCollected: 0,
          totalPending: 0,
          totalOutstanding: 0,
          unclaimedTotal: 0,
          settled: false,
        },
      }
    }
    const r = computeSessionBills({
      session,
      participants,
      items,
      assignments: allAssignments,
      payments,
      charges,
    })
    return { bills: r.bills.map(toParticipantBill), summary: toSummary(r) }
  }, [session, participants, items, allAssignments, payments, charges])
}
