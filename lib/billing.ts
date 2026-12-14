// ============================================================================
// Splitto billing engine
//
// Every rule about claims, shares, charges, payments, locking and "settled"
// lives here as pure functions, so the UI only renders what this returns and
// the rules are covered by tests (lib/billing.test.ts).
//
// All money is handled in integer SEN internally (RM 1.00 = 100 sen). The DB
// still stores RM numerics; convert at the boundary with toSen / fromSen.
// ============================================================================

import type {
  Item,
  ItemAssignment,
  Participant,
  Payment,
  Session,
  SessionCharge,
} from "@/types"

export type Sen = number

/** RM (number or numeric string from Postgres) -> integer sen. */
export function toSen(rm: number | string | null | undefined): Sen {
  const n = Number(rm ?? 0)
  if (!Number.isFinite(n)) return 0
  // toFixed(4) first so float noise like 1.005 * 100 = 100.4999... rounds correctly
  return Math.round(Number((n * 100).toFixed(4)))
}

/** Integer sen -> RM number with 2dp, for storing or legacy display code. */
export function fromSen(sen: Sen): number {
  return Math.round(sen) / 100
}

/** "12.50" style string. */
export function formatSen(sen: Sen): string {
  return (Math.round(sen) / 100).toFixed(2)
}

/** Assignments come from Supabase as loose rows; only these fields are used. */
export type AssignmentRow = Pick<
  ItemAssignment,
  | "item_id"
  | "participant_id"
  | "assigned_by_participant_id"
  | "status"
  | "quantity"
  | "share_group_id"
> & { id?: string }

// ============================================================================
// SHARE SPLITTING
// ============================================================================

/**
 * Split `costSen` across `memberCount` people. Everyone pays the floor; the
 * share's creator absorbs the leftover sen (e.g. 1000 / 3 -> 333, 333, 334).
 */
export function splitShareCost(costSen: Sen, memberCount: number) {
  if (memberCount <= 0) return { baseSen: 0, creatorSen: 0, remainderSen: 0 }
  const baseSen = Math.floor(costSen / memberCount)
  const remainderSen = costSen - baseSen * memberCount
  return { baseSen, creatorSen: baseSen + remainderSen, remainderSen }
}

export type ShareGroupInfo = {
  groupId: string
  itemId: string
  quantity: number
  creatorId: string | null
  members: { participantId: string; status: "pending" | "confirmed" | "rejected" }[]
  allConfirmed: boolean
  anyRejected: boolean
  /** Still reserves quantity: at least one member is not rejected. */
  isActive: boolean
}

/** All share groups for one item (or every item if itemId is omitted). */
export function getShareGroups(
  assignments: AssignmentRow[],
  itemId?: string
): ShareGroupInfo[] {
  const byGroup = new Map<string, AssignmentRow[]>()
  for (const a of assignments) {
    if (a.share_group_id === null || a.share_group_id === undefined) continue
    if (itemId !== undefined && a.item_id !== itemId) continue
    const list = byGroup.get(a.share_group_id) || []
    list.push(a)
    byGroup.set(a.share_group_id, list)
  }
  return Array.from(byGroup.entries()).map(([groupId, rows]) => {
    // Creator = assigned_by of the rows (every row in a group shares it).
    const creatorId =
      rows.find((r) => r.assigned_by_participant_id)?.assigned_by_participant_id ?? null
    return {
      groupId,
      itemId: rows[0].item_id,
      quantity: Number(rows[0].quantity) || 0,
      creatorId,
      members: rows.map((r) => ({ participantId: r.participant_id, status: r.status })),
      allConfirmed: rows.every((r) => r.status === "confirmed"),
      anyRejected: rows.some((r) => r.status === "rejected"),
      isActive: rows.some((r) => r.status !== "rejected"),
    }
  })
}

/** What one participant owes for one confirmed share group, in sen. */
export function shareGroupPortionSen(
  group: ShareGroupInfo,
  participantId: string,
  unitPriceSen: Sen
): Sen {
  if (!group.allConfirmed) return 0
  if (!group.members.some((m) => m.participantId === participantId)) return 0
  const { baseSen, creatorSen } = splitShareCost(
    group.quantity * unitPriceSen,
    group.members.length
  )
  // If the creator somehow isn't a member, nobody absorbs the remainder
  // explicitly; fall back to the first member so the total still adds up.
  const absorberId = group.members.some((m) => m.participantId === group.creatorId)
    ? group.creatorId
    : group.members[0].participantId
  return participantId === absorberId ? creatorSen : baseSen
}

