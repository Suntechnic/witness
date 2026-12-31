import type { DatabaseSync } from 'node:sqlite'
import { Api } from 'grammy'
import type { InlineKeyboardMarkup, Update } from 'grammy/types'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Engine } from '../bot/engine.ts'
import { chatFor } from '../bot/context.ts'
import { decode, derive, encode } from '../shared/protocol.ts'
import { last, migrate, openDB, read } from '../shared/store.ts'
import { Reader } from '../web/client/reader.ts'

export const id = '-1001234567890'
export const group = { id: Number(id), type: 'supergroup', title: 'Тест' }
export const basic = { ...group, type: 'group', id: -321 }
export const user = (uid: number) => ({
  id: uid,
  is_bot: uid === 90,
  first_name: ['', 'Анна', 'Борис', 'Вера'][uid] || 'Участник',
})
const me = { ...user(90), username: 'test_witness_bot' }
export const member = (uid: number, status = 'member', extra: object = {}) => ({
  status,
  user: user(uid),
  ...extra,
})
const bot = () => member(90, 'administrator', { can_pin_messages: true, can_restrict_members: true })
export const promotion = () => ({ my_chat_member: { chat: group, new_chat_member: bot() } })
const permissions = {
  can_send_messages: true,
  can_send_photos: true,
  can_send_documents: true,
  can_invite_users: true,
  can_react_to_messages: true,
}
export const text = (message_id: number, body: string, uid = 3) => ({
  message_id,
  chat: group,
  from: user(uid),
  text: body,
  date: 1800000000,
})
export const origin = 'https://witness.example'

export function setup(existingPath?: string, initial = group) {
  const id = String(initial.id)
  let live = initial
  const tmp = existingPath ? undefined : mkdtempSync(join(tmpdir(), 'witness-vitest-'))
  const path = existingPath ?? join(tmp!, 'test.sqlite')
  if (tmp) migrate(path)
  const db = openDB(path, false)
  const api = new Api('123456:fake')
  const outgoing: { text: string; chat_id: string; markup?: InlineKeyboardMarkup }[] = []
  const answers: string[] = []
  const calls: string[] = []
  const addresses: string[] = []
  const members = new Map<number, ReturnType<typeof member>>([
    [1, member(1, 'creator')],
    [2, member(2, 'administrator')],
    [3, member(3)],
    [90, bot()],
  ])
  const pages: Update[][] = []
  const offsets: unknown[] = []
  const delay = new Map<string, Promise<void>>()
  const fail = new Map<string, unknown>()
  let time = 1800000000000
  let allowed = true
  let n = 1
  api.config.use(async (_prev, method, payload) => {
    calls.push(method)
    const p = payload as Record<string, unknown>
    if ('chat_id' in p) addresses.push(String(p.chat_id))
    if (method === 'getUpdates') offsets.push(p.offset)
    if (delay.has(method)) {
      const hold = delay.get(method)!
      delay.delete(method)
      await hold
    }
    if (fail.has(method)) {
      const error = fail.get(method)
      fail.delete(method)
      throw error
    }
    const result = (() => {
      switch (method) {
        case 'getUpdates':
          return pages.shift() ?? []
        case 'getChatAdministrators':
          return [...members.values()].filter((m) => ['administrator', 'creator'].includes(m.status))
        case 'getChat':
          return { ...live, permissions }
        case 'getChatMember':
          return members.get(Number(p.user_id)) ?? member(Number(p.user_id))
        case 'restrictChatMember': {
          const uid = Number(p.user_id)
          const settings = p.permissions as Record<string, boolean>
          members.set(
            uid,
            Object.values(settings).every(Boolean)
              ? member(uid)
              : member(uid, 'restricted', { ...settings, is_member: true, until_date: p.until_date ?? 0 }),
          )
          return true
        }
        case 'sendMessage':
          outgoing.push({
            text: String(p.text),
            chat_id: String(p.chat_id),
            markup: p.reply_markup as InlineKeyboardMarkup | undefined,
          })
          return text(101 + outgoing.length, String(p.text), 90)
        case 'answerCallbackQuery':
          answers.push(String(p.text))
          return true
        case 'pinChatMessage':
          return true
        default:
          throw new Error('Вызов за пределами имитатора')
      }
    })()
    return { ok: true, result } as never
  })
  const ctx = {
    api,
    db,
    origin,
    me,
    clock: () => time,
    policyURL: origin + '/privacy',
    allows: (_chat: string) => allowed,
    initialChats: [] as string[],
  }
  let engine = new Engine(ctx)
  const update = (body: object, uid?: number) => engine.process({ update_id: uid ?? n++, ...body } as Update)
  const link = () => outgoing[0].text.split('#')[1].split('\n')[0]
  const chat = () => chatFor(db, id)!
  const button = (uid: number, action = 'yes') => ({
    callback_query: {
      id: 'test',
      from: user(uid),
      data: 'w1:' + action + ':' + encode(chat().setup_id),
      message: { ...text(102, '', 90), chat: live },
    },
  })
  const click = (uid: number, action = 'yes') => update(button(uid, action))
  const connect = () => update({ my_chat_member: { chat: live, new_chat_member: members.get(90) } })
  const activate = async () => {
    await connect()
    await click(1)
    await click(2)
    await click(3)
  }
  const keys = () => derive(decode(link(), 32))
  const exportArchive = () => {
    const h = last(db, id)
    return new Reader(id, keys()).accept({
      chatId: id,
      after: 0,
      through: h.seq,
      head: h.digest,
      rows: read(db, id, 0, h.seq, 100),
      more: false,
    })!
  }
  return {
    db,
    api,
    ctx,
    path,
    members,
    fail,
    delay,
    offsets,
    page: (...updates: object[]) => pages.push(updates as Update[]),
    chat,
    link,
    calls,
    addresses,
    move: (chat: typeof group) => {
      live = chat
    },
    outgoing,
    answers,
    connect,
    button,
    keys,
    click,
    activate,
    update,
    exportArchive,
    get engine() {
      return engine
    },
    advance: (ms: number) => {
      time += ms
    },
    allow: (b: boolean) => {
      allowed = b
    },
    restart: () => {
      engine = new Engine(ctx)
    },
    dispose() {
      db.close()
      if (tmp) rmSync(tmp, { recursive: true, force: true })
    },
  }
}

// Отменяем только служебные дополнения v3 для проверок миграции на реальном журнале.
export function downgradeToV2(db: DatabaseSync) {
  db.exec(`DROP INDEX due_check;
    DROP INDEX due_member;
    DROP INDEX due_connection;
    ALTER TABLE chats DROP COLUMN next_check;
    ALTER TABLE chats DROP COLUMN failures;
    ALTER TABLE chats DROP COLUMN paused_at;
    ALTER TABLE participants DROP COLUMN retry_at;
    ALTER TABLE polling DROP COLUMN live_at;
    ALTER TABLE outbox DROP COLUMN paused_at;
    ALTER TABLE outbox DROP COLUMN resumed_at;
    PRAGMA user_version=2`)
}
