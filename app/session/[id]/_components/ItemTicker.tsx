"use client"

import { useState } from "react"
import { Item, Participant, Session } from "@/types"
import { formatChargeLabel } from "@/lib/utils"
import { ParticipantBill } from "@/hooks/useSessionBills"
import Button from "@/components/ui/Button"
import PaymentModal from "./PaymentModal"
import SharePickerModal from "./SharePickerModal"
import ReceiptManager from "./ReceiptManager"
import ItemClaimCard from "./ItemClaimCard"
import { AssignmentRow, getShareGroups, maxShareableQty, soloUnitsConsumedByShare } from "@/lib/billing"
import { Clock, RotateCcw } from "lucide-react"
import { toast } from "sonner"
import { friendlyError } from "@/lib/errors"

type Props = {
  receipts: import("@/types").Receipt[]
  paymentMethods: import("@/types").PaymentMethod[]
  charges: import("@/types").SessionCharge[]
  session: Session
  participant: Participant
  participants: Participant[]
  items: Item[]
  soloQty: Map<string, number>
  allAssignments: AssignmentRow[]
  bill: ParticipantBill | null
  lockedItemIds: Set<string>
  onIncrement: (itemId: string) => void
  onDecrement: (itemId: string) => void
  onSetSolo: (itemId: string, qty: number) => Promise<void>
  onCreateShare: (
    itemId: string,
    quantity: number,
    taggedIds: string[],
    takeFromSolo?: number
  ) => Promise<void>
  onConfirmShare: (shareGroupId: string) => Promise<void>
  onRejectShare: (shareGroupId: string) => Promise<void>
  onRemoveShare: (shareGroupId: string) => Promise<void>
  onCancelPayment: (paymentId: string) => Promise<void>
  onSwitchName: () => void
  onClaimPayment: (
    amount: number,
    method: "qr" | "cash",
    paidItemIds: string[],
    paidItemQuantities: Record<string, number>,
    paidShareGroupIds: string[]
  ) => Promise<void>
}

