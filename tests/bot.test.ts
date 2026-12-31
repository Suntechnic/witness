import { beforeAll, beforeEach, afterEach, test, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { ready } from '../shared/protocol.ts'
import { last } from '../shared/store.ts'
import { memberFor } from '../bot/context.ts'
import { group, id, setup, promotion, member, text } from './group.ts'

let s: ReturnType<typeof setup>
beforeAll(async () => {
  await ready
})
beforeEach(() => {
  s = setup()
})
afterEach(() => s.dispose())
function kinds() {
  return s.exportArchive().records.map((r) => r.record.kind)
}

test('A1 A2 — первичная публикация и ожидание всех администраторов', async () => {
  await s.update(promotion(), 1)
  await s.update(promotion(), 1)
  await s.connect()
  await s.click(2)
  await s.update({ message: text(1, 'скрыто', 1) })
  expect(last(s.db, id).seq).toBe(0)
  expect(s.chat().recording).toBe('waiting')
  await s.click(1)
  await s.click(1)
  expect(kinds()).toEqual(['start'])
  expect(s.calls.filter((c) => c === 'pinChatMessage')).toHaveLength(1)
  expect(s.outgoing.filter((m) => m.text.includes('#' + s.link()))).toHaveLength(1)
})

test('A3 — возврат в группу без смены ключа', async () => {
  await s.activate()
  const pk = s.chat().box_pk
  await s.update({ my_chat_member: { chat: group, new_chat_member: member(90, 'left') } })
  s.members.set(4, member(4, 'administrator'))
  await s.connect()
  expect(s.chat().recording).toBe('paused')
  await s.click(4)
  expect(kinds()).toEqual(['start', 'pause', 'resume'])
  expect(s.chat().box_pk).toEqual(pk)
})

test('A4 — неоднозначный исход публикации не создаёт вторую ссылку', async () => {
  s.fail.set('sendMessage', new Error('timeout'))
  await s.connect()
  s.restart()
  await s.connect()
  expect(s.chat().publication).toBe('uncertain')
  const cb = s.button(1)
  await s.update({
    callback_query: { ...cb.callback_query, message: { ...cb.callback_query.message, forward_origin: {} } },
  })
  expect(s.chat().publication).toBe('uncertain')
  await s.click(1)
  expect(s.chat().publication).toBe('ready')
  expect(s.calls.filter((x) => x === 'sendMessage')).toHaveLength(1)
})
test('A5 — повторяется только закрепление', async () => {
  s.fail.set('pinChatMessage', Error('no rights'))
  await s.connect()
  expect(s.chat().publication).toBe('sent')
  await s.connect()
  expect(s.chat().publication).toBe('ready')
  expect(s.outgoing).toHaveLength(1)
})
test('A6 — режим списка, каналы и личные сообщения', async () => {
  s.allow(false)
  await s.connect()
  s.allow(true)
  for (const type of ['private', 'channel']) {
    await s.update({
      my_chat_member: { chat: { ...group, type }, new_chat_member: s.members.get(90) },
    })
  }
  expect(s.chat()).toBeUndefined()
  await s.connect()
  expect(s.chat().publication).toBe('ready')
})

test('B1 B2 — исходный запрет на фото и отзыв согласия', async () => {
  await s.connect()
  await s.click(1)
  await s.click(2)
  s.members.set(
    3,
    member(3, 'restricted', {
      can_send_messages: true,
      can_send_photos: false,
      is_member: true,
      until_date: 0,
    }),
  )
  await s.update({ message: text(5, 'пока нельзя') })
  expect(s.members.get(3)).toMatchObject({ can_send_messages: false })
  await s.click(3)
  expect(s.members.get(3)).toMatchObject({ can_send_messages: true, can_send_photos: false })
  await s.update({ message: text(6, 'можно') })
  await s.click(3, 'no')
  await s.update({ edited_message: text(6, 'после отзыва') })
  expect(s.members.get(3)).toMatchObject({ can_send_messages: false })
  expect(kinds()).toEqual(['start', 'message'])
  expect(JSON.stringify(s.exportArchive())).not.toContain('после отзыва')
})

test('B3 — не затираем изменение модератора', async () => {
  await s.connect()
  await s.update({ chat_member: { chat: group, new_chat_member: member(3) } })
  const external = member(3, 'restricted', { is_member: true, until_date: 0, can_change_info: true })
  s.members.set(3, external)
  await s.click(3)
  expect(s.members.get(3)).toBe(external)
})

test('B4 B5 — паузы и смена роли', async () => {
  await s.activate()
  await s.click(2, 'no')
  await s.update({ message: text(7, 'пауза') })
  await s.click(2)
  for (const role of ['administrator', 'member']) {
    const m = member(4, role)
    s.members.set(4, m)
    await s.update({ chat_member: { chat: group, new_chat_member: m } })
  }
  expect(kinds()).toEqual(['start', 'pause', 'resume', 'pause', 'resume'])
  expect(s.members.get(4)).toMatchObject({ can_send_messages: false })
})

test('B6 — анонимные публикации, другие боты и медиа', async () => {
  await s.activate()
  await s.update({ message: { ...text(11, 'от имени группы'), sender_chat: group } })
  await s.update({ message: { ...text(12, 'канал'), sender_chat: { id: -22, type: 'channel' } } })
  await s.update({ message: { ...text(13, ''), text: undefined, photo: [], caption: 'подпись' } })
  await s.update({ message: text(14, 'другой бот', 90) })
  expect(kinds()).toEqual(['start'])
  expect(s.db.prepare("SELECT sum(quantity) AS n FROM outbox WHERE kind='warning'").get()!.n).toBe(2)
})

test('B7 — семь пропусков, повтор Update, 429 и повторная отправка', async () => {
  await s.activate()
  await s.click(1, 'no')
  for (let n = 0; n < 7; n++) await s.update({ message: text(40 + n, 'текст') }, 40 + n)
  await s.update({ message: text(46, 'текст') }, 46)
  s.advance(2000)
  await s.engine.out.flush()
  s.advance(2000)
  s.fail.set('sendMessage', { parameters: { retry_after: 3 }, error_code: 429 })
  await s.engine.out.flush()
  s.advance(1500)
  await s.engine.out.flush()
  expect(s.outgoing.some((m) => m.text.includes('Всего пропусков — 7'))).toBe(false)
  s.advance(10000)
  await s.engine.out.flush()
  expect(s.outgoing.filter((m) => m.text.includes('Всего пропусков — 7'))).toHaveLength(1)
  expect(s.outgoing.at(-1)!.text).toContain('Анна')
})

test('B8 — нет доступа к списку администраторов', async () => {
  await s.activate()
  s.fail.set('getChatAdministrators', Error())
  await s.engine.tick(true)
  expect(s.chat().recording).toBe('paused')
  await s.update({ message: text(1, 'не записываем') })
  s.advance(5000)
  await s.engine.tick()
  expect(kinds()).toEqual(['start', 'pause', 'resume'])
})
test('B9 — кнопка от другой группы не даёт согласия', async () => {
  await s.connect()
  const cb = s.button(3)
  cb.callback_query.data = 'w1:yes:123'
  await s.update(cb)
  expect(memberFor(s.db, id, '3')?.consent).not.toBe(1)
})
test('C1 C2 E1 — правки, вложенный текст, секрет, неизвестный оригинал', async () => {
  await s.activate()
  const key = s.link()
  const nested = text(1, 'чужая цитата ' + key, 90)
  await s.update({
    message: {
      ...text(2, 'Аванс'),
      reply_to_message: nested,
      entities: [{ type: 'bold', offset: 0, length: 5 }],
    },
  })
  await s.update({ edited_message: text(2, 'Аванс изменён') })
  await s.update({ edited_message: text(2, s.outgoing[0].text) })
  await s.update({ edited_message: text(5, 'новая версия') })
  const file = JSON.stringify(s.exportArchive())
  expect(file).toContain('"redacted":true')
  expect(file).toContain('"replyToId":"1"')
  expect(file).not.toContain(key)
  expect(file).not.toContain('чужая цитата')
  const disk = readFileSync(s.path)
  expect(disk.includes(key) || disk.includes('Аванс')).toBe(false)
  expect(kinds()).toEqual(['start', 'message', 'edit', 'edit', 'edit'])
})
test('C3 C4 C6 — отказ записи, откат, рестарт, повтор, новая правка с тем же текстом', async () => {
  await s.activate()
  const u = { edited_message: text(8, 'проверка') }
  const before = s.engine.offset()
  s.db.exec("CREATE TRIGGER blocked BEFORE INSERT ON journal BEGIN SELECT RAISE(ABORT,'disk'); END")
  await expect(s.update(u, 100)).rejects.toThrow()
  expect(s.engine.offset()).toBe(before)
  s.db.exec('DROP TRIGGER blocked')
  await s.update(u, 100)
  s.restart()
  await s.engine.tick(true)
  await s.update(u, 100)
  await s.update(u, 101)
  expect(kinds()).toEqual(['start', 'edit', 'restart', 'edit'])
  expect(s.engine.offset()).toBe(102)
  s.advance(7 * 86400000)
  expect(s.engine.offset()).toBeUndefined()
  await s.update(u, 1)
  expect(s.engine.offset()).toBe(2)
})
test('C5 — ручное подтверждение не изменяет голову', async () => {
  await s.activate()
  for (let j = 0; j < 2; j++) await s.update({ message: text(40 + j, '/witness_confirm') })
  for (let j = 0; j < 3; j++) {
    s.advance(2000)
    await s.engine.out.flush()
  }
  expect(s.outgoing.at(-2)!.text).toContain('Запись / Entry № 1')
  expect(s.outgoing.at(-2)!.text.split(last(s.db, id).digest)).toHaveLength(2)
  expect(s.outgoing.at(-1)!.text).toContain('Новых записей')
  expect(s.outgoing.at(-1)!.text).toContain('No new entries to confirm.')
  expect(kinds()).toEqual(['start'])
})

test('B2 — участник вышел, вернулся и должен снова дать согласие', async () => {
  await s.activate()
  for (const role of ['left', 'member']) {
    const m = member(3, role)
    s.members.set(3, m)
    await s.update({ chat_member: { chat: group, new_chat_member: m } })
  }
  expect(memberFor(s.db, id, '3')!.consent).toBe(0)
  expect(s.members.get(3)).toMatchObject({ can_send_messages: false })
  await s.update({ message: text(12, 'после выхода') })
  expect(kinds()).toEqual(['start'])
})

test('B2 — краткосрочное ограничение не становится бессрочным при восстановлении', async () => {
  await s.connect()
  const m = member(3, 'restricted', {
    is_member: true,
    can_send_messages: true,
    until_date: s.ctx.clock() / 1000 + 26,
  })
  s.members.set(3, m)
  await s.update({ chat_member: { chat: group, new_chat_member: m } })
  await s.click(3)
  expect(s.members.get(3)).toMatchObject({ can_send_messages: false })
  s.advance(30000)
  await s.engine.tick(true)
  expect(s.members.get(3)).toMatchObject({ status: 'member' })
})

test('B8 — отозваны права админа, повторная сверка и восстановление', async () => {
  await s.activate()
  const bot = s.members.get(90)!
  const noRights = member(90, 'administrator', { can_pin_messages: false, can_restrict_members: true })
  s.members.set(90, noRights)
  await s.update({ my_chat_member: { chat: group, new_chat_member: noRights } })
  await s.update({ message: text(10, 'пропуск') })
  await s.engine.tick(true)
  s.members.set(90, bot)
  await s.engine.tick(true)
  expect(kinds()).toEqual(['start', 'pause', 'resume'])
})

test('B8 — список отключает запись и снимает только собственные ограничения', async () => {
  await s.activate()
  await s.click(3, 'no')
  expect(s.members.get(3)).toMatchObject({ can_send_messages: false })
  s.allow(false)
  await s.engine.tick(true)
  expect(s.chat().reason).toBe('policy')
  expect(s.members.get(3)).toMatchObject({ status: 'member' })
  await s.update({ message: text(10, 'отключено', 1) })
  s.allow(true)
  await s.engine.tick(true)
  expect(s.members.get(3)).toMatchObject({ can_send_messages: false })
  expect(kinds()).toEqual(['start', 'pause', 'resume'])
})

test('B9 C4 — два чата с одинаковыми ID сообщений, разные цепочки и кнопки', async () => {
  await s.activate()
  const other = { ...group, id: -100111222333 }
  await s.update({ my_chat_member: { ...promotion().my_chat_member, chat: other } })
  const h = String(other.id)
  const cb = s.button(1).callback_query
  cb.message.chat = other
  await s.update({ callback_query: cb })
  expect(memberFor(s.db, h, '1')?.consent).toBe(0)
  const setup = s.db.prepare('SELECT setup_id FROM chats WHERE chat_id=?').get(h)!.setup_id as Uint8Array
  cb.data = 'w1:yes:' + Buffer.from(setup).toString('base64url')
  for (const uid of [1, 2, 3]) {
    cb.from.id = uid
    await s.update({ callback_query: cb })
  }
  const msg = text(55, 'обсудили')
  await s.update({ message: msg })
  await s.update({ message: { ...msg, chat: other } })
  expect(last(s.db, h).seq).toBe(2)
  expect(last(s.db, id).seq).toBe(2)
  expect(last(s.db, h).digest).not.toBe(last(s.db, id).digest)
})

test('D6 — некорректный Unicode не ломает последующее чтение', async () => {
  await s.activate()
  await s.update({ message: text(9, String.fromCharCode(0xd800)) })
  await s.update({ message: text(10, 'Действительное сообщение') })
  expect(kinds()).toEqual(['start', 'message'])
})

test('A1 — при недоступности диска подключение отложено, ключ не отправлен', async () => {
  const ctx: import('../bot/context.ts').Context = s.ctx
  ctx.canInitialize = () => false
  await s.connect()
  expect(s.outgoing).toHaveLength(0)
  expect(s.chat()).toBeUndefined()
  ctx.canInitialize = () => true
  s.advance(61000)
  await s.engine.tick(true)
  expect(s.chat().publication).toBe('ready')
  expect(s.outgoing).toHaveLength(1)
})

test('Двуязычный пост содержит одну ссылку с ключом, действия кнопок не зависят от языка', async () => {
  await s.connect()
  const welcome = s.outgoing[0]
  expect(welcome.text.includes('Witness подключён.')).toBe(true)
  expect(welcome.text.includes('Witness is connected.')).toBe(true)
  expect(welcome.text.includes('Anyone with the link can read all past and future log entries.')).toBe(true)
  expect(welcome.text.split('#' + s.link()).length).toBe(2)
  expect(welcome.markup?.inline_keyboard).toEqual([
    [{ text: 'Согласен / I agree', callback_data: s.button(1).callback_query.data }],
    [{ text: 'Отозвать согласие / Withdraw consent', callback_data: s.button(1, 'no').callback_query.data }],
  ])
  await s.click(1)
  await s.click(1, 'no')
  await s.click(1, 'info')
  await s.click(1, 'other')
  expect(s.answers).toEqual([
    'Согласие принято / Consent recorded',
    'Согласие отозвано / Consent withdrawn',
    'Условия появятся в группе / Terms will be posted in the group',
    'Кнопка недоступна / Button unavailable',
  ])
  await s.update({ message: text(10, 'пропуск') })
  for (let i = 0; i < 2; i++) {
    s.advance(2000)
    await s.engine.out.flush()
  }
  expect(s.outgoing.slice(1).some((m) => m.text.includes(s.link()))).toBe(false)
  const warning = s.outgoing.at(-1)!
  expect(warning.text).toContain('Пропущено одно сообщение или правка.')
  expect(warning.text).toContain('Message or edit not recorded.')
  expect(warning.markup?.inline_keyboard).toEqual([
    [{ text: 'Показать условия / View terms', callback_data: s.button(1, 'info').callback_query.data }],
  ])
})

test('Длинный список согласий делится на части без повторения имён и превышения лимита Telegram', async () => {
  s.ctx.policyURL = s.ctx.policyURL.padEnd(500, 'x')
  const ids = Array.from({ length: 64 }, (_, n) => 1000000000000000 + n)
  for (const uid of ids) {
    s.members.set(
      uid,
      member(uid, 'administrator', { user: { id: uid, first_name: 'Я'.repeat(40), is_bot: false } }),
    )
  }
  await s.connect()
  for (let i = 0; i < 3; i++) {
    s.advance(2000)
    await s.engine.out.flush()
  }
  expect(s.outgoing).toHaveLength(4)
  for (const post of s.outgoing) expect(post.text.length).toBeLessThanOrEqual(4096)
  const panels = s.outgoing
    .slice(1)
    .map((post) => post.text)
    .join('\n')
  expect(panels).toContain('Ждём согласия / Waiting for consent')
  for (const uid of ids) expect(panels.split('(' + uid + ')')).toHaveLength(2)
})

test('Если доставка ссылки не подтверждена, бот поясняет оба варианта на двух языках без секрета', async () => {
  s.fail.set('sendMessage', new Error('timeout'))
  await s.connect()
  s.advance(2000)
  await s.engine.tick(true)
  expect(s.outgoing).toHaveLength(1)
  expect(s.outgoing[0].text).toContain('Запись отключена.')
  expect(s.outgoing[0].text).toContain('Recording is off.')
  expect(s.outgoing[0].text).not.toContain('/c/')
})
