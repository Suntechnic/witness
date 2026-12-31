import { afterEach, beforeAll, beforeEach, test, expect } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { restore, snapshot } from '../bot/backup.ts'
import { openDB, last, read } from '../shared/store.ts'
import { ready } from '../shared/protocol.ts'
import { Reader } from '../web/client/reader.ts'
import { memberFor } from '../bot/context.ts'
import { downgradeToV2, setup, id, text } from './group.ts'

let s: ReturnType<typeof setup>
beforeAll(async () => {
  await ready
})
beforeEach(async () => {
  s = setup()
  await s.activate()
})
afterEach(() => s.dispose())

test.each(['before', 'after'])('C3 — обрыв процесса %s COMMIT', async (stage) => {
  const result = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import { setup, text } from './tests/group.ts'
    import { ready } from './shared/protocol.ts'
    await ready
    const child=setup(process.argv[1])
    await child.engine.tick(true) // Сбой проверяем на уже сверенном чате.
    if(process.argv[2]==='before') {
      child.db.function('interrupt',()=>process.exit(74))
      child.db.exec('CREATE TEMP TRIGGER fail BEFORE INSERT ON receipts BEGIN SELECT interrupt(); END')
    }
    await child.update({message:text(18,'контроль')},123)
    process.exit(75)
  `,
      s.path,
      stage,
    ],
    { timeout: 8000, encoding: 'utf8' },
  )
  expect(result.status, result.stderr.slice(-400)).toBe(stage === 'before' ? 74 : 75)
  expect(s.engine.offset()).toBe(stage === 'before' ? 5 : 124)
  s.restart()
  await s.engine.tick(true)
  await s.update({ message: text(18, 'контроль') }, 123)
  const journal = s.exportArchive().records
  expect(journal.filter((v) => v.record.kind === 'restart').at(-1)?.record.data).toEqual({
    mode: 'unexpected',
  })
  const entries = journal.filter((v) => v.record.kind === 'message')
  expect(entries).toHaveLength(1)
  expect(s.engine.offset()).toBe(124)
})

test('C6 — SQLite возвращает SQLITE_FULL, после увеличения квоты повтор записывается один раз', async () => {
  const pages = Number(s.db.prepare('PRAGMA page_count').get()!.page_count)
  const offset = s.engine.offset()
  const event = { message: text(50, '🍃'.repeat(2048)) }
  s.db.exec('PRAGMA max_page_count=' + pages)
  await expect(s.update(event, 200)).rejects.toMatchObject({ errcode: 13 })
  expect(s.engine.offset()).toBe(offset)
  expect(last(s.db, id).seq).toBe(1)
  s.db.exec('PRAGMA max_page_count=' + (pages + 100))
  await s.update(event, 200)
  await s.update(event, 200)
  expect(s.engine.offset()).toBe(201)
  expect(s.exportArchive().through).toBe(2)
})

test('E5 — восстановление по манифесту, доступ прежним ключом и запрос согласий заново', async () => {
  await s.update({ message: text(2, 'проверка бэкапа') })
  const copy = s.path + '.copy',
    target = s.path + '.new'
  await snapshot(s.path, copy)
  await restore(copy, target, copy + '.json')
  const db = openDB(target, true)
  try {
    expect(memberFor(db, id, '3')!.consent).toBe(0)
    expect(db.prepare('SELECT last_run FROM chats').get()?.last_run).toBeNull()
    expect(last(db, id)).toEqual(last(s.db, id))
    const { seq, digest } = last(db, id)
    expect(
      new Reader(id, s.keys()).accept({
        chatId: id,
        after: 0,
        through: seq,
        head: digest,
        rows: read(db, id, 0, seq, 100),
        more: false,
      }),
    ).toEqual(s.exportArchive())
  } finally {
    db.close()
  }
  for (const path of [copy, copy + '.json', target]) {
    const file = readFileSync(path)
    expect(file.includes(s.link()) || file.includes('проверка бэкапа')).toBe(false)
  }
  await expect(restore(copy, s.path, copy + '.json')).rejects.toThrow('destination')
})
test('E5 — не принимаем прежнюю голову за последнюю известную', async () => {
  const copy = s.path + '.old',
    recent = s.path + '.recent',
    target = s.path + '.new'
  await snapshot(s.path, copy)
  await s.update({ message: text(3, 'следующая запись') })
  await snapshot(s.path, recent)
  await expect(restore(copy, target, recent + '.json')).rejects.toThrow('checkpoint_mismatch')
  expect(existsSync(target)).toBe(false)
})

test('Резервная копия v1 восстанавливается в отдельную базу v3 без замены ключей', async () => {
  const copy = s.path + '.v1'
  await snapshot(s.path, copy)
  const old = openDB(copy, false)
  downgradeToV2(old)
  old.exec('DROP TABLE group_upgrades; ALTER TABLE chats DROP COLUMN chat_type; PRAGMA user_version=1')
  old.close()
  const target = s.path + '.v3'
  await restore(copy, target, copy + '.json')
  const upgraded = openDB(target, true)
  try {
    expect(upgraded.prepare('SELECT chat_type FROM chats').get()?.chat_type).toBe('supergroup')
    expect(last(upgraded, id)).toEqual(last(s.db, id))
    expect(memberFor(upgraded, id, '3')?.consent).toBe(0)
    expect(() => openDB(copy, true)).toThrow('schema_version')
  } finally {
    upgraded.close()
  }
})
