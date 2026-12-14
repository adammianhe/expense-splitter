// Small in-memory sliding-window rate limiter.
//
// BEST EFFORT ONLY. The counters live in the memory of one server instance.
// On Vercel every serverless instance has its own copy, instances are
// recycled, and a burst can be spread over several of them, so the real
// limit can be higher than the number set here. It is enough to stop a
// single script hammering one instance. If real abuse shows up, move to a
// shared store such as Redis (for example Upstash Ratelimit) with the same
// check() shape.

export type RateLimitResult = {
  ok: boolean
  /** Requests still allowed in the current window. */
  remaining: number
  /** When ok is false: milliseconds until the next request is allowed. */
  retryAfterMs: number
}

export type RateLimiter = {
  check: (key: string) => RateLimitResult
  reset: () => void
}

type Options = {
  limit: number
  windowMs: number
  /** Injected clock, for tests. */
  now?: () => number
  /** Prune when more keys than this are tracked, to bound memory. */
  maxKeys?: number
}

export function createRateLimiter({
  limit,
  windowMs,
  now = Date.now,
  maxKeys = 10_000,
}: Options): RateLimiter {
  // key -> timestamps of allowed requests inside the window, oldest first
  const hits = new Map<string, number[]>()

  const prune = (t: number) => {
    for (const [key, times] of hits) {
      if (times.length === 0 || times[times.length - 1] <= t - windowMs) hits.delete(key)
    }
  }

  return {
    check(key: string): RateLimitResult {
      const t = now()
      const cutoff = t - windowMs
      const times = (hits.get(key) ?? []).filter((x) => x > cutoff)

      if (times.length >= limit) {
        hits.set(key, times)
        return { ok: false, remaining: 0, retryAfterMs: Math.max(0, times[0] + windowMs - t) }
      }

      times.push(t)
      hits.set(key, times)
      if (hits.size > maxKeys) prune(t)
      return { ok: true, remaining: limit - times.length, retryAfterMs: 0 }
    },
    reset() {
      hits.clear()
    },
  }
}

/**
 * Best guess at the client IP. On Vercel, x-forwarded-for is set by the
 * platform (the client cannot spoof the first entry). Elsewhere it may be
 * missing or untrusted, in which case every caller shares one bucket.
 */
export function clientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for")
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim()
    if (first) return first
  }
  return request.headers.get("x-real-ip")?.trim() || "unknown"
}
