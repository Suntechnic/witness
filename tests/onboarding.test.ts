import { beforeAll, beforeEach, afterEach, test, expect } from 'vitest'
import { ready } from '../shared/protocol.ts'
import { migrate } from '../shared/store.ts'
import { downgradeToV2, basic, group, id, member, setup, text } from './group.ts'
import { chatFor } from '../bot/context.ts'

const added = (chat = group, current = member(90), previous = member(90, 'left')) => ({
  my_chat_member: { chat, old_chat_member: previous, new_chat_member: current },
})
let s: ReturnType<typeof setup>
beforeAll(async () => {
  await ready
})
beforeEach(() => {
  s = setup()
})
afterEach(() => s.dispose())

test.each([basic, group])('Подсказка в $type один раз, без журнала и ограничений', async (chat) => {
  s.members.set(90, member(90))
  await s.update(added(chat), 41)
  s.advance(2000)
  await s.update(added(chat), 41)
  await s.update({ message: { ...text(1, 'Текст'), chat } })
  await s.update(added(chat, member(90), member(90)))
  expect(s.calls).toEqual(['getChatMember', 'sendMessage'])
  const hint = s.outgoing[0]
  expect(hint.chat_id).toBe(String(chat.id))
  expect(hint.text).toContain('«Администраторы» → «Добавить администратора» → @test_witness_bot')
  expect(hint.text).toContain('«Закрепление сообщений»')
  expect(hint.text.includes('«Блокировка пользователей»')).toBe(chat.type === 'supergroup')
  expect(hint.text).toContain('“Administrators” → “Add Admin” → @test_witness_bot')
  expect(hint.text).toContain('“Pin Messages”')
  expect(hint.text.includes('“Ban Users”')).toBe(chat.type === 'supergroup')
  expect(hint.text).not.toContain('https://')
  expect(s.db.prepare('SELECT * FROM chats').all()).toEqual([])
  expect(s.db.prepare('SELECT * FROM journal').all()).toEqual([])
})

test.each([
  ['can_pin_messages', 'Блокировка пользователей', 'Закрепление сообщений'],
  ['can_restrict_members', 'Закрепление сообщений', 'Блокировка пользователей'],
])('Администратор с правом %s получает только недостающий шаг', async (right, needed, present) => {
  const full = s.members.get(90)!
  const partial = member(90, 'administrator', { [right]: true })
  s.members.set(90, partial)
  await s.update(added(group, partial))
  expect(s.outgoing[0].text).toContain(needed)
  expect(s.outgoing[0].text).not.toContain(present)
  expect(s.outgoing[0].text).not.toContain('Добавить администратора')
  expect(s.chat()).toBeUndefined()
  s.advance(2000)
  s.members.set(90, full)
  await s.connect()
  expect(s.chat().publication).toBe('ready')
  expect(s.chat().recording).toBe('waiting')
})

test('Нет подсказок в ЛС, каналах, посторонних группах и при удалении бота', async () => {
  for (const type of ['private', 'channel']) await s.update(added({ ...group, type }))
  await s.update(added(group, member(90, 'left'), member(90)))
  await s.update(added(group, member(90, 'restricted', { is_member: true, can_send_messages: false })))
  s.allow(false)
  await s.update(added(basic))
  await s.update(added(group))
  await s.update({ message: { chat: group, migrate_from_chat_id: basic.id } })
  expect(s.calls).toEqual([])
  expect(s.db.prepare('SELECT * FROM group_upgrades').all()).toEqual([])
})

test('Запрет писать не останавливает опрос и последующее подключение', async () => {
  const full = s.members.get(90)!
  s.members.set(90, member(90))
  s.fail.set('sendMessage', { error_code: 403 })
  await s.update(added(group))
  expect(s.engine.offset()).toBe(2)
  s.advance(2000)
  s.members.set(90, full)
  await s.connect()
  expect(s.chat().publication).toBe('ready')
})

test('За время простоя права уже выдали, в супергруппе сразу публикуется только ссылка', async () => {
  await s.update(added(group))
  await s.connect()
  expect(s.outgoing).toHaveLength(1)
  expect(s.chat().publication).toBe('ready')
})

test('Обычной группе достаточно права закрепления, смена типа не нужна', async () => {
  s.members.set(90, member(90, 'administrator', { can_pin_messages: true, can_restrict_members: false }))
  await s.update(added(basic))
  await s.update(added(basic, s.members.get(90)!, member(90)))
  expect(s.outgoing).toHaveLength(1)
  expect(s.outgoing[0].text.includes('Писать можно без согласия')).toBe(true)
  expect(chatFor(s.db, String(basic.id))).toMatchObject({ chat_type: 'group', recording: 'active' })
  expect(s.chat()).toBeUndefined()
})

test('Смена ID по служебному сообщению сохраняет разрешение только этой группы', async () => {
  s.ctx.allows = (chat) => chat === String(basic.id)
  await s.update(added(basic))
  await s.update({ message: { chat: group, migrate_from_chat_id: basic.id, forward_origin: {} } })
  await s.connect()
  expect(s.chat()).toBeUndefined()
  await s.update({ message: { chat: basic, migrate_to_chat_id: group.id } })
  await s.update({ message: { chat: group, migrate_from_chat_id: basic.id } })
  await s.connect()
  expect(s.chat().publication).toBe('ready')
  expect(s.calls.filter((c) => c === 'pinChatMessage')).toHaveLength(1)
  expect(s.outgoing.filter((m) => m.text.includes('/c/'))).toHaveLength(1)
  s.restart()
  await s.click(1)
  await s.click(2)
  expect(s.chat().recording).toBe('active')
  s.ctx.allows = () => false
  await s.engine.tick(true)
  expect(s.chat().reason).toBe('policy')
})

test('Обновление существующей базы v1 сохраняет журнал и принимает новый ID', async () => {
  await s.activate()
  const key = s.chat().box_pk
  downgradeToV2(s.db)
  s.db.exec('DROP TABLE group_upgrades; ALTER TABLE chats DROP COLUMN chat_type; PRAGMA user_version=1')
  migrate(s.path)
  migrate(s.path)
  expect(s.chat().box_pk).toEqual(key)
  expect(s.chat().chat_type).toBe('supergroup')
  expect(s.db.prepare('SELECT * FROM group_upgrades').all()).toEqual([])
  expect(s.exportArchive().through).toBe(1)
  expect(s.chat().chat_id).toBe(id)
})
