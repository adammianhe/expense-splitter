// The owner token proves this device created the session (or recovered it).
// It lives next to the participant id key in localStorage.

const key = (sessionId: string) => `session_${sessionId}_owner_token`

export function getOwnerToken(sessionId: string): string | null {
  if (typeof window === "undefined") return null
  try {
    return localStorage.getItem(key(sessionId))
  } catch {
    return null
  }
}

export function saveOwnerToken(sessionId: string, token: string) {
  if (typeof window === "undefined") return
  try {
    localStorage.setItem(key(sessionId), token)
  } catch {
    // best effort
  }
}

export function clearOwnerToken(sessionId: string) {
  if (typeof window === "undefined") return
  try {
    localStorage.removeItem(key(sessionId))
  } catch {
    // best effort
  }
}

export const NO_OWNER_ACCESS_MESSAGE =
  "This device doesn't have owner access. Open it on the device you created it on, or sign in with that account."
