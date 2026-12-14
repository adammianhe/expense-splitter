import { describe, expect, it } from "vitest"
import type { Item, Participant, Payment, Session, SessionCharge } from "@/types"
import {
  AssignmentRow,
  canMarkAsPaid,
  computeChargesSen,
  computeLockedItemIds,
  computeSessionBills,
  formatSen,
  maxShareableQty,
  soloUnitsConsumedByShare,
  splitShareCost,
  toSen,
} from "./billing"

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const T0 = "2026-12-01T10:00:00Z"

const session = (over: Partial<Session> = {}): Session => ({
  id: "s1",
  name: "Mamak night",
  mode: "normal",
  tax_type: null,
  tax_value: 0,
  service_type: null,
  service_value: 0,
  qr_image_url: null,
  receipt_image_url: null,
  status: "open",
  created_at: T0,
  updated_at: T0,
  ...over,
})

const person = (id: string, is_owner = false): Participant => ({
  id,
  session_id: "s1",
  name: id.toUpperCase(),
  is_owner,
  created_at: T0,
  updated_at: T0,
})

const item = (id: string, price: number, quantity = 1): Item => ({
  id,
  session_id: "s1",
  name: id,
  price,
  quantity,
  created_at: T0,
  updated_at: T0,
})

const solo = (participant: string, itemId: string, quantity = 1): AssignmentRow => ({
  item_id: itemId,
  participant_id: participant,
  assigned_by_participant_id: participant,
  status: "confirmed",
  quantity,
  share_group_id: null,
})

const share = (
  group: string,
  itemId: string,
  creator: string,
  members: Record<string, "pending" | "confirmed" | "rejected">,
  quantity = 1
): AssignmentRow[] =>
  Object.entries(members).map(([pid, status]) => ({
    item_id: itemId,
    participant_id: pid,
    assigned_by_participant_id: creator,
    status: pid === creator ? "confirmed" : status,
    quantity,
    share_group_id: group,
  }))

let payN = 0
const payment = (
  participant: string,
  amountRm: number,
  status: Payment["status"],
  covers: { items?: Record<string, number>; shares?: string[]; itemIds?: string[] } = {},
  minutesAfter = payN++
): Payment => ({
  id: `pay-${participant}-${minutesAfter}`,
  session_id: "s1",
  participant_id: participant,
  amount_paid: amountRm,
  status,
  method: "qr",
  paid_item_ids: covers.itemIds ?? Object.keys(covers.items ?? {}),
  paid_item_quantities: covers.items ?? {},
  paid_share_group_ids: covers.shares ?? [],
  created_at: new Date(Date.parse(T0) + minutesAfter * 60_000).toISOString(),
  updated_at: T0,
})

const charge = (type: "percentage" | "fixed", value: number, label = "Charge"): SessionCharge => ({
  id: `c-${label}`,
  session_id: "s1",
  label,
  charge_type: type,
  charge_value: value,
  display_order: 0,
  created_at: T0,
})

const owner = person("owner", true)
const ali = person("ali")
const abu = person("abu")

function run(args: {
  items: Item[]
  assignments?: AssignmentRow[]
  payments?: Payment[]
  charges?: SessionCharge[]
  participants?: Participant[]
}) {
  return computeSessionBills({
    session: session(),
    participants: args.participants ?? [owner, ali, abu],
    items: args.items,
    assignments: args.assignments ?? [],
    payments: args.payments ?? [],
    charges: args.charges ?? [],
  })
}
const billOf = (r: ReturnType<typeof run>, id: string) => r.bills.find((b) => b.participant.id === id)!

// ---------------------------------------------------------------------------

describe("money helpers", () => {
  it("converts RM to sen without float noise", () => {
    expect(toSen(1.005)).toBe(101)
    expect(toSen("12.30")).toBe(1230)
    expect(toSen(0.1 + 0.2)).toBe(30)
    expect(formatSen(333)).toBe("3.33")
  })
})

describe("share rounding (bug #3)", () => {
  it("RM 10 over 3 people: two pay 3.33, the creator pays 3.34", () => {
    expect(splitShareCost(1000, 3)).toEqual({ baseSen: 333, creatorSen: 334, remainderSen: 1 })
  })

  it("creator absorbs the remainder and the group adds up exactly", () => {
    const r = run({
      items: [item("pizza", 10)],
      assignments: share("g1", "pizza", "ali", { ali: "confirmed", abu: "confirmed", owner: "confirmed" }),
    })
    expect(billOf(r, "ali").bill.subtotalSen).toBe(334)
    expect(billOf(r, "ali").claim.roundingAbsorbedSen).toBe(1)
    expect(billOf(r, "abu").bill.subtotalSen).toBe(333)
    expect(billOf(r, "owner").bill.subtotalSen).toBe(333)
    const sum = r.bills.reduce((s, b) => s + b.bill.subtotalSen, 0)
    expect(sum).toBe(1000)
  })

  it("pending shares cost nothing until everyone confirms", () => {
    const r = run({
      items: [item("pizza", 10)],
      assignments: share("g1", "pizza", "ali", { ali: "confirmed", abu: "pending" }),
    })
    expect(billOf(r, "ali").bill.subtotalSen).toBe(0)
    expect(billOf(r, "ali").claim.hasPendingShares).toBe(true)
  })
})

