"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { getSessionBundle, SessionBundle } from "@/lib/api"

type State = { id: string | null; bundle: SessionBundle | null; error: string | null }

// Loads everything a session page needs in one RPC call. reload() is safe to
// call in bursts: overlapping calls collapse into one extra fetch.
export function useSessionBundle(sessionId: string) {
  const [state, setState] = useState<State>({ id: null, bundle: null, error: null })

  const inFlight = useRef<Promise<void> | null>(null)
  const again = useRef(false)
  const currentId = useRef(sessionId)

  const fetchOnce = useCallback(async () => {
    const id = currentId.current
    try {
      const data = await getSessionBundle(id)
      if (currentId.current !== id) return
      setState(
        data
          ? { id, bundle: data, error: null }
          : { id, bundle: null, error: "Session not found" }
      )
    } catch (err) {
      if (currentId.current !== id) return
      const message = err instanceof Error ? err.message : "Could not load session"
      // Keep showing the last good data if we have it; only a first load fails.
      setState((prev) => (prev.id === id && prev.bundle ? prev : { id, bundle: null, error: message }))
    }
  }, [])

  const reload = useCallback(async (): Promise<void> => {
    if (inFlight.current) {
      again.current = true
      return inFlight.current
    }
    const run = (async () => {
      do {
        again.current = false
        await fetchOnce()
      } while (again.current)
    })()
    inFlight.current = run
    try {
      await run
    } finally {
      inFlight.current = null
    }
  }, [fetchOnce])

  useEffect(() => {
    currentId.current = sessionId
    reload()
  }, [sessionId, reload])

  const ready = state.id === sessionId
  return {
    bundle: ready ? state.bundle : null,
    loading: !ready,
    error: ready ? state.error : null,
    reload,
  }
}