// ============================================================================
// CLAIM QUANTITIES
// ============================================================================

export function getSoloQty(
  assignments: AssignmentRow[],
  participantId: string,
  itemId: string
): number {
  const row = assignments.find(
    (a) =>
      a.item_id === itemId &&
      a.participant_id === participantId &&
      a.share_group_id === null &&
      a.status !== "rejected"
  )
  return row ? Number(row.quantity) || 0 : 0
}

/** Units of an item spoken for: solo claims + every active (not fully rejected) share group. */
export function getTotalClaimed(assignments: AssignmentRow[], itemId: string): number {
  const solo = assignments
    .filter(
      (a) => a.item_id === itemId && a.share_group_id === null && a.status !== "rejected"
    )
    .reduce((s, a) => s + (Number(a.quantity) || 0), 0)
  const shares = getShareGroups(assignments, itemId)
    .filter((g) => g.isActive)
    .reduce((s, g) => s + g.quantity, 0)
  return solo + shares
}

export function getRemainingQty(assignments: AssignmentRow[], item: Item): number {
  return Number(item.quantity) - getTotalClaimed(assignments, item.id)
}

/**
 * The most units this participant can put into a new share right now:
 * whatever nobody has claimed, plus their own solo units they haven't paid
 * for yet (sharing converts those, it doesn't double-count them).
 */
export function maxShareableQty(
  assignments: AssignmentRow[],
  item: Item,
  participantId: string,
  paidSoloQty: number
): { max: number; fromSolo: number; fromRemaining: number } {
  const remaining = Math.max(0, getRemainingQty(assignments, item))
  const unpaidSolo = Math.max(0, getSoloQty(assignments, participantId, item.id) - paidSoloQty)
  return { max: remaining + unpaidSolo, fromSolo: unpaidSolo, fromRemaining: remaining }
}

/**
 * How many of a new share's units come out of the creator's own solo tick.
 * Unclaimed units are used first, so a user who only ticked what they
 * themselves ate keeps that tick unless the share needs it.
 */
export function soloUnitsConsumedByShare(
  shareQty: number,
  fromRemaining: number,
  fromSolo: number
): number {
  return Math.min(fromSolo, Math.max(0, shareQty - fromRemaining))
}

// ============================================================================
// CHARGES (tax / service / tip)
// ============================================================================

export type ChargeLike = {
  label: string | null
  charge_type: "percentage" | "fixed"
  charge_value: number
}

export type ChargeLineSen = ChargeLike & { amountSen: Sen }

/** Prefer session_charges rows; fall back to legacy tax/service columns. */
export function resolveCharges(session: Session, charges: ChargeLike[]): ChargeLike[] {
  if (charges && charges.length > 0) {
    return charges.map((c) => ({
      label: c.label,
      charge_type: c.charge_type,
      charge_value: Number(c.charge_value),
    }))
  }
  const out: ChargeLike[] = []
  if (session.tax_type && Number(session.tax_value) > 0) {
    out.push({ label: "Tax", charge_type: session.tax_type, charge_value: Number(session.tax_value) })
  }
  if (session.service_type && Number(session.service_value) > 0) {
    out.push({
      label: "Service Charge",
      charge_type: session.service_type,
      charge_value: Number(session.service_value),
    })
  }
  return out
}

/**
 * Charges owed on `subtotalSen`.
 * - percentage: subtotal x rate
 * - fixed: split by this subtotal's share of the WHOLE BILL's item subtotal,
 *   so a person's share doesn't change depending on who else has claimed yet.
 */
export function computeChargesSen(
  subtotalSen: Sen,
  billItemsSubtotalSen: Sen,
  charges: ChargeLike[]
): ChargeLineSen[] {
  return charges.map((c) => {
    let amountSen = 0
    if (c.charge_type === "percentage") {
      amountSen = Math.round((subtotalSen * Number(c.charge_value)) / 100)
    } else if (billItemsSubtotalSen > 0) {
      amountSen = Math.round((toSen(c.charge_value) * subtotalSen) / billItemsSubtotalSen)
    }
    return { ...c, charge_value: Number(c.charge_value), amountSen }
  })
}

