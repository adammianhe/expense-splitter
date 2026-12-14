"use client"

import { Item, Participant } from "@/types"
import {
  AssignmentRow,
  formatSen,
  getRemainingQty,
  getShareGroups,
  maxShareableQty,
  shareGroupPortionSen,
  splitShareCost,
  toSen,
} from "@/lib/billing"
import { Lock, Users } from "lucide-react"

type Props = {
  item: Item
  me: Participant
  participants: Participant[]
  assignments: AssignmentRow[]
  mySolo: number
  myPaidQty: number
  paidShareGroupIds: Set<string>
  /** Item is closed to new tickers (a non-owner paid and it's fully claimed). */
  lockedForNew: boolean
  /** My locked quantity is from a round still awaiting the owner. */
  pendingVerification: boolean
  variant: "friend" | "owner"
  onIncrement: () => void
  onDecrement: () => void
  onConfirmShare: (groupId: string) => void
  onRejectShare: (groupId: string) => void
  onRemoveShare: (groupId: string) => void
  onOpenShare: () => void
}

/** One item row: tick counter, who claimed it, shares, and the share action. */
export default function ItemClaimCard({
  item,
  me,
  participants,
  assignments,
  mySolo,
  myPaidQty,
  paidShareGroupIds,
  lockedForNew,
  pendingVerification,
  variant,
  onIncrement,
  onDecrement,
  onConfirmShare,
  onRejectShare,
  onRemoveShare,
  onOpenShare,
}: Props) {
  const priceSen = toSen(item.price)
  const nameOf = (id: string) => participants.find((p) => p.id === id)?.name || "Unknown"

  const shareGroups = getShareGroups(assignments, item.id)
  const remaining = getRemainingQty(assignments, item)
  const shareable = maxShareableQty(assignments, item, me.id, myPaidQty)

  let myShareSen = mySolo * priceSen
  let myRoundingSen = 0
  for (const g of shareGroups) {
    const portion = shareGroupPortionSen(g, me.id, priceSen)
    if (portion > 0) {
      myShareSen += portion
      myRoundingSen += portion - splitShareCost(g.quantity * priceSen, g.members.length).baseSen
    }
  }

  const lockedByOthers = lockedForNew && mySolo === 0
  const canDecrement = mySolo > myPaidQty && !lockedByOthers
  const canIncrement = !lockedByOthers && remaining > 0
  const hasOthers = participants.some((p) => p.id !== me.id)
  const canShare = !lockedByOthers && hasOthers && shareable.max > 0
  const hasUnpaidTick = mySolo > myPaidQty
  const isTicked = myShareSen > 0 || mySolo > 0

  const otherSoloNames = assignments
    .filter(
      (a) =>
        a.item_id === item.id &&
        a.share_group_id === null &&
        a.status !== "rejected" &&
        a.participant_id !== me.id
    )
    .map((a) => nameOf(a.participant_id))

  const muted = isTicked ? "text-gray-300" : "text-gray-500"
  const btn = `w-8 h-8 rounded-full font-bold text-lg flex items-center justify-center transition disabled:opacity-30 ${
    isTicked ? "bg-white/20 text-white" : "bg-gray-100 text-gray-700"
  }`

  return (
    <div
      className={`p-4 rounded-xl border transition ${
        isTicked ? "bg-black text-white border-black" : "bg-white border-gray-200"
      }`}
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex-1 min-w-0">
          <div className="font-medium text-sm flex items-center flex-wrap gap-x-2 gap-y-1">
            <span>{item.name}</span>
            {item.quantity > 1 && <span className={`text-xs ${muted}`}>(qty: {item.quantity})</span>}
            <QtyPill quantity={item.quantity} remaining={remaining} />
          </div>
          <div className={`text-xs mt-0.5 ${muted}`}>RM {formatSen(priceSen)} each</div>
        </div>

        <div className="flex items-center gap-2 flex-shrink-0">
          <button
            onClick={onDecrement}
            disabled={!canDecrement}
            className={btn}
            aria-label={`Remove one ${item.name}`}
          >
            −
          </button>
          <span className="font-bold text-lg w-6 text-center">{mySolo}</span>
          <button
            onClick={onIncrement}
            disabled={!canIncrement}
            className={btn}
            aria-label={`Add one ${item.name}`}
          >
            +
          </button>
        </div>
      </div>

      {(myShareSen > 0 || otherSoloNames.length > 0) && (
        <div className={`text-xs mt-2 ${muted}`}>
          {myShareSen > 0 && <span>Your share: RM {formatSen(myShareSen)}</span>}
          {myShareSen > 0 && otherSoloNames.length > 0 && " • "}
          {otherSoloNames.length > 0 && <span>{otherSoloNames.join(", ")} claimed</span>}
        </div>
      )}

      {myRoundingSen > 0 && (
        <div className={`text-xs mt-1 ${muted}`}>
          Includes {myRoundingSen} sen rounding (you created the share)
        </div>
      )}

      {myPaidQty > 0 && (
        <div
          className={`text-xs mt-1 font-medium flex items-center gap-1 ${
            isTicked ? "text-green-300" : "text-green-600"
          }`}
        >
          {variant === "owner" ? (
            <>✓ Confirmed for {myPaidQty} of {mySolo}</>
          ) : pendingVerification ? (
            <>
              <Lock size={11} />
              Locked while verifying ({myPaidQty} of {mySolo})
            </>
          ) : (
            <>✓ Paid for {myPaidQty} of {mySolo}</>
          )}
        </div>
      )}

      {shareGroups.length > 0 && (
        <div className={`mt-3 pt-3 border-t space-y-2 ${isTicked ? "border-white/20" : "border-gray-200"}`}>
          {shareGroups.map((g) => {
            const myMembership = g.members.find((m) => m.participantId === me.id)
            const isCreator = g.creatorId === me.id
            const isPaid = paidShareGroupIds.has(g.groupId)
            const status = isPaid
              ? variant === "owner"
                ? "✓ Confirmed/Paid"
                : "✓ Paid"
              : g.allConfirmed
              ? "✓ Confirmed"
              : g.anyRejected
              ? "❌ Rejected"
              : "⏳ Pending"
            return (
              <div key={g.groupId} className={`text-xs p-2 rounded ${isTicked ? "bg-white/10" : "bg-gray-50"}`}>
                <div className={`flex items-center justify-between gap-2 ${isTicked ? "text-gray-200" : "text-gray-700"}`}>
                  <span>
                    Share: {g.quantity} × with {g.members.map((m) => nameOf(m.participantId)).join(", ")}
                  </span>
                  <span className="font-medium flex-shrink-0">{status}</span>
                </div>

                {myMembership?.status === "pending" && !isCreator && (
                  <div className="flex gap-2 mt-2">
                    <button
                      onClick={() => onConfirmShare(g.groupId)}
                      className="flex-1 bg-green-600 text-white text-xs py-1.5 rounded hover:bg-green-700"
                    >
                      ✓ Accept
                    </button>
                    <button
                      onClick={() => onRejectShare(g.groupId)}
                      className="flex-1 bg-red-600 text-white text-xs py-1.5 rounded hover:bg-red-700"
                    >
                      ✗ Reject
                    </button>
                  </div>
                )}

                {isCreator && !g.allConfirmed && !isPaid && (
                  <button
                    onClick={() => onRemoveShare(g.groupId)}
                    className={`text-xs mt-1 underline ${isTicked ? "text-red-300" : "text-red-600"}`}
                  >
                    Cancel share
                  </button>
                )}
              </div>
            )
          })}
        </div>
      )}

      {canShare && (
        <button
          onClick={onOpenShare}
          className={`mt-2 text-xs font-medium flex items-center gap-1 hover:underline ${
            isTicked ? "text-blue-300" : "text-blue-600"
          }`}
        >
          {hasUnpaidTick ? (
            <>
              <Users size={12} />
              Shared this? Split with friends
            </>
          ) : (
            <>+ Add share</>
          )}
        </button>
      )}

      {lockedByOthers && (
        <div className="text-xs mt-1 text-gray-400 font-medium flex items-center gap-1">
          <Lock size={12} />
          Fully claimed by others
        </div>
      )}
    </div>
  )
}

/** Bug #9: make "X left" hard to miss. Solid colours read on both light and black cards. */
function QtyPill({ quantity, remaining }: { quantity: number; remaining: number }) {
  if (quantity <= 1 && remaining >= 0) return null
  if (remaining < 0) {
    return (
      <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-amber-400 text-amber-950">
        over by {Math.abs(remaining)}
      </span>
    )
  }
  if (remaining === 0) {
    return (
      <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-gray-200 text-gray-600">
        all claimed
      </span>
    )
  }
  const low = remaining === 1
  return (
    <span
      className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${
        low ? "bg-red-500 text-white" : "bg-emerald-100 text-emerald-800"
      }`}
    >
      {remaining} left
    </span>
  )
}
