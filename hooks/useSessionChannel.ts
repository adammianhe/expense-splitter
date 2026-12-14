"use client"

import { useEffect, useRef } from "react"
import { supabase } from "@/lib/supabase"

const DEBOUNCE_MS = 150

// Listens on the broadcast channel session:<id>. The database sends a tiny
// "something changed" message there on every write to that session (see the
// broadcast_session_change trigger), never row data. A burst of changes
// becomes one onChange call. After a reconnect we also refetch, in case
// messages were missed while offline.
export function useSessionChannel(sessionId: string, onChange: () => void) {
  const onChangeRef = useRef(onChange)
  useEffect(() => {
    onChangeRef.current = onChange
  }, [onChange])

  useEffect(() => {
    if (!sessionId) return
    let timer: ReturnType<typeof setTimeout> | null = null
    let subscribedOnce = false

    const schedule = () => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = null
        onChangeRef.current()
      }, DEBOUNCE_MS)
    }

    const channel = supabase
      .channel(`session:${sessionId}`, { config: { private: false } })
      .on("broadcast", { event: "change" }, schedule)
      .subscribe((status) => {
        if (status !== "SUBSCRIBED") return
        if (subscribedOnce) schedule()
        subscribedOnce = true
      })

    return () => {
      if (timer) clearTimeout(timer)
      supabase.removeChannel(channel)
    }
  }, [sessionId])
}
