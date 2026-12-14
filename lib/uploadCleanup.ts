// Finds (and optionally deletes) files in the session-uploads bucket whose
// session no longer exists in the sessions table.
//
// Safety rules:
// - Only folders named like a session id (a UUID) are considered, plus the
//   two older layouts receipts/<session_id>/ and payment-methods/<session_id>/.
//   Anything else in the bucket is never touched.
// - A folder is an orphan only when the sessions lookup succeeded and did not
//   return its id. Any Storage or database error stops the run before
//   anything is deleted.
// - If the sessions table looks empty, the run stops: that points to a
//   misconfigured project, not to thousands of deleted sessions.
// - At most maxFiles files are handled per run; the next run continues.
// - It never deletes sessions or any database rows.

export type StorageEntry = { name: string; id: string | null }

export type CleanupDeps = {
  /** List one page of a folder. Must throw on error. */
  list: (prefix: string, offset: number, limit: number) => Promise<StorageEntry[]>
  /** Which of these session ids exist. Must throw on error. */
  existingSessionIds: (ids: string[]) => Promise<Set<string>>
  /** True if the sessions table has at least one row. Must throw on error. */
  hasAnySession: () => Promise<boolean>
  /** Delete these object paths. Must throw on error. */
  remove: (paths: string[]) => Promise<void>
}

export type CleanupOptions = {
  dryRun: boolean
  maxFiles?: number
  pageSize?: number
}

export type CleanupSummary = {
  dryRun: boolean
  foldersScanned: number
  orphanFolders: number
  /** Files deleted, or in a dry run, files that would be deleted. */
  files: number
  /** True when maxFiles was reached and more orphans may remain. */
  truncated: boolean
  /** Dry run only: up to 200 of the paths that would be deleted. */
  sample?: string[]
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const LEGACY_PARENTS = ["receipts", "payment-methods"]
const SAMPLE_LIMIT = 200

type Folder = { prefix: string; sessionId: string }

async function listAll(deps: CleanupDeps, prefix: string, pageSize: number): Promise<StorageEntry[]> {
  const out: StorageEntry[] = []
  for (let offset = 0; ; offset += pageSize) {
    const page = await deps.list(prefix, offset, pageSize)
    out.push(...page)
    if (page.length < pageSize) return out
  }
}

// Folders have no id in Supabase Storage listings; files do.
const isFolder = (e: StorageEntry) => e.id === null
const isFile = (e: StorageEntry) => e.id !== null

async function sessionFolders(deps: CleanupDeps, pageSize: number): Promise<Folder[]> {
  const folders: Folder[] = []
  for (const entry of await listAll(deps, "", pageSize)) {
    if (!isFolder(entry)) continue
    if (UUID_RE.test(entry.name)) {
      folders.push({ prefix: entry.name, sessionId: entry.name.toLowerCase() })
    } else if (LEGACY_PARENTS.includes(entry.name)) {
      for (const sub of await listAll(deps, entry.name, pageSize)) {
        if (isFolder(sub) && UUID_RE.test(sub.name)) {
          folders.push({ prefix: `${entry.name}/${sub.name}`, sessionId: sub.name.toLowerCase() })
        }
      }
    }
  }
  return folders
}

export async function cleanupOrphanedUploads(
  deps: CleanupDeps,
  { dryRun, maxFiles = 1000, pageSize = 100 }: CleanupOptions
): Promise<CleanupSummary> {
  const folders = await sessionFolders(deps, pageSize)
  const summary: CleanupSummary = {
    dryRun,
    foldersScanned: folders.length,
    orphanFolders: 0,
    files: 0,
    truncated: false,
    ...(dryRun ? { sample: [] } : {}),
  }
  if (folders.length === 0) return summary

  if (!(await deps.hasAnySession())) {
    throw new Error("The sessions table is empty. Refusing to delete anything.")
  }

  // Which folders have no session, checked in chunks.
  const ids = [...new Set(folders.map((f) => f.sessionId))]
  const existing = new Set<string>()
  for (let i = 0; i < ids.length; i += pageSize) {
    for (const id of await deps.existingSessionIds(ids.slice(i, i + pageSize))) {
      existing.add(id.toLowerCase())
    }
  }
  const orphans = folders.filter((f) => !existing.has(f.sessionId))
  summary.orphanFolders = orphans.length

  for (const folder of orphans) {
    const files = (await listAll(deps, folder.prefix, pageSize))
      .filter(isFile)
      .map((f) => `${folder.prefix}/${f.name}`)

    for (let i = 0; i < files.length; i += pageSize) {
      const room = maxFiles - summary.files
      if (room <= 0) {
        summary.truncated = true
        return summary
      }
      const batch = files.slice(i, i + Math.min(pageSize, room))
      if (!dryRun) await deps.remove(batch)
      summary.files += batch.length
      if (summary.sample && summary.sample.length < SAMPLE_LIMIT) {
        summary.sample.push(...batch.slice(0, SAMPLE_LIMIT - summary.sample.length))
      }
      if (batch.length < Math.min(pageSize, files.length - i)) {
        summary.truncated = true
        return summary
      }
    }
  }
  return summary
}
