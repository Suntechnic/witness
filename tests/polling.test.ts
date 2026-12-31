import { afterEach, beforeAll, beforeEach, expect, test } from 'vitest'
import { chatFor, memberFor } from '../bot/context.ts'
import { Polling } from '../bot/polling.ts'
import { ready } from '../shared/protocol.ts'
import { last, migrate } from '../shared/store.ts'
import { basic, downgradeToV2, group, id, member, setup, text } from './group.ts'

let s: ReturnType<typeof setup>
let polling: Polling
const poll = async (...updates: object[]) => {
  if (updates.length) s.page(...updates)
  await polling.poll(s.api)
  await s.engine.idle()
}
const now = () => Math.floor(s.ctx.clock() / 1000)
const post = (n: number, body = 'текст') => ({ update_id: n, message: { ...text(n, body), date: now() } })
const kinds = () => s.exportArchive().records.map((x) => x.record.kind)
const inspections = () => s.calls.filter((c) => c === 'getChatAdministrators').length
beforeAll(async () => {
  await ready
})
beforeEach(async () => {
  s = setup()
  polling = new Polling(s.engine)
  await poll()
  await s.activate()
  s.advance(2000)
  await s.engine.out.flush()
  s.outgoing.splice(1)
  s.calls.length = 0
})
afterEach(async () => {
  await s.engine.idle()
  s.dispose()
})

test('Тихие чаты и пустые ответы не создают проверок. Просроченная сверка ограничена', async () => {
  s.db.exec(`WITH RECURSIVE seq(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM seq WHERE x<500)
    INSERT INTO chats(chat_id,setup_id,box_pk,sign_pk,publication,start_msg_id,recording,checked_at,next_check)
    SELECT '-'||x,randomblob(16),randomblob(32),randomblob(32),'ready',1,'active',checked_at,next_check
    FROM chats,seq`)
  for (let n = 0; n < 40; n++) {
    s.advance(2000)
    await poll()
  }
  await poll(post(10))
  expect(kinds()).toEqual(['start', 'message'])
  expect(s.calls).not.toContain('getChatMember')
  expect(inspections()).toBe(0)
  s.db.exec('UPDATE chats SET next_check=1')
  s.advance(2000)
  await poll()
  await poll()
  expect(inspections()).toBe(1)
  s.advance(2000)
  await poll()
  expect(inspections()).toBe(2)
})

test('Медленная фоновая сверка не блокирует опрос и запись в другой группе', async () => {
  const other = '-987'
  s.db
    .prepare(
      `INSERT INTO chats(chat_id,setup_id,box_pk,sign_pk,publication,start_msg_id,recording)
    SELECT ?,randomblob(16),box_pk,sign_pk,'ready',1,'active' FROM chats`,
    )
    .run(other)
  const gate = Promise.withResolvers<void>()
  s.delay.set('getChatAdministrators', gate.promise)
  await polling.poll(s.api)
  try {
    await new Promise((resolve) => setImmediate(resolve))
    expect(inspections()).toBe(1)
    s.page(post(12))
    await polling.poll(s.api)
    expect(s.engine.offset()).toBe(13)
    expect(kinds()).toEqual(['start', 'message'])
    expect(chatFor(s.db, other)?.checked_at).toBeNull()
  } finally {
    gate.resolve()
  }
  await s.engine.idle()
  expect(chatFor(s.db, other)?.checked_at).toBe(s.ctx.clock())
})

test('Таймаут без пропущенных текстов. Проверяем ещё раз через пять секунд без панелей', async () => {
  s.fail.set('getChatAdministrators', new Error('timeout'))
  await s.click(3)
  expect(s.chat().reason).toBe('unknown')
  s.advance(4000)
  await poll()
  expect(inspections()).toBe(1)
  s.advance(2000)
  await poll()
  expect(inspections()).toBe(2)
  expect(kinds()).toEqual(['start', 'pause', 'resume'])
  await s.engine.out.flush()
  expect(s.outgoing).toHaveLength(1)
})

test('429 переживает рестарт, два пропуска с интервалом отправляются один раз после восстановления', async () => {
  const start = s.ctx.clock()
  s.fail.set('getChatAdministrators', { error_code: 429, parameters: { retry_after: 90 } })
  await s.click(3)
  const first = post(10, 'не сохранять')
  await poll(first, first)
  s.restart()
  polling = new Polling(s.engine)
  s.advance(60000)
  await poll({ update_id: 11, edited_message: { ...text(10, 'правка'), edit_date: now() } })
  s.advance(27000)
  await poll()
  expect(inspections()).toBe(1)
  expect(s.outgoing).toHaveLength(1)
  s.advance(3000)
  await poll()
  expect(inspections()).toBe(2)
  expect(kinds()).toEqual(['start', 'pause', 'restart', 'resume'])
  await s.engine.out.flush()
  expect(s.outgoing).toHaveLength(2)
  const summary = s.outgoing[1].text
  expect(summary).toContain('Всего пропусков — 2')
  expect(summary).toContain(new Date(start).toISOString())
  expect(summary).toContain(new Date(start + 90000).toISOString())
  expect(summary).not.toContain('не сохранять')
  expect(s.db.prepare('SELECT * FROM outbox').all()).toHaveLength(0)
})

