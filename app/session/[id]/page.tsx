"use client"

import { useEffect, useState, use } from "react"
import { useSessionBundle } from "@/hooks/useSessionBundle"
import { useSessionChannel } from "@/hooks/useSessionChannel"
import { useOwnerAccess } from "@/hooks/useOwnerAccess"
import { NO_OWNER_ACCESS_MESSAGE } from "@/lib/ownerToken"
import { useItemAssignments } from "@/hooks/useItemAssignments"
import { usePayments } from "@/hooks/usePayments"
import { useSessionBills } from "@/hooks/useSessionBills"
import { useSessionEditor } from "@/hooks/useSessionEditor"
import { useToast } from "@/hooks/useToast"
import { useChangeNotifications } from "@/hooks/useChangeNotifications"
import { getParticipantId, clearParticipantId } from "@/lib/utils"
import { updateLastVisited } from "@/lib/sessionHistory"
import { computeLockedItemIds } from "@/lib/billing"
import NamePicker from "./_components/NamePicker"
import ItemTicker from "./_components/ItemTicker"
import OwnerDashboard from "./_components/OwnerDashboard"
import ToastContainer from "@/components/ui/ToastContainer"
import { useReceipts } from "@/hooks/useReceipts"
import { usePaymentMethods } from "@/hooks/usePaymentMethods"
import { useSessionCharges } from "@/hooks/useSessionCharges"
import ReceiptManager from "./_components/ReceiptManager"
import AppHeader from "@/components/AppHeader"
import { Skeleton, SkeletonCard, SkeletonItemRow } from "@/components/ui/Skeleton"


const EMPTY: never[] = []

