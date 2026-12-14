// Save current participant ID for a session
export function saveParticipantId(sessionId: string, participantId: string) {
  if (typeof window === "undefined") return
  localStorage.setItem(`session_${sessionId}_participant`, participantId)
}

// Get saved participant ID for a session
export function getParticipantId(sessionId: string): string | null {
  if (typeof window === "undefined") return null
  return localStorage.getItem(`session_${sessionId}_participant`)
}

// Remove saved participant
export function clearParticipantId(sessionId: string) {
  if (typeof window === "undefined") return
  localStorage.removeItem(`session_${sessionId}_participant`)
}

// ============================================
// CHARGE DISPLAY (all bill math lives in lib/billing.ts)
// ============================================

export type ChargeLike = {
  label: string | null
  charge_type: "percentage" | "fixed"
  charge_value: number
}

export type ChargeLine = ChargeLike & { amount: number }

// Human-readable label for a charge, e.g. "SST (6%)" or "Tip (RM 5.00)".
// Falls back to a generic "Charge" prefix when no label was provided.
export function formatChargeLabel(c: ChargeLike): string {
  const base = c.label && c.label.trim() ? c.label.trim() : "Charge"
  const suffix =
    c.charge_type === "percentage"
      ? `(${c.charge_value}%)`
      : `(RM ${Number(c.charge_value).toFixed(2)})`
  return `${base} ${suffix}`
}

// Format date smartly - "today", "yesterday", or full date
export function formatRelativeDate(isoString: string): string {
  const date = new Date(isoString)
  const now = new Date()

  const isToday = date.toDateString() === now.toDateString()

  const yesterday = new Date(now)
  yesterday.setDate(yesterday.getDate() - 1)
  const isYesterday = date.toDateString() === yesterday.toDateString()

  const timeStr = date.toLocaleTimeString("en-MY", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  })

  if (isToday) return `today at ${timeStr}`
  if (isYesterday) return `yesterday at ${timeStr}`

  return date.toLocaleDateString("en-MY", {
    day: "numeric",
    month: "short",
    year: "numeric",
  }) + ` at ${timeStr}`
}