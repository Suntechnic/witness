import { afterEach, beforeAll, beforeEach, test, expect } from 'vitest'
import { append } from '../bot/journal.ts'
import { openDB, last, transaction } from '../shared/store.ts'
import { ready, zeroHash, type Challenge, type Page } from '../shared/protocol.ts'
import { makeAPI } from '../web/api.ts'
import { Reader } from '../web/client/reader.ts'
import { setup, id, origin, text } from './group.ts'

let s: ReturnType<typeof setup>
let db: ReturnType<typeof openDB>
let app: Awaited<ReturnType<typeof makeAPI>>
const server = () => makeAPI({ origin, db, clock: s.ctx.clock })
beforeAll(async () => {
  await ready
})
beforeEach(async () => {
  s = setup()
  await s.activate()
  db = openDB(s.path, true)
  app = await server()
})
afterEach(async () => {
  await app.close()
  db.close()
  s.dispose()
})
const post = (op: string, payload: object | string, chat = id) =>
  app.inject({
    method: 'POST',
    url: '/api/v1/chats/' + chat + '/' + op,
    headers: { 'content-type': 'application/json', origin },
    payload: typeof payload === 'string' ? payload : JSON.stringify(payload),
  })
const start = async (after = 0, through: number | null = null, chat = id) =>
  (await post('challenge', { after, through }, chat)).json<Challenge>()
const prove = (c: Challenge) => new Reader(id, s.keys()).proof(c, origin)
async function page(r: Reader) {
  const res = await post('records', r.proof(await start(r.records.length, r.through), origin))
  expect(res.statusCode).toBe(200)
  return res.json<Page>()
}

test('D1 E3 — данные бота читаются с подписью и проверяются локально, записи через web запрещены', async () => {
  expect(() => db.exec('UPDATE polling SET last_id=0')).toThrow()
  const msg = '<img src=x onerror=alert(1)> 🌿'
  await s.update({ message: text(18, msg) })
  const r = new Reader(id, s.keys())
  const p = await page(r)
  expect(JSON.stringify(p)).not.toContain(msg)
  expect(r.accept(p)!.records[1].record.data).toMatchObject({ text: msg })
  expect(() => s.db.exec('DELETE FROM journal')).toThrow()
  expect(() => s.db.exec('UPDATE journal SET received_at=0')).toThrow()
})

test('D2 — одна подпись, один успех, чат и время проверяются', async () => {
  const proof = prove(await start())
  const race = await Promise.all([post('records', proof), post('records', proof)])
  expect(race.map((r) => r.statusCode).sort()).toEqual([200, 401])
  const stolen = prove(await start())
  const denied = [await post('records', stolen, '-999'), await post('records', stolen)]
  const bad = prove(await start())
  denied.push(await post('records', { ...bad, signature: 'A'.repeat(86) }), await post('records', bad))
  const other = await start(0, null, '-999')
  expect(other.chatId).toBe('-999')
  expect(() => prove(other)).toThrow('challenge')
  expect(() => prove({ ...other, chatId: id, aud: 'https://example.net' })).toThrow('challenge')
  const expired = prove(await start())
  s.advance(60000)
  denied.push(await post('records', expired))
  for (const res of denied) {
    expect(res.statusCode).toBe(401)
    expect(res.json()).toEqual({ error: 'unauthorized' })
  }
})

test('D3 — при добавлении записи граница уже начатого чтения сохраняется', async () => {
  const chat = s.chat()
  function add() {
    append(s.db, chat, last(s.db, id), { kind: 'restart', data: { lost: null } }, s.ctx.clock())
  }
  transaction(s.db, () => {
    for (let n = 0; n < 100; n++) add()
  })
  const r = new Reader(id, s.keys())
  const p = await page(r)
  expect(p.rows).toHaveLength(100)
  expect(r.accept(p)).toBeUndefined()
  transaction(s.db, add)
  expect(r.accept(await page(r))).toMatchObject({ through: 101, head: p.head })
  expect((await page(new Reader(id, s.keys()))).through).toBe(102)
  const c = await start(102, 103)
  const next = new Reader(id, s.keys())
  next.through = 103
  next.records.length = 102
  expect((await post('records', next.proof(c, origin))).statusCode).toBe(409)
})