export default function ItemTicker({
  session,
  participant,
  participants,
  items,
  soloQty,
  allAssignments,
  bill,
  lockedItemIds,
  onIncrement,
  onDecrement,
  onSetSolo,
  onCreateShare,
  onConfirmShare,
  onRejectShare,
  onRemoveShare,
  onCancelPayment,
  onSwitchName,
  onClaimPayment,
  receipts,
  paymentMethods,
  charges,
}: Props) {
  const [showPayment, setShowPayment] = useState(false)
  const [shareItem, setShareItem] = useState<Item | null>(null)

  // Paid quantities/shares are aggregated across ALL of this participant's
  // payment rounds (verified + claimed only — unverified/cancelled rounds
  // don't count) by useSessionBills. This IS the lock: the [-] button below
  // is disabled once `mine <= paid`, so an item stays locked for as long as
  // a verified or still-pending (claimed) round covers it. Unverifying a
  // round drops it out of this aggregate, releasing the lock immediately.
  const paidItemQuantities = bill?.paidItemQuantities || {}
  const paidShareGroupIds = bill?.paidShareGroupIds || new Set<string>()
  const unverifiedPayments = bill?.unverifiedPayments || []

  const mySolo = (itemId: string): number => soloQty.get(itemId) || 0
  const myPaidQty = (itemId: string): number => paidItemQuantities[itemId] || 0

  // Once unlocked (round unverified), reducing/removing a claim that round
  // covered means the participant is walking away from that debt — cancel
  // the unverified round so it stops being "history user needs to resolve".
  const cancelUnverifiedForItem = (itemId: string) => {
    const affected = unverifiedPayments.filter(
      (pay) => (pay.paid_item_quantities || {})[itemId] !== undefined
    )
    affected.forEach((pay) => {
      onCancelPayment(pay.id).catch((err) => {
        console.error("[CANCEL] Failed:", err)
        toast.error(friendlyError(err, "Could not cancel the earlier payment. Please try again."))
      })
    })
  }

  const cancelUnverifiedForShareGroup = (groupId: string) => {
    unverifiedPayments
      .filter((pay) => (pay.paid_share_group_ids || []).includes(groupId))
      .forEach((pay) => {
        onCancelPayment(pay.id).catch((err) => {
          console.error("[CANCEL] Failed:", err)
          toast.error(friendlyError(err, "Could not cancel the earlier payment. Please try again."))
        })
      })
  }

  const handleDecrement = (itemId: string) => {
    cancelUnverifiedForItem(itemId)
    onDecrement(itemId)
  }

  const handleRemoveShareGroup = (groupId: string) => {
    if (!confirm("Remove this share?")) return
    cancelUnverifiedForShareGroup(groupId)
    onRemoveShare(groupId)
  }

  // Is this item's locked quantity coming from a still-pending (claimed,
  // not yet verified) round? Drives the "locked while verifying" label.
  const isItemPendingVerification = (itemId: string): boolean =>
    (bill?.claimedPayments || []).some(
      (pay) => (pay.paid_item_quantities || {})[itemId] !== undefined
    )

  // Items with my pending (unconfirmed) shares - those can't be paid yet
  const itemsWithMyPendingShares = new Set(
    getShareGroups(allAssignments)
      .filter(
        (g) =>
          !g.allConfirmed &&
          !g.anyRejected &&
          g.members.some((m) => m.participantId === participant.id)
      )
      .map((g) => g.itemId)
  )

  // ============================================
  // PAYMENT STATUS (aggregated across all payment rounds — see useSessionBills)
  // ============================================

  const verifiedAmount = bill?.verifiedAmount || 0
  const pendingAmount = bill?.pendingAmount || 0
  const unverifiedAmount = bill?.unverifiedAmount || 0
  const overpaidAmount = bill?.overpaidAmount || 0
  const unpaidTotal = bill?.unpaidTotal || 0
  const unpaidSubtotal = bill?.unpaidSubtotal || 0
  const unpaidChargeLines = bill?.unpaidChargeLines || []

  // bill.isUnverified is true only when the MOST RECENT payment round is
  // unverified AND there's still an outstanding balance — see
  // useSessionBills. Older unverified history that's since been paid back,
  // or new debt from items ticked after settling, doesn't count.
  const isUnverified = bill?.isUnverified || false
  const hasPaid = verifiedAmount > 0 || pendingAmount > 0

  const getPaymentBadge = () => {
    if (!bill) return null
    if (isUnverified)
      return {
        text: `❌ Payment of RM ${unpaidTotal.toFixed(2)} unverified, please pay again`,
        color: "bg-red-100 text-red-800",
      }
    if (pendingAmount > 0)
      return {
        text: `⏳ Waiting verification - RM ${pendingAmount.toFixed(2)}`,
        color: "bg-yellow-100 text-yellow-800",
      }
    if (verifiedAmount > 0)
      return {
        text: `✅ Verified - RM ${verifiedAmount.toFixed(2)} paid`,
        color: "bg-green-100 text-green-800",
      }
    return null
  }

  const badge = getPaymentBadge()

  // ============================================
  // PAYMENT HANDLER
  // ============================================

  const handleClaimPayment = async (method: "qr" | "cash") => {
    if (!bill) return
    await onClaimPayment(
      bill.unpaidTotal,
      method,
      bill.unpaidItemIds,
      bill.unpaidItemQuantities,
      bill.unpaidShareGroupIds
    )
  }

  const shareLimits = shareItem
    ? maxShareableQty(allAssignments, shareItem, participant.id, myPaidQty(shareItem.id))
    : null

  const handleCreateShare = async (quantity: number, taggedIds: string[]) => {
    if (!shareItem || !shareLimits) return
    const takeFromSolo = soloUnitsConsumedByShare(
      quantity,
      shareLimits.fromRemaining,
      shareLimits.fromSolo
    )
    await onCreateShare(shareItem.id, quantity, taggedIds, takeFromSolo)
  }

  // Bug #6: after the owner rejects a payment, offer an explicit choice.
  // Reset cancels the rejected round(s) and clears the ticks they covered,
  // so the user starts that part fresh instead of being surprised later.
  const [resetting, setResetting] = useState(false)
  const handleReset = async () => {
    if (
      !confirm(
        "Reset the rejected items? Your ticks on them will be cleared and you'll need to tick again."
      )
    )
      return
    setResetting(true)
    try {
      const itemIds = new Set<string>()
      for (const pay of unverifiedPayments) {
        Object.keys(pay.paid_item_quantities || {}).forEach((id) => itemIds.add(id))
      }
      for (const pay of unverifiedPayments) await onCancelPayment(pay.id)
      for (const id of itemIds) {
        if (mySolo(id) > myPaidQty(id)) await onSetSolo(id, myPaidQty(id))
      }
    } catch (err: unknown) {
      toast.error(friendlyError(err))
    } finally {
      setResetting(false)
    }
  }

  return (
    <main className="min-h-screen bg-gray-50 p-6 pb-32">
      <div className="max-w-md mx-auto space-y-6">
        {/* Header */}
        <div className="flex items-center justify-between">
          <div>
            <p className="text-sm text-gray-500">Logged in as</p>
            <h1 className="text-2xl font-bold text-gray-900">{participant.name}</h1>
          </div>
          <Button variant="ghost" onClick={onSwitchName} className="text-sm">
            Switch
          </Button>
        </div>

        {badge && (
          <div className={`rounded-xl p-3 text-sm font-medium ${badge.color}`}>
            {badge.text}
          </div>
        )}
        <ReceiptManager
  receipts={receipts}
  canManage={false}
  onUpload={async () => {}}
  onDelete={async () => {}}
/>

        {/* Items */}
        <div>
          <h2 className="text-sm font-medium text-gray-700 mb-2">
            What did you have?
          </h2>
          <div className="space-y-2">
            {items.map((item) => (
              <ItemClaimCard
                key={item.id}
                item={item}
                me={participant}
                participants={participants}
                assignments={allAssignments}
                mySolo={mySolo(item.id)}
                myPaidQty={myPaidQty(item.id)}
                paidShareGroupIds={paidShareGroupIds}
                lockedForNew={lockedItemIds.has(item.id)}
                pendingVerification={isItemPendingVerification(item.id)}
                variant="friend"
                onIncrement={() => onIncrement(item.id)}
                onDecrement={() => handleDecrement(item.id)}
                onConfirmShare={(gid) => onConfirmShare(gid)}
                onRejectShare={(gid) => onRejectShare(gid)}
                onRemoveShare={handleRemoveShareGroup}
                onOpenShare={() => setShareItem(item)}
              />
            ))}
          </div>
        </div>

        {/* Pending shares warning */}
        {itemsWithMyPendingShares.size > 0 && (
  <div className="bg-yellow-50 border border-yellow-200 rounded-xl p-3 text-sm text-yellow-800 flex items-start gap-2">
    <Clock size={16} className="flex-shrink-0 mt-0.5" />
    <span>Some shares are waiting for confirmation. Payment for those will be available once all confirm.</span>
  </div>
)}

        {/* New unpaid bill */}
        {unpaidSubtotal > 0 && (
          <div className="bg-white border border-gray-200 rounded-xl p-4 space-y-3">
            <div className="text-xs text-gray-500 font-medium">
              {hasPaid ? "New items to pay" : "Your bill"}
            </div>

            <div className="flex justify-between text-sm">
              <span className="text-gray-600">Subtotal</span>
              <span className="font-medium text-gray-900">
                RM {unpaidSubtotal.toFixed(2)}
              </span>
            </div>

            {unpaidChargeLines.map((line, i) => (
              <div key={i} className="flex justify-between text-sm">
                <span className="text-gray-600">{formatChargeLabel(line)}</span>
                <span className="font-medium text-gray-900">
                  RM {line.amount.toFixed(2)}
                </span>
              </div>
            ))}

            <div className="border-t border-gray-200 pt-3 flex justify-between items-center">
              <span className="font-semibold text-gray-900">Total to pay</span>
              <span className="text-2xl font-bold text-gray-900">
                RM {unpaidTotal.toFixed(2)}
              </span>
            </div>
          </div>
        )}

        {/* All settled */}
        {hasPaid && !isUnverified && unpaidTotal === 0 && (
  <div className="bg-green-50 border border-green-200 rounded-xl p-4 text-center">
    <div className="text-green-800 font-medium">You're all settled</div>
    <div className="text-green-600 text-sm mt-1">
      Total paid: RM {verifiedAmount.toFixed(2)}
    </div>
    {overpaidAmount > 0 && (
      <div className="text-green-600 text-xs mt-1">
        Overpaid by RM {overpaidAmount.toFixed(2)}
      </div>
    )}
  </div>
)}
      </div>

      {unpaidTotal > 0 && (
        <div className="fixed bottom-0 left-0 right-0 bg-white border-t border-gray-200 p-4">
          <div className="max-w-md mx-auto flex gap-2">
            {isUnverified && unverifiedPayments.length > 0 && (
              <Button
                variant="secondary"
                onClick={handleReset}
                disabled={resetting}
                className="py-4 text-base px-4"
              >
                <span className="flex items-center gap-1.5">
                  <RotateCcw size={16} />
                  {resetting ? "Resetting..." : "Reset"}
                </span>
              </Button>
            )}
            <Button
              variant="primary"
              onClick={() => setShowPayment(true)}
              className="flex-1 py-4 text-base"
            >
              {isUnverified ? "Pay Again" : hasPaid ? "Pay More" : "Pay"} - RM{" "}
              {unpaidTotal.toFixed(2)}
            </Button>
          </div>
        </div>
      )}

      {showPayment && (
        <PaymentModal
          session={session}
          amount={unpaidTotal}
          subtotal={unpaidSubtotal}
          chargeLines={unpaidChargeLines}
          paymentMethods={paymentMethods}
          onConfirm={handleClaimPayment}
          onClose={() => setShowPayment(false)}
        />
      )}

      {shareItem && (
        <SharePickerModal
          item={shareItem}
          currentParticipantId={participant.id}
          participants={participants}
          maxQty={shareLimits?.max ?? 0}
          fromSolo={shareLimits?.fromSolo ?? 0}
          onConfirm={handleCreateShare}
          onClose={() => setShareItem(null)}
        />
      )}
    </main>
  )
}
