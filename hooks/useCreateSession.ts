"use client"

import { useEffect, useRef, useState } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import * as api from "@/lib/api"
import { saveOwnerToken } from "@/lib/ownerToken"
import { uploadSessionImage } from "@/lib/uploads"
import { ItemForm, ParticipantForm } from "@/types"
import { PaymentMethodDraft } from "@/app/create/_components/PaymentMethodsSection"
import { ChargeInput } from "@/app/create/_components/ChargesSection"
import { addStoredSession } from "@/lib/sessionHistory"
import { useAuth } from "@/contexts/AuthContext"
import { addUserSession } from "@/lib/userSessionsApi"
import { addToRetryQueue } from "@/lib/syncRetryQueue"
import { useToast } from "@/hooks/useToast"
import { readCreateDraft, writeCreateDraft, clearCreateDraft } from "@/lib/createDraft"
import posthog from "posthog-js"
import { toast } from "sonner"
import { friendlyError } from "@/lib/errors"

const EMPTY_ITEM: ItemForm = { name: "", price: "", quantity: "1", priceMode: "each" }

export function useCreateSession() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const { user } = useAuth()
  const { toasts, showToast, dismissToast } = useToast()
  const [loading, setLoading] = useState(false)
  const [sessionName, setSessionName] = useState("")
  const [items, setItems] = useState<ItemForm[]>([{ ...EMPTY_ITEM }])
