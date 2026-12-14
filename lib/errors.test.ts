import { describe, expect, it } from "vitest"
import { friendlyError, NETWORK_ERROR_MESSAGE } from "./errors"

describe("friendlyError", () => {
  it("maps network failures to a plain message", () => {
    expect(friendlyError(new TypeError("Failed to fetch"))).toBe(NETWORK_ERROR_MESSAGE)
    expect(friendlyError(new TypeError("Load failed"))).toBe(NETWORK_ERROR_MESSAGE)
  })

  it("keeps messages written for people", () => {
    expect(friendlyError(new Error("Only the session owner can do this"))).toBe(
      "Only the session owner can do this"
    )
    const dup = Object.assign(new Error("Name already exists in the list"), { code: "23505" })
    expect(friendlyError(dup)).toBe("Name already exists in the list")
  })

  it("hides database internals", () => {
    const err = Object.assign(new Error('invalid input syntax for type uuid: "x"'), { code: "22P02" })
    expect(friendlyError(err)).toBe("Something went wrong. Please try again.")
    expect(friendlyError(new Error("PGRST202: could not find function"), "Could not save")).toBe(
      "Could not save"
    )
  })

  it("handles empty and odd values", () => {
    expect(friendlyError(undefined)).toBe("Something went wrong. Please try again.")
    expect(friendlyError("plain string")).toBe("plain string")
    expect(friendlyError({ message: "from object" })).toBe("from object")
  })
})