export default function SessionPage({ params }: { params: Promise<{ id: string }> }) {
  const { id: sessionId } = use(params)
  // One RPC loads the whole session; the broadcast channel tells us when to
  // load it again. No table is read directly any more.
  const { bundle, loading, error, reload } = useSessionBundle(sessionId)
  useSessionChannel(sessionId, reload)
  const data = bundle
  const [participantId, setParticipantId] = useState<string | null>(null)
  const [checkedStorage, setCheckedStorage] = useState(false)

  const currentParticipant =
    participantId && data ? data.participants.find((p) => p.id === participantId) || null : null
  const ownerAccess = useOwnerAccess(sessionId, currentParticipant)
  const ownerToken = ownerAccess.token

  const { receipts, uploadReceipt, deleteReceipt } = useReceipts(
    sessionId,
    data?.receipts || EMPTY,
    ownerToken,
    reload
  )
  const {
    paymentMethods,
    uploadPaymentMethod,
    updatePaymentMethodLabel,
    deletePaymentMethod,
  } = usePaymentMethods(sessionId, data?.payment_methods || EMPTY, ownerToken, reload)
  const { charges } = useSessionCharges(sessionId, data?.charges || EMPTY, ownerToken, reload)

  // Scroll to top when navigating to this page
  useEffect(() => {
    window.scrollTo(0, 0)
  }, [])

  useEffect(() => {
    updateLastVisited(sessionId)
  }, [sessionId])

  // Toast system
  const { toasts, showToast, dismissToast } = useToast()

  useEffect(() => {
    const stored = getParticipantId(sessionId)
    if (stored) setParticipantId(stored)
    setCheckedStorage(true)
  }, [sessionId])
const {
  soloQty,
  allAssignments,
  incrementSolo,
  decrementSolo,
  setSoloItemQty,
  createShare,
  confirmShare,
  rejectShare,
  removeShare,
} = useItemAssignments(sessionId, participantId, data?.assignments || EMPTY, reload)

  const {
    payments,
    claimPayment,
    verifyPayment,
    unverifyPayment,
    cancelPayment,
    markAsCash,
    ownerConfirmPayment,
  } = usePayments(sessionId, data?.payments || EMPTY, ownerToken, reload)

  const { bills, summary } = useSessionBills(
    data?.session || null,
    data?.participants || [],
    data?.items || [],
    allAssignments,
    payments,
    charges
  )

  const editor = useSessionEditor(sessionId, payments, ownerToken, reload)

  // Items closed to new tickers: a non-owner has paid (or is awaiting
  // verification) and every unit is spoken for. Rule lives in lib/billing.
  const lockedItemIds = data
    ? computeLockedItemIds(data.items, data.participants, allAssignments, payments)
    : new Set<string>()

  // Change notifications
 useChangeNotifications({
  participantId,
  participants: data?.participants || [],
  items: data?.items || [],
  allAssignments,
  isInitialLoad: loading,
})

  if (loading || !checkedStorage) {
  return (
    <>
      <AppHeader />
      <main className="min-h-screen bg-gray-50 p-6">
        <div className="max-w-md mx-auto space-y-6">
          {/* Header skeleton */}
          <div className="space-y-2">
            <Skeleton className="h-3 w-32" />
            <Skeleton className="h-7 w-2/3" />
            <Skeleton className="h-3 w-40" />
          </div>

          {/* Share button skeleton */}
          <Skeleton className="h-10 w-full rounded-lg" />

          {/* Card skeletons */}
          <SkeletonCard />
          <SkeletonCard />
          <SkeletonItemRow />
          <SkeletonItemRow />
          <SkeletonItemRow />
        </div>
      </main>
    </>
  )
}

  if (error || !data) {
    return (
      <main className="min-h-screen flex items-center justify-center p-6">
        <div className="text-center">
          <p className="text-red-500 font-medium">Session tak jumpa</p>
          <p className="text-gray-500 text-sm mt-2">{error}</p>
        </div>
      </main>
    )
  }

  // If saved participant got deleted by owner, clear localStorage
  if (participantId && !currentParticipant) {
    clearParticipantId(sessionId)
  }

  return (
    <>
    <AppHeader />
      <ToastContainer toasts={toasts} onDismiss={dismissToast} />

      {!currentParticipant ? (
  <NamePicker
    sessionId={sessionId}
    sessionName={data.session.name}
    participants={data.participants}
    onPicked={async (id: string) => {
      // A newly added name is not in the bundle yet: load it first, or the
      // "participant was deleted" check below would clear the saved id.
      if (!data.participants.some((p) => p.id === id)) await reload()
      setParticipantId(id)
    }}
  />
) : currentParticipant.is_owner ? (
  <>
  {ownerAccess.status === "denied" && (
    <div className="max-w-md mx-auto px-6 pt-4">
      <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
        {NO_OWNER_ACCESS_MESSAGE}
      </div>
    </div>
  )}
  <OwnerDashboard
  receipts={receipts}
onUploadReceipt={(file: File) => uploadReceipt(file, currentParticipant.id).then(() => {})}
onDeleteReceipt={deleteReceipt}
paymentMethods={paymentMethods}
onUploadPaymentMethod={(file: File, label?: string) => uploadPaymentMethod(file, label).then(() => {})}
onUpdatePaymentMethodLabel={updatePaymentMethodLabel}
onDeletePaymentMethod={deletePaymentMethod}
charges={charges}
      session={data.session}
      participant={currentParticipant}
      bills={bills}
      items={data.items}
      soloQty={soloQty}
      allAssignments={allAssignments}
      summary={summary}
      lockedItemIds={lockedItemIds}
      isItemLocked={editor.isItemLocked}
      canDeleteParticipant={editor.canDeleteParticipant}
      onAddItem={editor.addItem}
      onUpdateItem={editor.updateItem}
      onDeleteItem={editor.deleteItem}
      onAddParticipant={editor.addParticipant}
      onDeleteParticipant={editor.deleteParticipant}
      onIncrementItem={incrementSolo}
      onDecrementItem={decrementSolo}
      onCreateShare={createShare}
      onConfirmShare={confirmShare}
      onRejectShare={rejectShare}
      onRemoveShare={removeShare}
      onSwitchName={() => {
        clearParticipantId(sessionId)
        setParticipantId(null)
      }}
      onVerify={verifyPayment}
      onUnverify={unverifyPayment}
      onMarkAsCash={(participantId, amount, paidItemIds, paidItemQuantities, paidShareGroupIds) =>
        markAsCash(participantId, amount, paidItemIds, paidItemQuantities, paidShareGroupIds)
      }
      onOwnerConfirm={(participantId, amount, paidItemIds, paidItemQuantities, paidShareGroupIds) =>
        ownerConfirmPayment(participantId, amount, paidItemIds, paidItemQuantities, paidShareGroupIds)
      }
    />
  </>
) : (
  <ItemTicker
  receipts={receipts}
      paymentMethods={paymentMethods}
      charges={charges}
      session={data.session}
      participant={currentParticipant}
      participants={data.participants}
      items={data.items}
      soloQty={soloQty}
      allAssignments={allAssignments}
      bill={bills.find((b) => b.participant.id === currentParticipant.id) || null}
      lockedItemIds={lockedItemIds}
      onIncrement={incrementSolo}
      onDecrement={decrementSolo}
      onSetSolo={setSoloItemQty}
      onCreateShare={createShare}
      onConfirmShare={confirmShare}
      onRejectShare={rejectShare}
      onRemoveShare={removeShare}
      onCancelPayment={(paymentId: string) => cancelPayment(currentParticipant.id, paymentId)}
      onSwitchName={() => {
        clearParticipantId(sessionId)
        setParticipantId(null)
      }}
      onClaimPayment={(amount, method, paidItemIds, paidItemQuantities, paidShareGroupIds) =>
        claimPayment(
          currentParticipant.id,
          amount,
          method,
          paidItemIds,
          paidItemQuantities,
          paidShareGroupIds
        )
      }
    />
  
)}
    </>
  )
}