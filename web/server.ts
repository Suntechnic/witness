import type { DatabaseSync } from 'node:sqlite'
import { readFileSync, readdirSync } from 'node:fs'
import { makeAPI } from './api.ts'
import { release } from '../shared/release.ts'

export async function webServer(db: DatabaseSync, origin: string, trustedProxy?: string) {
  const app = await makeAPI({ db, origin, trustedProxy })
  const root = new URL('../dist/', import.meta.url)
  const html = readFileSync(new URL('index.html', root))
  for (const path of ['/', '/c/:chatId']) {
    app.get(path, (_req, reply) => reply.type('text/html; charset=utf-8').send(html))
  }
  for (const [path, file] of [
    ['/supergroup', 'supergroup.html'],
    ['/supergroup/en', 'supergroup/en.html'],
  ]) {
    const guide = readFileSync(new URL(file, root))
    for (const route of [path, path + '/']) {
      app.get(route, (_req, reply) => reply.type('text/html; charset=utf-8').send(guide))
    }
  }
  const types: Record<string, string> = {
    js: 'text/javascript',
    css: 'text/css',
    woff2: 'font/woff2',
    png: 'image/png',
    svg: 'image/svg+xml',
    wasm: 'application/wasm',
  }
  for (const name of readdirSync(new URL('assets/', root))) {
    const type = types[name.split('.').at(-1)!]
    if (!type) continue
    const content = readFileSync(new URL('assets/' + name, root))
    app.get('/assets/' + name, (_req, reply) => reply.type(type).send(content))
  }
  app.get('/health', (_req, reply) => {
    db.prepare('SELECT seq FROM journal LIMIT 1').get()
    return reply.send({ ok: true, ...release })
  })
  return app
}
