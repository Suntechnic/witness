import { afterEach, beforeAll, beforeEach, expect, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { chatFor, memberFor } from '../bot/context.ts'
import { ready } from '../shared/protocol.ts'
import { last, migrate } from '../shared/store.ts'
import { downgradeToV2, basic, group, id, member, setup, text, user } from './group.ts'

const original = String(basic.id)
const message = (n: number, body: string, uid = 3) => ({ ...text(n, body, uid), chat: basic })
const from = { message: { chat: group, migrate_from_chat_id: basic.id } }
const to = { message: { chat: basic, migrate_to_chat_id: group.id } }
let s: ReturnType<typeof setup>
beforeAll(async () => {
  await ready
})
beforeEach(() => {
  s = setup(undefined, basic)
  s.ctx.allows = (address) => address === original
})
afterEach(() => s.dispose())
const kinds = () => s.exportArchive().records.map((x) => x.record.kind)
async function flush() {
  s.advance(2000)
  await s.engine.out.flush()
}

test('Обычная группа подключается при старте по списку, без повторного назначения', async () => {
  s.ctx.initialChats = [original, '-432']
  s.members.set(90, member(90, 'administrator', { can_pin_messages: true }))
  s.restart()
  await s.engine.tick(true)
  expect(s.chat()).toMatchObject({ publication: 'ready', recording: 'active', chat_type: 'group' })
  expect(s.addresses.every((a) => a === original)).toBe(true)
  expect(s.calls).not.toContain('getChatAdministrators')
  expect(s.calls).not.toContain('restrictChatMember')
  expect(s.outgoing.length).toBe(1)
  expect(s.outgoing[0].text.includes('/c/' + original + '#')).toBe(true)
  const key = s.link()
  s.restart()
  await s.engine.tick(true)
  await s.connect()
  expect(s.outgoing.filter((m) => m.text.includes(key)).length).toBe(1)
  expect(s.calls.filter((x) => x === 'pinChatMessage')).toHaveLength(1)
  expect(kinds()).toEqual(['start', 'restart'])
})

test('Обычная группа подключается после временного сбоя getChat, канал игнорируется', async () => {
  s.ctx.initialChats = [original]
  s.fail.set('getChat', new Error())
  s.restart()
  await s.engine.tick(true)
  expect(s.chat()).toBeUndefined()
  s.advance(61000)
  s.move({ ...basic, type: 'channel' })
  await s.engine.tick(true)
  expect(s.chat()).toBeUndefined()
  s.move(basic)
  s.restart()
  await s.engine.tick(true)
  expect(s.chat().publication).toBe('ready')
})

test('Отдельное согласие, правки и отзыв. Пропуски анонимны и считаются один раз', async () => {
  await s.connect()
  const unseen = {
    ...message(912345, 'закрытый текст', 345678),
    from: { ...user(345678), first_name: 'СкрытыйАвтор', username: 'hidden_user' },
  }
  await s.update({ message: unseen }, 77)
  await s.update({ message: unseen }, 77)
  await s.update({ edited_message: { ...unseen, text: 'закрытая правка' } })
  await s.update({ message: { ...message(20, 'от канала'), sender_chat: group } })
  await s.update({ message: message(21, 'от бота', 90) })
  await s.update({ message: { chat: basic, photo: [], caption: 'подпись', from: user(3) } })
  await s.click(3)
  await s.update({ message: message(22, 'открытый текст') })
  await s.update({ edited_message: message(22, 'открытая правка') })
  await s.click(3, 'no')
  await s.update({ edited_message: message(22, 'после отзыва') })
  await s.click(1)
  await s.click(1, 'no')
  expect(s.chat().recording).toBe('active')
  expect(kinds()).toEqual(['start', 'skipped', 'skipped', 'skipped', 'skipped', 'message', 'edit', 'skipped'])
  const archive = s.exportArchive()
  expect(
    archive.records.filter(({ record }) => record.kind === 'skipped').map(({ record }) => record.data),
  ).toEqual(['consent', 'consent', 'author', 'consent', 'consent'].map((reason) => ({ reason })))
  await flush()
  await flush()
  await flush()
  const display = JSON.stringify([archive, s.outgoing.slice(1)])
  for (const marker of [
    '345678',
    '912345',
    'СкрытыйАвтор',
    'hidden_user',
    'закрыт',
    'от канала',
    'от бота',
    'подпись',
    'после отзыва',
  ]) {
    expect(display.includes(marker)).toBe(false)
  }
  expect(display).toContain('Всего пропусков — 4')
  expect(display).toContain('Total skipped messages and edits — 4')
  expect(display).toContain('The author had not consented.')
  expect(display).toContain('Запись включена.')
  expect(display).toContain('Recording is on.')
  expect(display).not.toContain('Ждём согласия')
  expect(s.calls).not.toContain('restrictChatMember')
  expect(readFileSync(s.path).includes('закрытый текст')).toBe(false)
})

test('При сбое квитанции пропуск и предупреждение откатываются вместе', async () => {
  await s.connect()
  s.db.exec("CREATE TRIGGER blocked BEFORE INSERT ON receipts BEGIN SELECT RAISE(ABORT,'disk'); END")
  const input = { message: message(9, 'не сохранять') }
  await expect(s.update(input, 100)).rejects.toThrow()
  expect(kinds()).toEqual(['start'])
  expect(s.db.prepare("SELECT 1 FROM outbox WHERE kind='warning'").get()).toBeUndefined()
  s.db.exec('DROP TRIGGER blocked')
  await s.update(input, 100)
  await s.update(input, 100)
  expect(kinds()).toEqual(['start', 'skipped'])
  expect(s.db.prepare("SELECT quantity FROM outbox WHERE kind='warning'").get()?.quantity).toBe(1)
})

test('Уход, отзыв и потеря прав. При паузе не пишем текст, после возврата участник соглашается заново', async () => {
  await s.connect()
  await s.click(3)
  await s.update({ chat_member: { chat: basic, new_chat_member: member(3, 'left') } })
  await s.update({ chat_member: { chat: basic, new_chat_member: member(3) } })
  await s.update({ message: message(1, 'после возвращения') })
  await s.click(3)
  const admin = s.members.get(90)!
  s.members.set(90, member(90))
  await s.connect()
  await s.update({ message: message(2, 'во время паузы') })
  s.members.set(90, admin)
  await s.engine.tick(true)
  await s.update({ message: message(3, 'после паузы') })
  expect(kinds()).toEqual(['start', 'skipped', 'pause', 'resume', 'message'])
  expect(s.calls).not.toContain('restrictChatMember')
})

test.each(['from', 'to', 'api'])(
  'Переход по %s сохраняет адрес журнала, ключи, согласия и очередь, меняет адрес Telegram',
  async (first) => {
    await s.connect()
    await s.click(1)
    await s.click(3)
    await s.update({ message: message(41, 'до перехода') })
    await s.update({ message: message(42, 'скрыто', 4) })
    await s.update({ message: message(43, '/witness_confirm') })
    const point = last(s.db, original)
    const old = s.chat()
    const oldButton = s.button(3, 'no')
    const oldRows = s.exportArchive().records
    const key = s.link()
    s.move(group)
    s.addresses.length = 0
    if (first === 'api') {
      s.fail.set('getChatMember', { error_code: 400, parameters: { migrate_to_chat_id: group.id } })
      await s.engine.tick(true)
      expect(s.addresses.shift()).toBe(original)
    } else await s.update(first === 'from' ? from : to)
    expect(s.chat()).toMatchObject({
      telegram_id: id,
      chat_type: 'supergroup',
      recording: 'paused',
      reason: 'consent',
    })
    expect(s.members.get(4)).toMatchObject({ can_send_messages: false })
    expect(s.members.get(3)?.status).toBe('member')
    expect(memberFor(s.db, original, '3')?.consent).toBe(1)
    await s.update(to)
    await s.update(from)
    await s.update(oldButton)
    await s.update({ message: message(44, 'запоздавшее') })
    await s.update({ message: text(40, 'на паузе') })
    await s.click(2)
    await s.update({ message: text(41, 'после перехода') })
    await s.update({ edited_message: text(41, 'после правки') })
    expect(kinds()).toEqual(['start', 'message', 'skipped', 'upgrade', 'pause', 'resume', 'message', 'edit'])
    expect(s.exportArchive().records.slice(0, oldRows.length)).toEqual(oldRows)
    expect(s.chat()).toMatchObject({
      chat_id: original,
      box_pk: old.box_pk,
      sign_pk: old.sign_pk,
      setup_id: old.setup_id,
    })
    expect(chatFor(s.db, id)).toBeUndefined()
    for (let n = 0; n < 6; n++) await flush()
    expect(s.outgoing.some((x) => x.chat_id === id && x.text.includes(point.digest))).toBe(true)
    expect(s.outgoing.some((x) => x.chat_id === id && x.text.includes('прежняя ссылка'))).toBe(true)
    expect(s.chat().confirmed_seq).toBe(point.seq)
    s.ctx.initialChats = [original, id]
    s.ctx.allows = (a) => a === id
    s.restart()
    await s.engine.tick(true)
    await s.connect()
    await s.click(3, 'no')
    expect(s.members.get(3)).toMatchObject({ can_send_messages: false })
    await s.click(3)
    expect(s.members.get(3)?.status).toBe('member')
    expect(s.addresses.every((a) => a === id)).toBe(true)
    expect(s.outgoing.filter((x) => x.text.includes('/c/')).length).toBe(1)
    expect(s.link() === key).toBe(true)
    expect(s.calls.filter((x) => x === 'pinChatMessage')).toHaveLength(1)
    expect(s.chat().recording).toBe('active')
    s.ctx.allows = () => false
    await s.engine.tick(true)
    expect(s.chat().reason).toBe('policy')
  },
)

test('Переход без права ограничения ставит на паузу, после выдачи права повторных согласий не нужно', async () => {
  await s.activate()
  const admin = s.members.get(90)!
  s.members.set(90, member(90, 'administrator', { can_pin_messages: true }))
  s.move(group)
  await s.update(to)
  expect(s.chat().reason).toBe('rights')
  await flush()
  expect(s.outgoing.at(-1)?.text).toContain('Блокировка пользователей')
  s.members.set(90, admin)
  await s.connect()
  expect(kinds()).toEqual(['start', 'upgrade', 'pause', 'resume'])
})

test('Публичный режим, пересылки и противоречивые адреса не меняют исходное подключение', async () => {
  s.ctx.allows = () => true
  await s.activate()
  await s.update({ message: { ...from.message, forward_origin: {} } })
  expect(s.chat().chat_type).toBe('group')
  s.move(group)
  await s.connect()
  expect(chatFor(s.db, id)).toBeUndefined()
  await s.update(from)
  s.advance(10000)
  await s.engine.tick()
  expect(s.outgoing.filter((x) => x.text.includes('/c/')).length).toBe(1)
  await s.update({ message: { chat: basic, migrate_to_chat_id: -456 } })
  await s.update({ message: { chat: group, migrate_from_chat_id: -555 } })
  await s.update({ message: text(7, 'проверка') })
  expect(kinds()).toEqual(['start', 'upgrade', 'message'])
  expect(s.db.prepare('SELECT * FROM group_upgrades').all()).toEqual([
    { group_id: original, supergroup_id: id },
  ])
})

test('Существующая база v1 со связью до первого подключения сохраняет ссылку с ID супергруппы', async () => {
  await s.update(from)
  s.move(group)
  const vote = (uid: number) =>
    s.update({
      callback_query: {
        id: 'test',
        from: user(uid),
        message: text(102, '', 90),
        data: 'w1:yes:' + Buffer.from(chatFor(s.db, id)!.setup_id).toString('base64url'),
      },
    })
  await vote(1)
  await vote(2)
  const old = chatFor(s.db, id)!
  downgradeToV2(s.db)
  s.db.exec('ALTER TABLE chats DROP COLUMN chat_type; PRAGMA user_version=1')
  migrate(s.path)
  s.ctx.initialChats = [original]
  s.restart()
  await s.engine.tick(true)
  expect(s.chat()).toBeUndefined()
  expect(chatFor(s.db, id)).toMatchObject({ box_pk: old.box_pk, recording: 'active' })
  expect(s.outgoing.filter((m) => m.text.includes('/c/')).length).toBe(1)
})

test('Служебное сообщение о выходе в обычной группе сбрасывает согласие', async () => {
  await s.activate()
  await s.update({ message: { chat: basic, left_chat_member: user(3) } })
  await s.update({ message: { chat: basic, new_chat_members: [user(3)] } })
  await s.update({ message: message(4, 'новый вход') })
  expect(kinds()).toEqual(['start', 'skipped'])
  expect(s.calls).not.toContain('restrictChatMember')
})

test('Утраченное уведомление при первичном подключении по списку восстанавливается из getChat', async () => {
  s.ctx.initialChats = [original]
  s.fail.set('getChat', { error_code: 400, parameters: { migrate_to_chat_id: group.id } })
  s.move(group)
  s.restart()
  await s.engine.tick(true)
  expect(s.chat()).toBeUndefined()
  expect(chatFor(s.db, id)).toMatchObject({
    publication: 'ready',
    chat_type: 'supergroup',
    recording: 'waiting',
  })
  expect(s.outgoing[0].chat_id).toBe(id)
  expect(s.db.prepare('SELECT * FROM pending_chats').all()).toEqual([])
})

test('Несвязанная супергруппа в публичном режиме подключается после ожидания служебного события', async () => {
  await s.connect()
  s.ctx.allows = () => true
  s.move(group)
  await s.connect()
  s.advance(6000)
  await s.engine.tick()
  expect(s.chat().chat_type).toBe('group')
  expect(chatFor(s.db, id)).toMatchObject({ publication: 'ready', recording: 'waiting' })
  expect(s.outgoing.filter((x) => x.text.includes('/c/')).length).toBe(2)
})

test('Прерванное закрепление при переходе не закрепляет чужое сообщение по старому номеру', async () => {
  s.fail.set('pinChatMessage', Error('timeout'))
  await s.connect()
  expect(s.chat().publication).toBe('sent')
  const key = s.link()
  s.move(group)
  await s.update(from)
  await s.engine.tick(true)
  expect(s.chat().publication).toBe('uncertain')
  expect(s.calls.filter((m) => m === 'pinChatMessage')).toHaveLength(1)
  await s.click(3)
  expect(s.chat().publication).toBe('uncertain')
  const cb = s.button(1)
  cb.callback_query.message.message_id = 900
  await s.update(cb)
  expect(s.chat()).toMatchObject({ publication: 'ready', start_msg_id: 900 })
  expect(s.outgoing.filter((m) => m.text.includes(key)).length).toBe(1)
})

test('Рекомендация и ссылка на инструкцию есть только в приветствии и условиях обычной группы', async () => {
  s.ctx.origin = 'https://test.example.org'
  const link = s.ctx.origin + '/supergroup'
  await s.activate()
  await s.click(3, 'info')
  await flush()
  expect(s.outgoing.length).toBe(2)
  for (const post of s.outgoing) {
    expect(post.text.includes('\n\nРекомендуем использовать супергруппу.')).toBe(true)
    expect(post.text.includes('You can post without consent.')).toBe(true)
    expect(post.text.includes('We recommend upgrading to a supergroup.')).toBe(true)
    expect(post.text.split(link).length).toBe(2)
    expect(post.text.split(s.ctx.policyURL).length).toBe(2)
    expect(post.text.includes('Включать темы')).toBe(false)
  }
  expect(s.outgoing[1].text.includes('/c/')).toBe(false)
  s.move(group)
  await s.update(to)
  await flush()
  expect(s.outgoing.at(-1)?.chat_id).toBe(id)
  expect(s.outgoing.at(-1)?.text).not.toContain(link)
  expect(s.outgoing.at(-1)?.text).not.toContain('Рекомендуем')
  expect(s.outgoing.at(-1)?.text).toContain('The original link and existing consents remain valid')
})

test('Переход и квитанция сохраняются вместе, повтор после отказа создаёт ровно одну границу', async () => {
  await s.activate()
  s.move(group)
  const offset = s.engine.offset()
  s.db.exec("CREATE TRIGGER blocked BEFORE INSERT ON receipts BEGIN SELECT RAISE(ABORT,'disk'); END")
  await expect(s.update(to, 50)).rejects.toThrow('disk')
  expect(s.chat().chat_type).toBe('group')
  expect(kinds()).toEqual(['start'])
  expect(s.engine.offset()).toBe(offset)
  expect(s.db.prepare('SELECT * FROM group_upgrades').all()).toHaveLength(0)
  s.db.exec('DROP TRIGGER blocked')
  await s.update(to, 50)
  await s.update(to, 50)
  expect(kinds()).toEqual(['start', 'upgrade'])
  expect(s.engine.offset()).toBe(51)
})