test('D3 — доступен пустой журнал до первого согласия', async () => {
  const other = setup()
  await other.connect()
  const ro = openDB(other.path, true)
  await app.close()
  app = await makeAPI({ origin, db: ro })
  try {
    const r = new Reader(id, other.keys())
    expect(r.accept(await page(r))).toMatchObject({ through: 0, head: zeroHash, records: [] })
  } finally {
    ro.close()
    other.dispose()
  }
})

test('D4 D7 — подмена строки, порядка, границ и хэшей, лимит объёма', async () => {
  for (const n of [11, 12]) await s.update({ message: text(n, 'проверка') })
  const p = await page(new Reader(id, s.keys()))
  const cases: ((v: Page) => void)[] = [
    (v) => {
      v.rows[1].ciphertext = 'AAAAAAAA' + v.rows[1].ciphertext.slice(8)
    },
    (v) => {
      v.rows[1].digest = zeroHash
    },
    (v) => {
      v.rows[0].receivedAt++
    },
    (v) => {
      v.rows.splice(1, 1)
    },
    (v) => {
      v.rows.reverse()
    },
    (v) => {
      v.head = zeroHash
    },
    (v) => {
      v.chatId = '-22'
    },
    (v) => {
      v.more = true
    },
    (v) => {
      v.through++
    },
  ]
  for (const change of cases) {
    const altered = structuredClone(p)
    change(altered)
    expect(() => new Reader(id, s.keys()).accept(altered)).toThrow('broken')
  }
  const big = new Reader(id, s.keys())
  big.size = 128 * 1024 * 1024
  expect(() => big.accept(p)).toThrow('limit')
})

test('E2 E4 — неверные тела запроса и заголовки', async () => {
  for (const body of [
    '{"after":0,"after":0,"through":null}',
    { after: 0.1, through: null },
    { after: 1, through: 1 },
    { after: 0, through: null, x: 1 },
    'null',
    '{',
  ])
    expect((await post('challenge', body)).statusCode).toBe(400)
  const res = await post('challenge', { after: 0, through: null })
  expect(res.headers['cache-control']).toBe('no-store')
  expect(res.headers['referrer-policy']).toBe('no-referrer')
  expect((await post('records', { nonce: 'a'.repeat(5000), signature: '' })).statusCode).toBe(413)
})
test('E4 — потеря вызова при рестарте, ограничение и повторный доступ', async () => {
  const proof = prove(await start())
  await app.close()
  app = await server()
  for (let n = 0; n < 10; n++) expect((await post('records', proof)).statusCode).toBe(401)
  const denied = await post('records', proof)
  expect(denied.statusCode).toBe(429)
  expect(denied.headers['retry-after']).toBe('60')
  s.advance(60000)
  expect((await post('records', prove(await start()))).statusCode).toBe(200)
})

test('Прежняя ссылка и подпись открывают обе части журнала после миграции', async () => {
  const ordinary = { id: Number(id), type: 'group', title: 'Закрытая группа' }
  const upgraded = { ...ordinary, id: -100111222333, type: 'supergroup' }
  const other = setup(undefined, ordinary)
  const ro = openDB(other.path, true)
  await app.close()
  app = await makeAPI({ origin, db: ro })
  try {
    await other.activate()
    const reader = new Reader(id, other.keys())
    await other.update({ message: { ...text(5, 'раньше'), chat: ordinary } })
    const challenge = await start()
    other.move(upgraded)
    await other.update({ message: { chat: upgraded, migrate_from_chat_id: ordinary.id } })
    await other.update({ message: { ...text(5, 'позже'), chat: upgraded } })
    const result = await post('records', reader.proof(challenge, origin))
    expect(result.statusCode).toBe(200)
    const archive = reader.accept(result.json<Page>())!
    expect(archive.records.map((x) => x.record.kind)).toEqual(['start', 'message', 'upgrade', 'message'])
    expect(archive.chatId).toBe(id)
    expect(archive).toEqual(other.exportArchive())
  } finally {
    await app.close()
    ro.close()
    other.dispose()
  }
})