test('Устойчивое уведомление только после повторного сбоя. Отзыв и потеря прав действуют сразу', async () => {
  s.fail.set('getChatAdministrators', Error())
  await s.click(3)
  s.advance(5000)
  s.fail.set('getChatMember', Error())
  await poll()
  expect(s.chat().failures).toBe(2)
  await s.engine.out.flush()
  expect(s.outgoing.at(-1)?.text).toContain('Не удалось проверить')
  await s.click(2, 'no')
  expect(memberFor(s.db, id, '2')?.consent).toBe(0)
  expect(s.chat().reason).toBe('consent')
  await s.update({ my_chat_member: { chat: group, new_chat_member: member(90, 'left') } })
  expect(s.chat().reason).toBe('absent')
  expect(kinds()).toEqual(['start', 'pause'])
})

test('После потери связи старая очередь не получает разрешения из текущего ответа, правка датируется по edit_date', async () => {
  await poll()
  s.fail.set('getUpdates', Error('offline'))
  await expect(poll()).rejects.toThrow()
  s.advance(90000)
  await poll(post(10, 'до проверки'))
  expect(kinds()).toEqual(['start', 'pause', 'resume'])
  s.advance(1000)
  await poll({ update_id: 11, edited_message: { ...text(10, 'новое'), edit_date: now() } })
  expect(kinds()).toEqual(['start', 'pause', 'resume', 'edit'])
  expect(JSON.stringify(s.exportArchive())).not.toContain('до проверки')
})

test('Перезапуск и две страницы. Повышение, отзыв, понижение и согласие разбираются по порядку', async () => {
  s.restart()
  polling = new Polling(s.engine)
  const role = (n: number, status: string) => ({
    update_id: n,
    chat_member: { chat: group, new_chat_member: member(4, status) },
  })
  const full = Array.from({ length: 48 }, (_, i) => post(i + 11))
  await poll(role(10, 'administrator'), ...full, { ...s.button(3, 'no'), update_id: 59 })
  expect(s.offsets.at(-1)).toBeUndefined()
  expect(inspections()).toBe(0)
  expect(memberFor(s.db, id, '4')?.role).toBe('admin')
  expect(memberFor(s.db, id, '3')?.consent).toBe(0)
  expect(s.chat().reason).toBe('consent')
  s.advance(2000)
  await poll(role(60, 'member'), post(61), { ...s.button(3), update_id: 62 }, post(63))
  expect(s.offsets.at(-1)).toBe(60)
  expect(memberFor(s.db, id, '3')?.consent).toBe(1)
  expect(memberFor(s.db, id, '4')?.role).toBe('member')
  expect(kinds()).toEqual(['start', 'restart', 'pause', 'resume'])
  await poll(post(64, 'после сверки'))
  expect(s.offsets.at(-1)).toBe(64)
  expect(kinds().at(-1)).toBe('message')
  expect(s.db.prepare('SELECT count(*) n FROM receipts WHERE update_id>=10').get()?.n).toBe(55)
})

test('Сбой квитанции посреди выдачи не подтверждает хвост, повтор не дублирует начало', async () => {
  s.db.exec(
    "CREATE TRIGGER blocked BEFORE INSERT ON receipts WHEN NEW.update_id=11 BEGIN SELECT RAISE(ABORT,'disk'); END",
  )
  await expect(poll(post(10), post(11), post(12))).rejects.toThrow('disk')
  expect(s.engine.offset()).toBe(11)
  expect(kinds()).toEqual(['start', 'message'])
  s.db.exec('DROP TRIGGER blocked')
  await poll(post(10), post(11), post(12))
  expect(s.offsets.at(-1)).toBe(11)
  expect(kinds()).toEqual(['start', 'message', 'message', 'message'])
  expect(s.engine.offset()).toBe(13)
})