describe("charges", () => {
  it("fixed charge is split against the full bill, not just what's claimed so far", () => {
    // RM 10 fixed service on a RM 40 bill. Ali ticks RM 10 of it first.
    const charges = [charge("fixed", 10, "Service")]
    const r = run({ items: [item("a", 10), item("b", 30)], assignments: [solo("ali", "a")], charges })
    // Old code charged Ali the whole RM 10 here. Correct: 10/40 x 10 = RM 2.50.
    expect(billOf(r, "ali").bill.chargesSen).toBe(250)
    expect(billOf(r, "ali").bill.totalSen).toBe(1250)
  })

  it("percentage charges round per line to the nearest sen", () => {
    expect(computeChargesSen(333, 1000, [{ label: "SST", charge_type: "percentage", charge_value: 6 }])[0].amountSen).toBe(20)
  })

  it("summary total includes charges on the whole bill", () => {
    const r = run({ items: [item("a", 100)], charges: [charge("percentage", 10, "Service"), charge("percentage", 6, "SST")] })
    expect(r.totalBillSen).toBe(11600)
  })
})

describe("unpaid delta / multi-round payments", () => {
  it("second round only charges the new items", () => {
    const r = run({
      items: [item("burger", 8, 5)],
      assignments: [solo("ali", "burger", 3)],
      payments: [payment("ali", 16, "verified", { items: { burger: 2 } })],
    })
    const b = billOf(r, "ali")
    expect(b.unpaid.itemQuantities).toEqual({ burger: 1 })
    expect(b.unpaid.totalSen).toBe(800)
  })

  it("rounds always add up to the exact total even with percentage charges", () => {
    // 3 x RM 3.33 with 6% SST. Paying one at a time must not leave 0.01 behind.
    const charges = [charge("percentage", 6, "SST")]
    const items = [item("teh", 3.33, 3)]
    const assignments = [solo("ali", "teh", 3)]
    let payments: Payment[] = []
    for (let paid = 0; paid < 3; paid++) {
      const r = run({ items, assignments: [solo("ali", "teh", paid + 1)], payments, charges })
      const delta = billOf(r, "ali").unpaid
      payments = [...payments, payment("ali", delta.totalSen / 100, "verified", { items: delta.itemQuantities })]
    }
    const final = run({ items, assignments, payments, charges })
    const b = billOf(final, "ali")
    expect(b.unpaid.totalSen).toBe(0)
    expect(b.amountOwedSen).toBe(0)
    expect(b.totals.verifiedSen).toBe(b.bill.totalSen)
  })

  it("a pending share doesn't block paying for solo items on the same item (bug #4)", () => {
    const r = run({
      items: [item("burger", 8, 3)],
      assignments: [solo("ali", "burger", 1), ...share("g1", "burger", "ali", { ali: "confirmed", abu: "pending" })],
    })
    const b = billOf(r, "ali")
    expect(b.unpaid.totalSen).toBe(800)
    expect(b.unpaid.itemQuantities).toEqual({ burger: 1 })
    expect(b.unpaid.shareGroupIds).toEqual([])
  })

  it("confirmed share appears in the delta and its item id is listed", () => {
    const r = run({
      items: [item("pizza", 10)],
      assignments: share("g1", "pizza", "ali", { ali: "confirmed", abu: "confirmed" }),
    })
    const b = billOf(r, "abu")
    expect(b.unpaid.shareGroupIds).toEqual(["g1"])
    expect(b.unpaid.itemIds).toEqual(["pizza"])
    expect(b.unpaid.totalSen).toBe(500)
  })

  it("unverified rounds don't count as paid", () => {
    const r = run({
      items: [item("nasi", 8)],
      assignments: [solo("ali", "nasi")],
      payments: [payment("ali", 8, "unverified", { items: { nasi: 1 } })],
    })
    const b = billOf(r, "ali")
    expect(b.unpaid.totalSen).toBe(800)
    expect(b.isUnverified).toBe(true)
  })

  it("cancelled rounds are ignored when deciding isUnverified", () => {
    const r = run({
      items: [item("nasi", 8)],
      assignments: [solo("ali", "nasi")],
      payments: [
        payment("ali", 8, "unverified", { items: { nasi: 1 } }, 1),
        payment("ali", 8, "cancelled", { items: { nasi: 1 } }, 2),
      ],
    })
    expect(billOf(r, "ali").isUnverified).toBe(true)
  })
})

