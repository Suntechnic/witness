import { Api } from 'grammy'
import { readFileSync, writeFileSync } from 'node:fs'
import { snapshot, restore } from './backup.ts'
import { setTimeout as sleep } from 'node:timers/promises'
import { accessPolicy, dbPath, origin } from '../shared/config.ts'
import { migrate, openDB } from '../shared/store.ts'
import { ready } from '../shared/protocol.ts'
import { retrySeconds } from './context.ts'
import { Metrics } from './metrics.ts'
import { Engine } from './engine.ts'
import { release } from '../shared/release.ts'

async function start() {
  const path = dbPath()
  if (process.argv[2] === 'migrate') {
    migrate(path)
    console.info('migration_ok')
    return
  }
  await ready
  if (process.argv[2] === 'backup') {
    await snapshot(path, process.argv[3])
    console.info('backup_ok')
    return
  }
  if (process.argv[2] === 'restore') {
    try {
      await restore(process.argv[3], path, process.argv[4])
    } catch {
      console.error('restore_rejected_check_manifest_and_heads')
      process.exitCode = 1
      return
    }
    console.info('restore_ok_consent_required')
    return
  }
  if (process.argv.length > 2) throw new Error('unknown_command')
  const url = origin(),
    access = accessPolicy()
  const policyURL = new URL(process.env.PRIVACY_URL || '')
  if (
    policyURL.protocol !== 'https:' ||
    policyURL.hash ||
    policyURL.username ||
    policyURL.password ||
    policyURL.href.length > 500
  )
    throw new Error('policy_url')
  const token = readFileSync(process.env.BOT_TOKEN_FILE!, 'utf8').trim()
  if (!/^\d+:[\w-]+$/.test(token)) throw new Error('token')
  const api = new Api(token, { timeoutSeconds: 30 })
  const metrics = new Metrics()
  api.config.use(async (prev, method, payload, signal) => {
    const res = await prev(method, payload, signal)
    if (!res.ok && res.error_code === 429) metrics.telegram429++
    return res
  })
  const me = await api.getMe()
  if ((await api.getWebhookInfo()).url) {
    console.error('webhook_active')
    process.exitCode = 1
    return
  }
  const db = openDB(path, false)
  let stopping = false,
    canInitialize = true,
    failureCount = 0,
    measured = 0
  const shutdown = new AbortController()
  const stop = () => {
    stopping = true
    shutdown.abort()
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  const bot = new Engine({
    metrics,
    db,
    api,
    me,
    origin: url,
    policyURL: policyURL.href,
    ...access,
    clock: Date.now,
    canInitialize: () => canInitialize,
  })
  let first = true
  try {
    console.info('polling_started', JSON.stringify(release))
    while (!stopping) {
      try {
        if (Date.now() - measured > 60000) {
          measured = Date.now()
          canInitialize = metrics.report(path, db)
        }
        await bot.tick(first)
        if (stopping) break
        const offset = first ? undefined : bot.offset()
        const updates = await api.getUpdates({
          offset,
          timeout: 2,
          limit: 50,
          allowed_updates: ['my_chat_member', 'chat_member', 'callback_query', 'message', 'edited_message'],
        })
        first = false
        for (const update of updates) {
          if (stopping) break
          const started = Date.now()
          await bot.process(update)
          metrics.updates++
          metrics.maxProcessingMs = Math.max(metrics.maxProcessingMs, Date.now() - started)
          await bot.out.flush()
        }
        failureCount = 0
        if (process.env.HEARTBEAT_PATH) writeFileSync(process.env.HEARTBEAT_PATH, String(Date.now()))
      } catch (e) {
        failureCount++
        metrics.retries++
        console.error('polling_retry')
        const delay = retrySeconds(e) || Math.min(30, 2 ** Math.min(5, failureCount))
        await sleep(delay * 1000, undefined, { signal: shutdown.signal }).catch((error) => {
          if (!stopping) throw error
        })
      }
    }
    bot.finishRun()
  } finally {
    db.close()
  }
}

process.on('unhandledRejection', () => {
  console.error('bot_unhandled')
  process.exit(1)
})
start().catch(() => {
  console.error('bot_command_failed')
  process.exitCode = 1
})
