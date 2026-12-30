import { readdirSync, statSync, statfsSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'

function backupAge(dir: string | undefined) {
  if (!dir) return null
  let last = 0
  try {
    for (const entry of readdirSync(dir)) {
      if (
        entry.endsWith('.json') &&
        statSync(join(dir, entry.slice(0, -5)), { throwIfNoEntry: false })?.isFile()
      ) {
        last = Math.max(last, statSync(join(dir, entry)).mtimeMs)
      }
    }
  } catch {
    return null
  }
  return last ? Math.floor((Date.now() - last) / 1000) : null
}
export class Metrics {
  updates = 0
  maxProcessingMs = 0
  retries = 0
  telegram429 = 0
  permissionErrors = 0
  sentWarnings = 0
  skipped = 0

  report(path: string, db: DatabaseSync) {
    const { bavail, blocks, bsize } = statfsSync(path)
    const used = blocks ? 1 - bavail / blocks : 1
    if (used >= 0.8) console.warn('disk_high')
    const stats = db
      .prepare(
        "SELECT count(*) AS chats, coalesce(sum(recording='paused'),0) AS paused,(SELECT coalesce(sum(quantity),0) FROM outbox WHERE kind='warning') AS pendingWarnings FROM chats",
      )
      .get()
    if (process.env.LOG_LEVEL !== 'warn')
      console.info(
        JSON.stringify({
          ...stats,
          ...this,
          diskBytes: blocks * bsize,
          freeBytes: bavail * bsize,
          backupAgeSeconds: backupAge(process.env.BACKUP_DIR),
        }),
      )
    Object.assign(this, new Metrics())
    return used < 0.9
  }
}