const [receiptFiles, setReceiptFiles] = useState<File[]>([])
  const [participants, setParticipants] = useState<ParticipantForm[]>([{ name: "" }])
  const [qrFile, setQrFile] = useState<File | null>(null)
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethodDraft[]>([])
  const [charges, setCharges] = useState<ChargeInput[]>([])
  const restoredRef = useRef(false)

  // Restore draft when navigating back via the undo toast
  useEffect(() => {
    if (restoredRef.current) return
    restoredRef.current = true

    if (searchParams.get("restore") !== "true") return

    const draft = readCreateDraft()
    if (draft) {
      setSessionName(draft.sessionName || "")
      setItems(draft.items?.length ? draft.items : [{ ...EMPTY_ITEM }])
      setParticipants(draft.participants?.length ? draft.participants : [{ name: "" }])
      setCharges(draft.charges || [])
      showToast("Draft restored", "success")
    }
    router.replace("/create")
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Auto-save serializable form fields to sessionStorage on every change,
  // so the logo-nav undo toast can offer a restore without prop drilling.
  useEffect(() => {
    const hasData =
      sessionName.trim() !== "" ||
      items.some((i) => i.name.trim() !== "" || i.price !== "") ||
      participants.some((p) => p.name.trim() !== "")

    if (hasData) {
      writeCreateDraft({ sessionName, items, participants, charges })
    } else {
      clearCreateDraft()
    }
  }, [sessionName, items, participants, charges])

  const validate = (): string | null => {
    if (!sessionName.trim()) return "Please enter a session name"
    if (items.some((i) => !i.name.trim() || !i.price || !i.quantity)) return "Please fill in all items"
if (items.some((i) => parseInt(i.quantity) < 1)) return "Quantity must be at least 1"
    if (participants.some((p) => !p.name.trim())) return "Please fill in all participant names"
    if (participants.length < 1) return "Please add at least one participant"
    if (charges.some((c) => c.charge_value === "" || parseFloat(c.charge_value) < 0))
      return "Please enter a valid value for each charge"
    return null
  }

  const createSession = async () => {
    const error = validate()
    if (error) {
      toast.error(error)
      return
    }

    setLoading(true)
    const startTime = Date.now()

    try {
      // 1. Session, people, items and charges in one atomic RPC. The first
      // person is the owner. Unified charges live in session_charges; the
      // legacy tax/service columns are left empty by the server.
      const created = await api.createSession({
        name: sessionName.trim(),
        participants: participants.map((p) => ({ name: p.name.trim() })),
        // Convert to per-item price if mode is "total"
        items: items.map((item) => {
          const qty = parseInt(item.quantity) || 1
          const inputPrice = parseFloat(item.price)
          const pricePerItem = item.priceMode === "total" ? inputPrice / qty : inputPrice
          return {
            name: item.name.trim(),
            price: Math.round(pricePerItem * 100) / 100,
            quantity: qty,
          }
        }),
        charges: charges.map((c) => ({
          label: c.label && c.label.trim() ? c.label.trim() : null,
          charge_type: c.charge_type,
          charge_value: parseFloat(c.charge_value) || 0,
        })),
      })

      const sessionId = created.session_id
      const ownerParticipantId = created.owner_participant_id
      const owner = { sessionId, ownerToken: created.owner_token }

      // 2. This device is the owner: keep the token next to the participant id.
      saveOwnerToken(sessionId, created.owner_token)
      localStorage.setItem(`session_${sessionId}_participant`, ownerParticipantId)
      const joinedAt = new Date().toISOString()
      try {
        addStoredSession({
          sessionId,
          participantId: ownerParticipantId,
          role: "owner",
          sessionName: sessionName.trim(),
          joinedAt,
        })
      } catch {
        // best effort
      }

      if (user) {
        const queueRetry = () =>
          addToRetryQueue({
            sessionId,
            participantId: ownerParticipantId,
            role: "owner",
            joinedAt,
            attemptedAt: new Date().toISOString(),
          })
        addUserSession({
          userId: user.id,
          sessionId,
          participantId: ownerParticipantId,
          role: "owner",
          joinedAt,
        })
          .then((result) => {
            if (result.error) queueRetry()
          })
          .catch(queueRetry)
      }

      // 3. Images. Upload failures are surfaced (toast) instead of failing
      // the whole session: the owner can add them again from the dashboard.
      const uploadErrors: string[] = []

      if (qrFile) {
        try {
          const url = await uploadSessionImage(sessionId, owner.ownerToken, qrFile)
          await api.setSessionQr(owner, url)
        } catch (e) {
          console.error("QR upload error:", e)
          uploadErrors.push(`QR: ${friendlyError(e, "upload failed")}`)
        }
      }

      for (const file of receiptFiles) {
        try {
          const url = await uploadSessionImage(sessionId, owner.ownerToken, file)
          await api.addReceipt(owner, url, ownerParticipantId)
        } catch (e) {
          console.error("Receipt upload error:", e)
          uploadErrors.push(`Receipt: ${friendlyError(e, "upload failed")}`)
        }
      }

      for (let i = 0; i < paymentMethods.length; i++) {
        const { file, label } = paymentMethods[i]
        const tag = label && label.trim() ? label.trim() : `QR ${i + 1}`
        try {
          const url = await uploadSessionImage(sessionId, owner.ownerToken, file)
          await api.addPaymentMethod(owner, url, label && label.trim() ? label.trim() : null)
        } catch (e) {
          console.error("Payment method upload error:", e)
          uploadErrors.push(`${tag}: ${friendlyError(e, "upload failed")}`)
        }
      }

      if (uploadErrors.length > 0) {
        toast.error("Some images failed to save", {
          description:
            uploadErrors.join("\n") + "\nYou can add them again from the session page.",
          duration: 10000,
        })
      }

      try {
        if (typeof window !== "undefined") {
          posthog.capture("session_created", {
            session_id: sessionId,
            item_count: items.length,
            participant_count: participants.length,
            has_tax: charges?.length > 0,
            has_qr: paymentMethods?.length > 0,
          })
        }
      } catch {
        // best effort
      }

      // 5. Redirect
      // BEFORE redirecting, ensure minimum 500ms loading time
    const elapsed = Date.now() - startTime
    if (elapsed < 500) {
      await new Promise((resolve) => setTimeout(resolve, 500 - elapsed))
    }
      clearCreateDraft()
      router.push(`/session/${sessionId}`)
    } catch (error) {
      toast.error(friendlyError(error, "Could not create the session. Please try again."))
      setLoading(false)
    }
  }

  

  return {
    sessionName,
    setSessionName,
    items,
    setItems,
    participants,
    setParticipants,
    charges,
    setCharges,
    qrFile,
    setQrFile,
    paymentMethods,
    setPaymentMethods,
    loading,
    createSession,
    receiptFiles,
  setReceiptFiles,
    toasts,
    dismissToast,
  }
}