// ============================================================================
// PER-PARTICIPANT BILLS
// ============================================================================

export type ParticipantClaim = {
  /** Sen owed for current solo + confirmed share claims (before charges). */
  subtotalSen: Sen
  soloQtyByItem: Record<string, number>
  /** Confirmed share groups this participant is in -> their portion in sen. */
  confirmedSharesSen: Record<string, Sen>
  /** Sen this participant absorbs from share rounding, for the transparency label. */
  roundingAbsorbedSen: Sen
  hasPendingShares: boolean
}

export function computeParticipantClaim(
  participantId: string,
  items: Item[],
  assignments: AssignmentRow[]
): ParticipantClaim {
  let subtotalSen = 0
  let roundingAbsorbedSen = 0
  const soloQtyByItem: Record<string, number> = {}
  const confirmedSharesSen: Record<string, Sen> = {}
  let hasPendingShares = false

  for (const item of items) {
    const priceSen = toSen(item.price)
    const solo = getSoloQty(assignments, participantId, item.id)
    if (solo > 0) {
      soloQtyByItem[item.id] = solo
      subtotalSen += solo * priceSen
    }
    for (const g of getShareGroups(assignments, item.id)) {
      const isMember = g.members.some((m) => m.participantId === participantId)
      if (!isMember) continue
      if (g.allConfirmed) {
        const portion = shareGroupPortionSen(g, participantId, priceSen)
        confirmedSharesSen[g.groupId] = portion
        subtotalSen += portion
        const { baseSen } = splitShareCost(g.quantity * priceSen, g.members.length)
        roundingAbsorbedSen += portion - baseSen
      } else if (g.isActive && !g.anyRejected) {
        hasPendingShares = true
      }
    }
  }
  return { subtotalSen, soloQtyByItem, confirmedSharesSen, roundingAbsorbedSen, hasPendingShares }
}

export type BillSen = {
  subtotalSen: Sen
  chargeLines: ChargeLineSen[]
  chargesSen: Sen
  totalSen: Sen
}

export function billFor(subtotalSen: Sen, billItemsSubtotalSen: Sen, charges: ChargeLike[]): BillSen {
  const chargeLines = computeChargesSen(subtotalSen, billItemsSubtotalSen, charges)
  const chargesSen = chargeLines.reduce((s, l) => s + l.amountSen, 0)
  return { subtotalSen, chargeLines, chargesSen, totalSen: subtotalSen + chargesSen }
}

export type PaymentTotals = {
  verifiedSen: Sen
  pendingSen: Sen
  unverifiedSen: Sen
  /** Solo units already paid (verified + claimed rounds only). */
  paidItemQuantities: Record<string, number>
  paidShareGroupIds: Set<string>
}

export function aggregatePayments(payments: Payment[]): PaymentTotals {
  let verifiedSen = 0
  let pendingSen = 0
  let unverifiedSen = 0
  const paidItemQuantities: Record<string, number> = {}
  const paidShareGroupIds = new Set<string>()
  for (const p of payments) {
    const amt = toSen(p.amount_paid)
    if (p.status === "verified") verifiedSen += amt
    else if (p.status === "claimed") pendingSen += amt
    else if (p.status === "unverified") unverifiedSen += amt
    if (p.status === "verified" || p.status === "claimed") {
      for (const [itemId, qty] of Object.entries(p.paid_item_quantities || {})) {
        paidItemQuantities[itemId] = (paidItemQuantities[itemId] || 0) + Number(qty)
      }
      for (const gid of p.paid_share_group_ids || []) paidShareGroupIds.add(gid)
    }
  }
  return { verifiedSen, pendingSen, unverifiedSen, paidItemQuantities, paidShareGroupIds }
}

export type UnpaidDelta = {
  itemIds: string[]
  itemQuantities: Record<string, number>
  shareGroupIds: string[]
  subtotalSen: Sen
  chargeLines: ChargeLineSen[]
  totalSen: Sen
}

/**
 * What a new payment round should cover right now.
 *
 * Total is computed as bill(everything claimed) - bill(already paid part),
 * so successive rounds always add up to exactly the full bill, never off by
 * a sen from rounding each round's charges separately.
 *
 * Pending (unconfirmed) shares are simply not part of the claim yet; they
 * never block paying for anything else (bug #4).
 */
