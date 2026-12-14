import { describe, expect, it } from "vitest"
import { clientIp, createRateLimiter } from "./rateLimit"

function clock(start = 1_000_000) {
  let t = start
  return { now: () => t, advance: (ms: number) => (t += ms) }
}

describe("createRateLimiter", () => {
  it("allows exactly `limit` requests, then blocks", () => {
    const c = clock()
    const rl = createRateLimiter({ limit: 3, windowMs: 1000, now: c.now })
    expect(rl.check("a")).toMatchObject({ ok: true, remaining: 2 })
    expect(rl.check("a")).toMatchObject({ ok: true, remaining: 1 })
    expect(rl.check("a")).toMatchObject({ ok: true, remaining: 0 })
    const blocked = rl.check("a")
    expect(blocked.ok).toBe(false)
    expect(blocked.remaining).toBe(0)
    expect(blocked.retryAfterMs).toBe(1000)
  })

  it("keeps separate counts per key", () => {
    const c = clock()
    const rl = createRateLimiter({ limit: 1, windowMs: 1000, now: c.now })
    expect(rl.check("ip-1").ok).toBe(true)
    expect(rl.check("ip-1").ok).toBe(false)
    expect(rl.check("ip-2").ok).toBe(true)
    expect(rl.check("ip-1:session-x").ok).toBe(true)
  })

  it("frees a slot once the oldest request leaves the window (sliding, not fixed)", () => {
    const c = clock()
    const rl = createRateLimiter({ limit: 2, windowMs: 1000, now: c.now })
    rl.check("a") // t=0
    c.advance(600)
    rl.check("a") // t=600
    c.advance(300) // t=900
    const blocked = rl.check("a")
    expect(blocked.ok).toBe(false)
    expect(blocked.retryAfterMs).toBe(100) // first hit expires at t=1000

    c.advance(99) // t=999: still inside the window
    expect(rl.check("a").ok).toBe(false)
    c.advance(1) // t=1000: first hit is out
    expect(rl.check("a")).toMatchObject({ ok: true, remaining: 0 })
    expect(rl.check("a").ok).toBe(false) // t=600 and t=1000 still count
  })

  it("resets fully after a quiet window", () => {
    const c = clock()
    const rl = createRateLimiter({ limit: 2, windowMs: 1000, now: c.now })
    rl.check("a")
    rl.check("a")
    expect(rl.check("a").ok).toBe(false)
    c.advance(1000)
    expect(rl.check("a")).toMatchObject({ ok: true, remaining: 1 })
  })

  it("does not count blocked requests against the caller", () => {
    const c = clock()
    const rl = createRateLimiter({ limit: 1, windowMs: 1000, now: c.now })
    rl.check("a")
    for (let i = 0; i < 5; i++) rl.check("a")
    c.advance(1000)
    expect(rl.check("a").ok).toBe(true)
  })

  it("prunes expired keys when over maxKeys", () => {
    const c = clock()
    const rl = createRateLimiter({ limit: 1, windowMs: 1000, now: c.now, maxKeys: 2 })
    rl.check("a")
    rl.check("b")
    c.advance(1000)
    rl.check("c") // 3 keys > maxKeys, a and b are expired and dropped
    // a works again either way, this just must not throw or block
    expect(rl.check("a").ok).toBe(true)
  })
})

describe("clientIp", () => {
  const req = (headers: Record<string, string>) => new Request("http://x/", { headers })

  it("takes the first x-forwarded-for entry", () => {
    expect(clientIp(req({ "x-forwarded-for": "203.0.113.7, 10.0.0.1" }))).toBe("203.0.113.7")
  })

  it("falls back to x-real-ip, then unknown", () => {
    expect(clientIp(req({ "x-real-ip": "198.51.100.2" }))).toBe("198.51.100.2")
    expect(clientIp(req({}))).toBe("unknown")
  })
})
