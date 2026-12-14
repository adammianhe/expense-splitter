"use client"

import { useEffect, useEffectEvent, useRef, useState } from "react"
import { Loader2 } from "lucide-react"
import { useAuth } from "@/contexts/AuthContext"
import {
  GOOGLE_CLIENT_ID,
  createNonce,
  loadGoogleIdentity,
  type GoogleCredentialResponse,
} from "@/lib/googleIdentity"

type Props = {
  /** Shown when NEXT_PUBLIC_GOOGLE_CLIENT_ID is missing or Google's script fails. */
  fallback: React.ReactNode
  onSignedIn: () => void
  onError: (message: string) => void
}

type Status = "loading" | "ready" | "fallback"

// Google's own "Continue with Google" button (Google Identity Services).
// Google shows our domain in its account picker; the ID token it returns is
// verified by Supabase with signInWithIdToken and a nonce.
export default function GoogleSignIn({ fallback, onSignedIn, onError }: Props) {
  const { signInWithGoogleIdToken } = useAuth()
  const containerRef = useRef<HTMLDivElement>(null)
  const [status, setStatus] = useState<Status>(GOOGLE_CLIENT_ID ? "loading" : "fallback")
  const [busy, setBusy] = useState(false)

  const handleCredential = useEffectEvent(
    async (response: GoogleCredentialResponse, rawNonce: string) => {
      if (!response.credential) {
        onError("Google sign-in did not finish. Please try again.")
        return
      }
      setBusy(true)
      const result = await signInWithGoogleIdToken(response.credential, rawNonce)
      setBusy(false)
      if (result.error) onError(result.error)
      else onSignedIn()
    }
  )

  useEffect(() => {
    if (!GOOGLE_CLIENT_ID) return
    let cancelled = false

    Promise.all([loadGoogleIdentity(), createNonce()])
      .then(([gis, nonce]) => {
        const el = containerRef.current
        if (cancelled || !el) return
        // A fresh nonce per mount: Google gets the hash, Supabase the raw value.
        gis.initialize({
          client_id: GOOGLE_CLIENT_ID,
          nonce: nonce.hashed,
          ux_mode: "popup",
          itp_support: true,
          callback: (response) => handleCredential(response, nonce.raw),
        })
        // offsetWidth ignores the modal's scale animation. Google allows 200-400.
        const width = Math.min(400, Math.max(200, el.offsetWidth || 320))
        gis.renderButton(el, {
          type: "standard",
          theme: "outline",
          size: "large",
          text: "continue_with",
          shape: "rectangular",
          logo_alignment: "center",
          width,
        })
        setStatus("ready")
      })
      .catch(() => {
        if (!cancelled) setStatus("fallback")
      })

    return () => {
      cancelled = true
    }
  }, [])

  if (status === "fallback") return <>{fallback}</>

  return (
    <div className="relative min-h-[44px]">
      <div ref={containerRef} className="w-full flex justify-center" />
      {(status === "loading" || busy) && (
        <div className="absolute inset-0 flex items-center justify-center gap-2 rounded-xl border border-gray-200 bg-white text-sm font-medium text-gray-500">
          <Loader2 size={16} className="animate-spin" />
          {busy ? "Signing in..." : "Loading Google sign-in..."}
        </div>
      )}
    </div>
  )
}