export function computeUnpaidDelta(
  claim: ParticipantClaim,
  paid: Pick<PaymentTotals, "paidItemQuantities" | "paidShareGroupIds">,
  items: Item[],
  billItemsSubtotalSen: Sen,
  charges: ChargeLike[]
): UnpaidDelta {
  const itemIds: string[] = []
  const itemQuantities: Record<string, number> = {}
  const shareGroupIds: string[] = []
  let paidPartSen = 0

  for (const item of items) {
    const priceSen = toSen(item.price)
    const solo = claim.soloQtyByItem[item.id] || 0
    const paidQty = Math.min(solo, paid.paidItemQuantities[item.id] || 0)
    paidPartSen += paidQty * priceSen
    const delta = solo - paidQty
    if (delta > 0) {
      itemIds.push(item.id)
      itemQuantities[item.id] = delta
    }
  }

  for (const [gid, portion] of Object.entries(claim.confirmedSharesSen)) {
    if (paid.paidShareGroupIds.has(gid)) {
      paidPartSen += portion
    } else {
      shareGroupIds.push(gid)
    }
  }

  const full = billFor(claim.subtotalSen, billItemsSubtotalSen, charges)
  const paidPart = billFor(paidPartSen, billItemsSubtotalSen, charges)
  const chargeLines = full.chargeLines.map((line, i) => ({
    ...line,
    amountSen: Math.max(0, line.amountSen - paidPart.chargeLines[i].amountSen),
  }))
  const subtotalSen = Math.max(0, claim.subtotalSen - paidPartSen)
  const totalSen = Math.max(0, full.totalSen - paidPart.totalSen)

  return { itemIds, itemQuantities, shareGroupIds, subtotalSen, chargeLines, totalSen }
}

/** Item ids that a set of share groups belong to (payment rows list them in paid_item_ids). */
export function itemIdsForShareGroups(
  assignments: AssignmentRow[],
  groupIds: string[]
): string[] {
  const set = new Set(groupIds)
  const out = new Set<string>()
  for (const a of assignments) {
    if (a.share_group_id && set.has(a.share_group_id)) out.add(a.item_id)
  }
  return Array.from(out)
}

// ============================================================================
// SESSION-LEVEL
// ============================================================================

export function itemsSubtotalSen(items: Item[]): Sen {
  return items.reduce((s, i) => s + toSen(i.price) * (Number(i.quantity) || 0), 0)
}

export type UnclaimedItem = { itemId: string; name: string; qty: number; amountSen: Sen }

export function getUnclaimedItems(items: Item[], assignments: AssignmentRow[]): UnclaimedItem[] {
  const out: UnclaimedItem[] = []
  for (const item of items) {
    const remaining = getRemainingQty(assignments, item)
    if (remaining > 0) {
      out.push({ itemId: item.id, name: item.name, qty: remaining, amountSen: remaining * toSen(item.price) })
    }
  }
  return out
}

/**
 * Items new people can't tick: a non-owner has a verified or still-pending
 * payment on it AND every unit is spoken for. Owner payments never lock
 * (owner overpaying is just recovering their own money).
 */
export function computeLockedItemIds(
  items: Item[],
  participants: Participant[],
  assignments: AssignmentRow[],
  payments: Payment[]
): Set<string> {
  const ownerIds = new Set(participants.filter((p) => p.is_owner).map((p) => p.id))
  const paidByNonOwner = new Set<string>()
  for (const p of payments) {
    if (ownerIds.has(p.participant_id)) continue
    if (p.status !== "verified" && p.status !== "claimed") continue
    for (const id of p.paid_item_ids || []) paidByNonOwner.add(id)
  }
  const locked = new Set<string>()
  for (const item of items) {
    if (!paidByNonOwner.has(item.id)) continue
    if (getTotalClaimed(assignments, item.id) >= Number(item.quantity)) locked.add(item.id)
  }
  return locked
}

/**
 * Settled is always computed live, never trusted from a saved flag (bug #7):
 * there is at least one item, every unit is claimed, no share is still
 * waiting for confirmation, no payment is waiting for the owner, and nobody
 * owes anything.
 */
