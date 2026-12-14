// Google Identity Services (GIS) helpers for "Sign in with Google".
//
// GIS shows Google's own button and account picker on our domain and hands
// back an ID token, which Supabase verifies with signInWithIdToken. That way
// Google shows our domain instead of the Supabase project URL.
//
// Nonce: Google gets the SHA-256 hash (it puts it in the ID token), Supabase
// gets the raw value and checks that it hashes to the one in the token. That
// stops a stolen ID token from being replayed.

export const GOOGLE_CLIENT_ID = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID || ""

const GIS_SRC = "https://accounts.google.com/gsi/client"
const LOAD_TIMEOUT_MS = 8000

// The small part of the GIS API we use.
export type GoogleCredentialResponse = { credential?: string }

export type GoogleButtonOptions = {
  type?: "standard" | "icon"
  theme?: "outline" | "filled_blue" | "filled_black"
  size?: "large" | "medium" | "small"
  text?: "signin_with" | "signup_with" | "continue_with" | "signin"
  shape?: "rectangular" | "pill" | "circle" | "square"
  logo_alignment?: "left" | "center"
  width?: number
}

export type GoogleAccountsId = {
  initialize: (config: {
    client_id: string
    callback: (response: GoogleCredentialResponse) => void
    nonce?: string
    ux_mode?: "popup" | "redirect"
    auto_select?: boolean
    itp_support?: boolean
    cancel_on_tap_outside?: boolean
  }) => void
  renderButton: (parent: HTMLElement, options: GoogleButtonOptions) => void
  cancel: () => void
}

declare global {
  interface Window {
    google?: { accounts?: { id?: GoogleAccountsId } }
  }
}

let loading: Promise<GoogleAccountsId> | null = null

/**
 * Loads the GIS script once. Rejects if it fails or takes too long, so the
 * caller can fall back to the redirect flow. A failed load can be retried.
 */
export function loadGoogleIdentity(): Promise<GoogleAccountsId> {
  if (typeof window === "undefined") return Promise.reject(new Error("No window"))
  const ready = window.google?.accounts?.id
  if (ready) return Promise.resolve(ready)
  if (loading) return loading

  loading = new Promise<GoogleAccountsId>((resolve, reject) => {
    const fail = (message: string) => {
      loading = null
      reject(new Error(message))
    }
    const timer = window.setTimeout(() => fail("Google sign-in timed out"), LOAD_TIMEOUT_MS)
    const done = () => {
      window.clearTimeout(timer)
      const id = window.google?.accounts?.id
      if (id) resolve(id)
      else fail("Google sign-in did not start")
    }

    let script = document.querySelector<HTMLScriptElement>(`script[src="${GIS_SRC}"]`)
    if (!script) {
      script = document.createElement("script")
      script.src = GIS_SRC
      script.async = true
      script.defer = true
      document.head.appendChild(script)
    }
    script.addEventListener("load", done, { once: true })
    script.addEventListener("error", () => {
      window.clearTimeout(timer)
      script?.remove()
      fail("Google sign-in could not load")
    }, { once: true })
  })
  return loading
}

function toHex(bytes: ArrayBuffer | Uint8Array): string {
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("")
}

/** A fresh random nonce and its SHA-256 hex digest. */
export async function createNonce(): Promise<{ raw: string; hashed: string }> {
  const raw = toHex(crypto.getRandomValues(new Uint8Array(32)))
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw))
  return { raw, hashed: toHex(digest) }
}
