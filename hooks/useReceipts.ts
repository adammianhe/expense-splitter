"use client"

import * as api from "@/lib/api"
import { NO_OWNER_ACCESS_MESSAGE } from "@/lib/ownerToken"
import { deleteSessionImage, uploadSessionImage } from "@/lib/uploads"
import { Receipt } from "@/types"

// Receipt photos (owner only). Files go through /api/upload.
export function useReceipts(
  sessionId: string,
  receipts: Receipt[],
  ownerToken: string | null,
  reload: () => Promise<void>
) {
  const token = () => {
    if (!ownerToken) throw new Error(NO_OWNER_ACCESS_MESSAGE)
    return ownerToken
  }

  const uploadReceipt = async (
    file: File,
    uploadedByParticipantId: string | null = null
  ): Promise<Receipt> => {
    const ownerTokenValue = token()
    const url = await uploadSessionImage(sessionId, ownerTokenValue, file)
    try {
      return await api.addReceipt(
        { sessionId, ownerToken: ownerTokenValue },
        url,
        uploadedByParticipantId
      )
    } finally {
      await reload()
    }
  }

  const deleteReceipt = async (receipt: Receipt) => {
    const ownerTokenValue = token()
    try {
      await api.deleteReceipt({ sessionId, ownerToken: ownerTokenValue }, receipt.id)
    } finally {
      await reload()
    }
    // Best effort: the row is gone either way.
    deleteSessionImage(sessionId, ownerTokenValue, receipt.image_url).catch(() => {})
  }

  return { receipts, uploadReceipt, deleteReceipt }
}