export function isSessionSettled(args: {
  items: Item[]
  assignments: AssignmentRow[]
  payments: Payment[]
  bills: { amountOwedSen: Sen; unpaidTotalSen: Sen }[]
}): boolean {
  const { items, assignments, payments, bills } = args
  if (items.length === 0) return false
  if (items.some((i) => getRemainingQty(assignments, i) > 0)) return false
  if (getShareGroups(assignments).some((g) => g.isActive && !g.allConfirmed)) return false
  if (payments.some((p) => p.status === "claimed")) return false
  return bills.every((b) => b.amountOwedSen === 0 && b.unpaidTotalSen === 0)
}

// ============================================================================
// FULL SESSION COMPUTATION
// ============================================================================

export type ParticipantBillSen = {
  participant: Participant
  claim: ParticipantClaim
  bill: BillSen
  payments: Payment[] // newest first
  totals: PaymentTotals
  unpaid: UnpaidDelta
  amountOwedSen: Sen
  overpaidSen: Sen
  isClaimed: boolean
  isVerified: boolean
  isUnverified: boolean
  hasTicked: boolean
}

export type SessionBillsSen = {
  bills: ParticipantBillSen[]
  itemsSubtotalSen: Sen
  chargeLines: ChargeLineSen[]
  totalBillSen: Sen
  collectedSen: Sen
  pendingSen: Sen
  outstandingSen: Sen
  unclaimed: UnclaimedItem[]
  unclaimedSen: Sen
  settled: boolean
}

export function computeSessionBills(input: {
  session: Session
  participants: Participant[]
  items: Item[]
  assignments: AssignmentRow[]
  payments: Payment[]
  charges: SessionCharge[] | ChargeLike[]
}): SessionBillsSen {
  const { session, participants, items, assignments, payments } = input
  const charges = resolveCharges(session, input.charges as ChargeLike[])
  const itemsSub = itemsSubtotalSen(items)

  const bills: ParticipantBillSen[] = participants.map((participant) => {
    const claim = computeParticipantClaim(participant.id, items, assignments)
    const bill = billFor(claim.subtotalSen, itemsSub, charges)
    const mine = payments
      .filter((p) => p.participant_id === participant.id)
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
    const totals = aggregatePayments(mine)
    const unpaid = computeUnpaidDelta(claim, totals, items, itemsSub, charges)
    // Payment rows also list the item ids of the share groups they cover.
    unpaid.itemIds = Array.from(
      new Set([...unpaid.itemIds, ...itemIdsForShareGroups(assignments, unpaid.shareGroupIds)])
    )

    const amountOwedSen = Math.max(0, bill.totalSen - totals.verifiedSen - totals.pendingSen)
    const overpaidSen = Math.max(0, totals.verifiedSen - bill.totalSen)
    const mostRecentActive = mine.find((p) => p.status !== "cancelled") || null

    return {
      participant,
      claim,
      bill,
      payments: mine,
      totals,
      unpaid,
      amountOwedSen,
      overpaidSen,
      isClaimed: totals.pendingSen > 0,
      isVerified: totals.verifiedSen > 0 && amountOwedSen === 0 && totals.pendingSen === 0,
      isUnverified: mostRecentActive?.status === "unverified" && unpaid.totalSen > 0,
      hasTicked: claim.subtotalSen > 0 || claim.hasPendingShares,
    }
  })

  const summary = billFor(itemsSub, itemsSub, charges)
  const collectedSen = bills.reduce((s, b) => s + b.totals.verifiedSen, 0)
  const pendingSen = bills.reduce((s, b) => s + b.totals.pendingSen, 0)
  const unclaimed = getUnclaimedItems(items, assignments)

  return {
    bills,
    itemsSubtotalSen: itemsSub,
    chargeLines: summary.chargeLines,
    totalBillSen: summary.totalSen,
    collectedSen,
    pendingSen,
    outstandingSen: Math.max(0, summary.totalSen - collectedSen - pendingSen),
    unclaimed,
    unclaimedSen: unclaimed.reduce((s, u) => s + u.amountSen, 0),
    settled: isSessionSettled({
      items,
      assignments,
      payments,
      bills: bills.map((b) => ({ amountOwedSen: b.amountOwedSen, unpaidTotalSen: b.unpaid.totalSen })),
    }),
  }
}

// ============================================================================
// OWNER DASHBOARD HELPERS
// ============================================================================

/** Bug #2: "Mark as Paid" only while they owe something and have nothing awaiting verification. */
export function canMarkAsPaid(b: ParticipantBillSen): boolean {
  return !b.participant.is_owner && b.unpaid.totalSen > 0 && b.totals.pendingSen === 0
}