test('Один недоступный чат не задерживает следующий. Сверка ограничений и очистка продолжаются', async () => {
  s.fail.set('getChatMember', { error_code: 429, parameters: { retry_after: 120 } })
  await poll(
    { ...s.button(3, 'no'), update_id: 10 },
    { update_id: 11, my_chat_member: { chat: basic, new_chat_member: s.members.get(90) } },
  )
  expect(s.engine.offset()).toBe(12)
  expect(s.chat().reason).toBe('unknown')
  expect(memberFor(s.db, id, '3')?.consent).toBe(0)
  expect(chatFor(s.db, String(basic.id))?.recording).toBe('active')
  s.advance(120000)
  s.fail.set('restrictChatMember', Error())
  await poll()
  expect(memberFor(s.db, id, '3')?.reconcile).toBe(1)
  s.advance(10000)
  await poll()
  expect(s.members.get(3)).toMatchObject({ can_send_messages: false })
  s.advance(4 * 86400000)
  await poll()
  expect(s.db.prepare('SELECT count(*) n FROM receipts').get()?.n).toBe(0)
  expect(memberFor(s.db, id, '2')?.consent).toBe(0)
})

test('Миграция v2 сохраняет старую голову, согласия и отложенные отправки', () => {
  const head = last(s.db, id)
  const keys = s.chat()
  s.db.exec(
    "INSERT INTO outbox(chat_id,kind,reason,quantity,created_at,next_try) SELECT chat_id,'warning','paused',7,0,0 FROM chats",
  )
  downgradeToV2(s.db)
  migrate(s.path)
  migrate(s.path)
  expect(last(s.db, id)).toEqual(head)
  expect(s.chat()).toMatchObject({ box_pk: keys.box_pk, sign_pk: keys.sign_pk, failures: 0 })
  expect(memberFor(s.db, id, '3')?.consent).toBe(1)
  expect(s.db.prepare('SELECT quantity FROM outbox').get()?.quantity).toBe(7)
})

test('Отложенный ответ не разрешает текст, поступивший во время проверки этого чата', async () => {
  s.db.exec('UPDATE chats SET next_check=1')
  const gate = Promise.withResolvers<void>()
  s.delay.set('getChatAdministrators', gate.promise)
  await polling.poll(s.api)
  try {
    s.page(post(10, 'до ответа'))
    await polling.poll(s.api)
    expect(kinds()).toEqual(['start', 'pause'])
    expect(s.engine.offset()).toBe(11)
  } finally {
    gate.resolve()
  }
  await s.engine.idle()
  await poll(post(11, 'после ответа'))
  expect(kinds()).toEqual(['start', 'pause', 'resume', 'message'])
  expect(JSON.stringify(s.exportArchive())).not.toContain('до ответа')
})

test('Последующее понижение в короткой выдаче не отменяет обязательного согласия в прошлом', async () => {
  await s.click(2, 'no')
  s.members.set(2, member(2))
  await poll(
    { ...s.button(1), update_id: 10 },
    post(11, 'пока администратор'),
    { update_id: 12, chat_member: { chat: group, new_chat_member: member(2) } },
    post(13, 'после понижения'),
  )
  expect(kinds()).toEqual(['start', 'pause', 'resume', 'message'])
  expect(JSON.stringify(s.exportArchive())).not.toContain('пока администратор')
})

test('Смена адреса во время ожидания 429 сохраняет срок повтора, ключ и одну паузу', async () => {
  s.dispose()
  s = setup(undefined, basic)
  polling = new Polling(s.engine)
  await poll()
  await s.activate()
  const key = s.chat().box_pk
  s.fail.set('getChatMember', { error_code: 429, parameters: { retry_after: 70 } })
  await s.click(3)
  s.move(group)
  await poll(
    { update_id: 10, message: { chat: basic, migrate_to_chat_id: group.id } },
    { update_id: 11, message: { chat: group, migrate_from_chat_id: basic.id } },
    post(12),
  )
  expect(inspections()).toBe(0)
  expect(s.chat().telegram_id).toBe(id)
  s.advance(70000)
  await poll()
  expect(inspections()).toBe(1)
  expect(kinds()).toEqual(['start', 'pause', 'upgrade', 'resume'])
  expect(s.chat().box_pk).toEqual(key)
  expect(s.outgoing.filter((m) => m.text.includes('/c/'))).toHaveLength(1)
})

test('Запоздавший текст в стороннем чате не запрещает запись свежего события', async () => {
  s.advance(32000)
  await poll({ update_id: 10, message: { ...text(10, 'старое'), chat: basic } }, post(11, 'новое'))
  expect(kinds()).toEqual(['start', 'message'])
  await poll({ update_id: 12, message: text(12, 'старое') })
  expect(kinds()).toEqual(['start', 'message', 'pause'])
  s.advance(2000)
  await poll()
  expect(kinds()).toEqual(['start', 'message', 'pause', 'resume'])
})

test('После перезапуска не записываем первый текст, пока не сверены права этого чата', async () => {
  s.restart()
  polling = new Polling(s.engine)
  await poll()
  expect(inspections()).toBe(0)
  s.advance(2000)
  await poll(post(10))
  expect(inspections()).toBe(1)
  expect(kinds()).toEqual(['start', 'restart', 'pause', 'resume'])
  await poll(post(11))
  expect(kinds().at(-1)).toBe('message')
})
