import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { migrate, openDB } from '../shared/store.ts'
import { webServer } from './server.ts'

// Демо никогда не обращается к пользовательской базе или Telegram.
const temp = mkdtempSync(join(tmpdir(), 'witness-demo-'))
process.once('exit', () => rmSync(temp, { recursive: true, force: true }))
const path = join(temp, 'demo.sqlite')
migrate(path)
const db = openDB(path, true)
const port = Number(process.env.PORT ?? 3000)
const app = await webServer(db, 'http://127.0.0.1:' + port)
const stop = async () => {
  await app.close()
  db.close()
}
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
console.info('Пример Witness доступен по адресу', await app.listen({ host: '127.0.0.1', port }))
