// Every database call the app makes goes through these RPC wrappers.
// The tables themselves are locked (RLS on, no grants); the RPCs are
// security definer functions that check the session id, participant id
// and, for owner actions, the owner token. See supabase/migrations/.

import { supabase } from "@/lib/supabase"
import {
  Item,
  ItemAssignment,
  Participant,
  Payment,
  PaymentMethod,
  Receipt,
  Session,
  SessionCharge,
  UserSession,
} from "@/types"

export type SessionBundle = {
  session: Session
  participants: Participant[]
  items: Item[]
  assignments: ItemAssignment[]
  payments: Payment[]
  charges: SessionCharge[]
  receipts: Receipt[]
  payment_methods: PaymentMethod[]
}

export class ApiError extends Error {
  code?: string
  constructor(message: string, code?: string) {
    super(message)
    this.name = "ApiError"
    this.code = code
  }
}

async function rpc<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args)
  if (error) throw new ApiError(error.message, error.code)
  return data as T
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export const getSessionBundle = (sessionId: string) =>
  rpc<SessionBundle | null>("get_session_bundle", { p_session_id: sessionId })

export const getSessionBundles = (sessionIds: string[]) =>
  rpc<SessionBundle[]>("get_session_bundles", { p_session_ids: sessionIds })

export type MySession = {
  session_id: string
  participant_id: string | null
  role: "owner" | "friend"
  joined_at: string
  session_name: string
}

export const getMySessions = () => rpc<MySession[]>("get_my_sessions")

// ---------------------------------------------------------------------------
// Owner token
// ---------------------------------------------------------------------------

export const verifyOwnerToken = (sessionId: string, ownerToken: string) =>
  rpc<boolean>("verify_owner_token", { p_session_id: sessionId, p_owner_token: ownerToken })

export const recoverOwnerToken = (sessionId: string) =>
  rpc<string | null>("recover_owner_token", { p_session_id: sessionId })

export const claimLegacyOwner = (sessionId: string, ownerParticipantId: string) =>
  rpc<string | null>("claim_legacy_owner", {
    p_session_id: sessionId,
    p_owner_participant_id: ownerParticipantId,
  })

// ---------------------------------------------------------------------------
// Account links
// ---------------------------------------------------------------------------

export const linkSessionToAccount = (args: {
  sessionId: string
  participantId: string
  ownerToken?: string | null
  joinedAt?: string
}) =>
  rpc<UserSession>("link_session_to_account", {
    p_session_id: args.sessionId,
    p_participant_id: args.participantId,
    p_owner_token: args.ownerToken ?? null,
    p_joined_at: args.joinedAt ?? null,
  })

export const unlinkSessionFromAccount = (sessionId: string) =>
  rpc<void>("unlink_session_from_account", { p_session_id: sessionId })

// ---------------------------------------------------------------------------
// Create + join
// ---------------------------------------------------------------------------

export type CreateSessionPayload = {
  name: string
  participants: { name: string }[]
  items: { name: string; price: number; quantity: number }[]
  charges: { label: string | null; charge_type: "percentage" | "fixed"; charge_value: number }[]
}

export const createSession = (payload: CreateSessionPayload) =>
  rpc<{ session_id: string; owner_participant_id: string; owner_token: string }>(
    "create_session",
    { p_payload: payload }
  )

export const joinSession = (sessionId: string, name: string) =>
  rpc<Participant>("join_session", { p_session_id: sessionId, p_name: name })

// ---------------------------------------------------------------------------
// Participant actions
// ---------------------------------------------------------------------------

export const setSoloQty = (sessionId: string, participantId: string, itemId: string, qty: number) =>
  rpc<number>("set_solo_qty", {
    p_session_id: sessionId,
    p_participant_id: participantId,
    p_item_id: itemId,
    p_qty: qty,
  })

export const createShare = (args: {
  sessionId: string
  participantId: string
  itemId: string
  qty: number
  tagged: string[]
  takeFromSolo: number
}) =>
  rpc<string>("create_share", {
    p_session_id: args.sessionId,
    p_participant_id: args.participantId,
    p_item_id: args.itemId,
    p_qty: args.qty,
    p_tagged: args.tagged,
    p_take_from_solo: args.takeFromSolo,
  })

export const respondShare = (
  sessionId: string,
  participantId: string,
  groupId: string,
  accept: boolean
) =>
  rpc<void>("respond_share", {
    p_session_id: sessionId,
    p_participant_id: participantId,
    p_group_id: groupId,
    p_accept: accept,
  })

export const removeShare = (sessionId: string, participantId: string, groupId: string) =>
  rpc<void>("remove_share", {
    p_session_id: sessionId,
    p_participant_id: participantId,
    p_group_id: groupId,
  })

