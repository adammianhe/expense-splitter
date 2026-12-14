import { createHash } from "node:crypto"
import { describe, expect, it } from "vitest"
import { createNonce } from "./googleIdentity"

describe("createNonce", () => {
  it("returns a random raw value and its SHA-256 hex digest", async () => {
    const { raw, hashed } = await createNonce()
    expect(raw).toMatch(/^[0-9a-f]{64}$/)
    expect(hashed).toBe(createHash("sha256").update(raw).digest("hex"))
  })

  it("is different every time", async () => {
    const a = await createNonce()
    const b = await createNonce()
    expect(a.raw).not.toBe(b.raw)
    expect(a.hashed).not.toBe(b.hashed)
  })
})
