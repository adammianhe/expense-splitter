import { describe, expect, it } from "vitest"
import { cleanupOrphanedUploads, type CleanupDeps, type StorageEntry } from "./uploadCleanup"

const LIVE = "11111111-1111-4111-8111-111111111111"
const GONE = "22222222-2222-4222-8222-222222222222"
const GONE2 = "33333333-3333-4333-8333-333333333333"

// A fake bucket: a flat list of object paths. Folders are derived.
function fakeDeps(paths: string[], sessions: string[], opts: { failList?: boolean; failLookup?: boolean } = {}) {
  const objects = new Set(paths)
  const removed: string[] = []
  const deps: CleanupDeps = {
    async list(prefix, offset, limit) {
      if (opts.failList) throw new Error("storage down")
      const base = prefix ? prefix + "/" : ""
      const seen = new Map<string, StorageEntry>()
      for (const p of [...objects].sort()) {
        if (!p.startsWith(base)) continue
        const rest = p.slice(base.length)
        const [head, ...tail] = rest.split("/")
        seen.set(head, tail.length ? { name: head, id: null } : { name: head, id: "id-" + p })
      }
      return [...seen.values()].slice(offset, offset + limit)
    },
    async existingSessionIds(ids) {
      if (opts.failLookup) throw new Error("db down")
      return new Set(ids.filter((id) => sessions.includes(id)))
    },
    async hasAnySession() {
      return sessions.length > 0
    },
    async remove(batch) {
      for (const p of batch) {
        objects.delete(p)
        removed.push(p)
      }
    },
  }
  return { deps, objects, removed }
}

describe("cleanupOrphanedUploads", () => {
  const bucket = [
    `${LIVE}/a.jpg`,
    `${LIVE}/b.png`,
    `${GONE}/c.jpg`,
    `${GONE}/d.jpg`,
    `receipts/${GONE2}/old.jpg`,
    `receipts/${LIVE}/old.jpg`,
    `payment-methods/${GONE2}/qr.png`,
    "not-a-session/keep.jpg",
    "loose-file.png",
  ]

  it("dry run reports orphans and deletes nothing", async () => {
    const { deps, objects } = fakeDeps(bucket, [LIVE])
    const s = await cleanupOrphanedUploads(deps, { dryRun: true })
    expect(s).toMatchObject({ dryRun: true, foldersScanned: 5, orphanFolders: 3, files: 4, truncated: false })
    expect(s.sample?.sort()).toEqual(
      [`${GONE}/c.jpg`, `${GONE}/d.jpg`, `receipts/${GONE2}/old.jpg`, `payment-methods/${GONE2}/qr.png`].sort()
    )
    expect(objects.size).toBe(bucket.length)
  })

  it("deletes only files of missing sessions", async () => {
    const { deps, objects, removed } = fakeDeps(bucket, [LIVE])
    const s = await cleanupOrphanedUploads(deps, { dryRun: false })
    expect(s.files).toBe(4)
    expect(removed.sort()).toEqual(
      [`${GONE}/c.jpg`, `${GONE}/d.jpg`, `receipts/${GONE2}/old.jpg`, `payment-methods/${GONE2}/qr.png`].sort()
    )
    expect([...objects].sort()).toEqual(
      [`${LIVE}/a.jpg`, `${LIVE}/b.png`, `receipts/${LIVE}/old.jpg`, "not-a-session/keep.jpg", "loose-file.png"].sort()
    )
  })

  it("matches session ids case-insensitively", async () => {
    const { deps, removed } = fakeDeps([`${LIVE.toUpperCase()}/a.jpg`], [LIVE])
    await cleanupOrphanedUploads(deps, { dryRun: false })
    expect(removed).toEqual([])
  })

  it("stops at maxFiles and says so", async () => {
    const many = Array.from({ length: 7 }, (_, i) => `${GONE}/f${i}.jpg`)
    const { deps, removed } = fakeDeps(many, [LIVE])
    const s = await cleanupOrphanedUploads(deps, { dryRun: false, maxFiles: 5, pageSize: 2 })
    expect(s).toMatchObject({ files: 5, truncated: true })
    expect(removed).toHaveLength(5)
  })

  it("pages through large folders", async () => {
    const many = Array.from({ length: 5 }, (_, i) => `${GONE}/f${i}.jpg`)
    const { deps, removed } = fakeDeps([...many, `${LIVE}/x.jpg`], [LIVE])
    const s = await cleanupOrphanedUploads(deps, { dryRun: false, pageSize: 2 })
    expect(s).toMatchObject({ files: 5, truncated: false })
    expect(removed).toHaveLength(5)
  })

  it("refuses to run when the sessions table looks empty", async () => {
    const { deps, removed } = fakeDeps(bucket, [])
    await expect(cleanupOrphanedUploads(deps, { dryRun: false })).rejects.toThrow(/empty/)
    expect(removed).toEqual([])
  })

  it("deletes nothing when a lookup fails", async () => {
    const { deps, removed } = fakeDeps(bucket, [LIVE], { failLookup: true })
    await expect(cleanupOrphanedUploads(deps, { dryRun: false })).rejects.toThrow()
    expect(removed).toEqual([])
    const b = fakeDeps(bucket, [LIVE], { failList: true })
    await expect(cleanupOrphanedUploads(b.deps, { dryRun: false })).rejects.toThrow()
    expect(b.removed).toEqual([])
  })
})
