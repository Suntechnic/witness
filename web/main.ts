import { dbPath, origin } from '../shared/config.ts'
import { openDB } from '../shared/store.ts'
import { webServer } from './server.ts'

async function run() {
  const url = origin()
  const db = openDB(dbPath(), true)
  const app = await webServer(db, url, process.env.TRUSTED_PROXY)
  const stop = async () => {
    await app.close()
    db.close()
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  await app.listen({ host: process.env.HOST || '127.0.0.1', port: Number(process.env.PORT || 3000) })
  console.info('web_ready')
}
run().catch(() => {
  console.error('web_start_failed')
  process.exitCode = 1
})