export type PaymentCoverage = {
  amount: number
  itemIds: string[]
  itemQuantities: Record<string, number>
  shareGroupIds: string[]
}

export const claimPayment = (
  sessionId: string,
  participantId: string,
  method: "qr" | "cash",
  c: PaymentCoverage
) =>
  rpc<Payment>("claim_payment", {
    p_session_id: sessionId,
    p_participant_id: participantId,
    p_amount: c.amount,
    p_method: method,
    p_item_ids: c.itemIds,
    p_item_qtys: c.itemQuantities,
    p_group_ids: c.shareGroupIds,
  })

export const cancelPayment = (sessionId: string, participantId: string, paymentId: string) =>
  rpc<void>("cancel_payment", {
    p_session_id: sessionId,
    p_participant_id: participantId,
    p_payment_id: paymentId,
  })

// ---------------------------------------------------------------------------
// Owner actions
// ---------------------------------------------------------------------------

type Owner = { sessionId: string; ownerToken: string }
const ownerArgs = (o: Owner) => ({ p_session_id: o.sessionId, p_owner_token: o.ownerToken })

export const verifyPayment = (o: Owner, paymentId: string) =>
  rpc<void>("verify_payment", { ...ownerArgs(o), p_payment_id: paymentId })

export const unverifyPayment = (o: Owner, paymentId: string) =>
  rpc<void>("unverify_payment", { ...ownerArgs(o), p_payment_id: paymentId })

const ownerPaymentArgs = (participantId: string, c: PaymentCoverage) => ({
  p_participant_id: participantId,
  p_amount: c.amount,
  p_item_ids: c.itemIds,
  p_item_qtys: c.itemQuantities,
  p_group_ids: c.shareGroupIds,
})

export const markAsPaid = (o: Owner, participantId: string, c: PaymentCoverage) =>
  rpc<Payment>("mark_as_paid", { ...ownerArgs(o), ...ownerPaymentArgs(participantId, c) })

export const ownerConfirm = (o: Owner, participantId: string, c: PaymentCoverage) =>
  rpc<Payment>("owner_confirm", { ...ownerArgs(o), ...ownerPaymentArgs(participantId, c) })

export const addItem = (o: Owner, name: string, price: number, quantity: number) =>
  rpc<Item>("add_item", { ...ownerArgs(o), p_name: name, p_price: price, p_quantity: quantity })

export const updateItem = (o: Owner, itemId: string, name: string, price: number, quantity: number) =>
  rpc<void>("update_item", {
    ...ownerArgs(o),
    p_item_id: itemId,
    p_name: name,
    p_price: price,
    p_quantity: quantity,
  })

export const deleteItem = (o: Owner, itemId: string) =>
  rpc<void>("delete_item", { ...ownerArgs(o), p_item_id: itemId })

export const addParticipant = (o: Owner, name: string) =>
  rpc<Participant>("add_participant", { ...ownerArgs(o), p_name: name })

export const deleteParticipant = (o: Owner, participantId: string) =>
  rpc<void>("delete_participant", { ...ownerArgs(o), p_participant_id: participantId })

export const upsertCharge = (
  o: Owner,
  chargeId: string | null,
  label: string | null,
  chargeType: "percentage" | "fixed",
  chargeValue: number
) =>
  rpc<SessionCharge>("upsert_charge", {
    ...ownerArgs(o),
    p_charge_id: chargeId,
    p_label: label,
    p_charge_type: chargeType,
    p_charge_value: chargeValue,
  })

export const deleteCharge = (o: Owner, chargeId: string) =>
  rpc<void>("delete_charge", { ...ownerArgs(o), p_charge_id: chargeId })

export const addReceipt = (o: Owner, imageUrl: string, uploadedBy: string | null) =>
  rpc<Receipt>("add_receipt", { ...ownerArgs(o), p_image_url: imageUrl, p_uploaded_by: uploadedBy })

export const deleteReceipt = (o: Owner, receiptId: string) =>
  rpc<void>("delete_receipt", { ...ownerArgs(o), p_receipt_id: receiptId })

export const addPaymentMethod = (o: Owner, imageUrl: string, label: string | null) =>
  rpc<PaymentMethod>("add_payment_method", { ...ownerArgs(o), p_image_url: imageUrl, p_label: label })

export const updatePaymentMethodLabel = (o: Owner, paymentMethodId: string, label: string) =>
  rpc<void>("update_payment_method_label", {
    ...ownerArgs(o),
    p_payment_method_id: paymentMethodId,
    p_label: label,
  })

export const deletePaymentMethod = (o: Owner, paymentMethodId: string) =>
  rpc<void>("delete_payment_method", { ...ownerArgs(o), p_payment_method_id: paymentMethodId })

export const setSessionQr = (o: Owner, url: string | null) =>
  rpc<void>("set_session_qr", { ...ownerArgs(o), p_url: url })
