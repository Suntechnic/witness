import { afterEach, beforeAll, beforeEach, expect, test } from 'vitest'
import { append } from '../bot/journal.ts'
import { last, read, transaction } from '../shared/store.ts'
import { ready, type JournalEvent } from '../shared/protocol.ts'
import { severity, telegramGaps } from '../web/client/events.ts'
import { basic, setup, text, user } from './group.ts'

let s: ReturnType<typeof setup>
beforeAll(async () => {
  await ready
})
beforeEach(async () => {
  s = setup(undefined, basic)
  await s.activate()
})
afterEach(() => s.dispose())
const records = () => s.exportArchive().records
const gaps = () => [...telegramGaps(records())]
const message = (id: number, body = 'текст', uid = 3) => ({
  ...text(id, body, uid),
  chat: basic,
  date: Math.floor(s.ctx.clock() / 1000),
})
const post = (id: number, body?: string, uid?: number) => s.update({ message: message(id, body, uid) })
async function flush() {
  s.advance(2000)
  await s.engine.out.flush()
}

test('Перезапуск отмечается один раз. Штатный выход, обрыв и старый формат не меняют префикс', async () => {
  const chat = String(basic.id)
  await post(10)
  const before = read(s.db, chat, 0, 2, 2)
  s.engine.finishRun()
  s.restart()
  await s.engine.tick(true)
  await s.engine.tick(true)
  s.restart()
  await post(30)
  await s.engine.tick(true)
  s.db.prepare('UPDATE chats SET last_run=?').run('legacy-uuid')
  s.restart()
  await post(60)
  const restarts = records().filter((v) => v.record.kind === 'restart')
  expect(restarts.map((v) => v.record.data)).toEqual([
    { mode: 'planned' },
    { mode: 'unexpected' },
    { lost: null },
  ])
  expect(restarts.map((v) => severity(v.record))).toEqual(['info', 'warning', 'info'])
  expect(read(s.db, chat, 0, 2, 2)).toEqual(before)
  expect(gaps()).toEqual([])
})

test('Учитываются команды, подтверждения, пропуски, предупреждения, статус, медиа, боты и служебные ID', async () => {
  await post(99)
  await post(100, '/witness_confirm@test_witness_bot')
  await flush() // ID 103 из ответа Telegram
  await post(101, 'без согласия', 4)
  await flush() // ID 104
  await post(102, 'ответ другого бота', 90)
  await s.click(3, 'info')
  await flush() // ID 105
  await s.update({ message: { message_id: 106, chat: basic, photo: [], from: user(3) } })
  await post(107, 'бот', 90)
  await s.update({ message: { message_id: 108, chat: basic, new_chat_title: 'группа' } })
  await post(109)
  expect(records().map((v) => v.record.kind)).toEqual(['start', 'message', 'skipped', 'message'])
  expect(records().at(-1)?.record.data).toMatchObject({ gapCovered: true })
  expect(gaps()).toEqual([])
  await post(111)
  expect(gaps()).toEqual([5])
})

test('Ответ бота может прийти до более раннего входящего сообщения. Не учитываем неудачную отправку', async () => {
  await post(100)
  await post(101, '/witness_confirm')
  await flush() // 103
  await post(102)
  await post(104)
  expect(gaps()).toEqual([])
  await post(105, '/witness_confirm')
  s.fail.set('sendMessage', new Error('недоступно'))
  await flush()
  await post(107)
  expect(gaps()).toEqual([5])
})

test('Откат транзакции не объясняет номер, дубли и правки не двигают границу', async () => {
  await post(50)
  s.db.exec("CREATE TRIGGER blocked BEFORE INSERT ON receipts BEGIN SELECT RAISE(ABORT,'disk'); END")
  await expect(post(51, '/witness_confirm')).rejects.toThrow()
  s.db.exec('DROP TRIGGER blocked')
  await s.update({ edited_message: message(300) })
  await s.update({ message: message(52, 'бот', 90) }, 100)
  await s.update({ message: message(52, 'бот', 90) }, 100)
  await post(53)
  expect(gaps()).toEqual([4])
  await post(55)
  await s.update({ edited_message: message(54) })
  await post(57)
  await post(56)
  expect(gaps()).toEqual([4])
  await post(Number.MAX_SAFE_INTEGER)
  expect(gaps()).toEqual([4, 9])
})

test('Пауза и смена группы отделяют диапазоны ID, факт потери оценивается отдельно', async () => {
  await post(1)
  const chat = s.chat()
  transaction(s.db, () => {
    append(
      s.db,
      chat,
      last(s.db, chat.chat_id),
      { kind: 'pause', data: { reason: 'unknown' } },
      s.ctx.clock(),
    )
    append(s.db, chat, last(s.db, chat.chat_id), { kind: 'resume', data: {} }, s.ctx.clock())
  })
  await post(10)
  transaction(s.db, () =>
    append(s.db, chat, last(s.db, chat.chat_id), { kind: 'upgrade', data: {} }, s.ctx.clock()),
  )
  await post(30)
  expect(gaps()).toEqual([])
  expect(severity({ kind: 'restart', data: { lost: 0 } })).toBe('info')
  expect(severity({ kind: 'restart', data: { lost: 2 } })).toBe('critical')
})

test('Ошибка нормализации не раскрывает автора и исходные данные', async () => {
  await s.update({ message: { ...message(100, 'скрытый текст'), date: -1 } })
  expect(records().at(-1)?.record.data).toEqual({ reason: 'invalid' })
  await flush()
  expect(s.outgoing.at(-1)?.text).toContain('Данные не соответствуют формату журнала.')
  expect(s.outgoing.at(-1)?.text).toContain('The data did not match the log format.')
})

test.each([
  { kind: 'skipped', data: { reason: 'paused' } },
  { kind: 'skipped', data: { reason: 'consent', author: 'имя' } },
  { kind: 'skipped', data: { reason: 'consent', messageId: '12' } },
  { kind: 'restart', data: { mode: 'other' } },
  { kind: 'restart', data: { mode: 'planned', lost: 0 } },
])('Даже с верным хэшем читатель отклоняет неверный формат $kind $data', (event) => {
  const chat = s.chat()
  transaction(s.db, () => append(s.db, chat, last(s.db, chat.chat_id), event as JournalEvent, s.ctx.clock()))
  expect(records).toThrow('broken')
})