describe("Mark as Paid visibility (bug #2)", () => {
  it("shows when they ticked and haven't paid", () => {
    const r = run({ items: [item("nasi", 8)], assignments: [solo("ali", "nasi")] })
    expect(canMarkAsPaid(billOf(r, "ali"))).toBe(true)
  })
  it("hides while a payment is awaiting verification", () => {
    const r = run({
      items: [item("nasi", 8)],
      assignments: [solo("ali", "nasi")],
      payments: [payment("ali", 8, "claimed", { items: { nasi: 1 } })],
    })
    expect(canMarkAsPaid(billOf(r, "ali"))).toBe(false)
  })
  it("hides for someone who hasn't ticked anything, and for the owner", () => {
    const r = run({ items: [item("nasi", 8)], assignments: [solo("owner", "nasi")] })
    expect(canMarkAsPaid(billOf(r, "abu"))).toBe(false)
    expect(canMarkAsPaid(billOf(r, "owner"))).toBe(false)
  })
})

describe("sharing quantities (bugs #1, #8, #10)", () => {
  it("can't share anything when every unit is claimed by others", () => {
    const a = [solo("abu", "teh", 2)]
    expect(maxShareableQty(a, item("teh", 2, 2), "ali", 0).max).toBe(0)
  })

  it("own unpaid solo units can be converted into a share", () => {
    const a = [solo("ali", "teh", 2)]
    const m = maxShareableQty(a, item("teh", 2, 2), "ali", 0)
    expect(m).toEqual({ max: 2, fromSolo: 2, fromRemaining: 0 })
    expect(soloUnitsConsumedByShare(1, m.fromRemaining, m.fromSolo)).toBe(1)
  })

  it("paid solo units can't be shared", () => {
    const a = [solo("ali", "teh", 2)]
    expect(maxShareableQty(a, item("teh", 2, 2), "ali", 2).max).toBe(0)
  })

  it("unclaimed units are used before the user's own tick", () => {
    const a = [solo("ali", "teh", 1)]
    const m = maxShareableQty(a, item("teh", 2, 3), "ali", 0)
    expect(m.max).toBe(3)
    expect(soloUnitsConsumedByShare(2, m.fromRemaining, m.fromSolo)).toBe(0)
    expect(soloUnitsConsumedByShare(3, m.fromRemaining, m.fromSolo)).toBe(1)
  })
})

describe("locking", () => {
  it("locks only when a non-owner has paid and the item is fully claimed", () => {
    const items = [item("teh", 2, 2)]
    const participants = [owner, ali, abu]
    const paid = [payment("ali", 2, "verified", { items: { teh: 1 } })]
    expect(computeLockedItemIds(items, participants, [solo("ali", "teh", 1)], paid).has("teh")).toBe(false)
    expect(computeLockedItemIds(items, participants, [solo("ali", "teh", 1), solo("abu", "teh", 1)], paid).has("teh")).toBe(true)
  })

  it("owner payments and unverified payments never lock", () => {
    const items = [item("teh", 2, 1)]
    const a = [solo("owner", "teh", 1)]
    expect(computeLockedItemIds(items, [owner, ali], a, [payment("owner", 2, "verified", { items: { teh: 1 } })]).size).toBe(0)
    expect(computeLockedItemIds(items, [owner, ali], [solo("ali", "teh")], [payment("ali", 2, "unverified", { items: { teh: 1 } })]).size).toBe(0)
  })
})

describe("settled is live (bug #7)", () => {
  const items = [item("nasi", 8)]
  const assignments = [solo("ali", "nasi")]
  const payments = [payment("ali", 8, "verified", { items: { nasi: 1 } })]

  it("settled when everything is claimed and paid", () => {
    expect(run({ items, assignments, payments }).settled).toBe(true)
  })
  it("flips back when the owner adds an item", () => {
    expect(run({ items: [...items, item("teh", 2)], assignments, payments }).settled).toBe(false)
  })
  it("not settled while a payment awaits verification", () => {
    expect(run({ items, assignments, payments: [payment("ali", 8, "claimed", { items: { nasi: 1 } })] }).settled).toBe(false)
  })
  it("not settled while a share is pending", () => {
    const a = share("g1", "nasi", "ali", { ali: "confirmed", abu: "pending" })
    expect(run({ items, assignments: a, payments: [] }).settled).toBe(false)
  })
  it("an empty session is not settled", () => {
    expect(run({ items: [] }).settled).toBe(false)
  })
})

describe("summary", () => {
  it("reports unclaimed items for the owner", () => {
    const r = run({ items: [item("teh", 2.5, 3), item("roti", 1.5)], assignments: [solo("ali", "teh")] })
    expect(r.unclaimed).toEqual([
      { itemId: "teh", name: "teh", qty: 2, amountSen: 500 },
      { itemId: "roti", name: "roti", qty: 1, amountSen: 150 },
    ])
    expect(r.unclaimedSen).toBe(650)
  })
})
