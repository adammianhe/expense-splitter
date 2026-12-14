"use client"

import * as api from "@/lib/api"
import { NO_OWNER_ACCESS_MESSAGE } from "@/lib/ownerToken"
import { deleteSessionImage, uploadSessionImage } from "@/lib/uploads"
import { PaymentMethod } from "@/types"

// Payment QR codes (owner only). Files go through /api/upload.
export function usePaymentMethods(
  sessionId: string,
  paymentMethods: PaymentMethod[],
  ownerToken: string | null,
  reload: () => Promise<void>
) {
  const owner = () => {
    if (!ownerToken) throw new Error(NO_OWNER_ACCESS_MESSAGE)
    return { sessionId, ownerToken }
  }

  const uploadPaymentMethod = async (
    file: File,
    label: string | null = null
  ): Promise<PaymentMethod> => {
    const o = owner()
    const url = await uploadSessionImage(sessionId, o.ownerToken, file)
    try {
      return await api.addPaymentMethod(o, url, label && label.trim() ? label.trim() : null)
    } finally {
      await reload()
    }
  }

  const updatePaymentMethodLabel = async (id: string, label: string) => {
    try {
      await api.updatePaymentMethodLabel(owner(), id, label)
    } finally {
      await reload()
    }
  }

  const deletePaymentMethod = async (method: PaymentMethod) => {
    const o = owner()
    try {
      await api.deletePaymentMethod(o, method.id)
    } finally {
      await reload()
    }
    // Best effort: the row is gone either way.
    deleteSessionImage(sessionId, o.ownerToken, method.image_url).catch(() => {})
  }

  return { paymentMethods, uploadPaymentMethod, updatePaymentMethodLabel, deletePaymentMethod }
}
