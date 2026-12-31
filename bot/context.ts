import type { Api } from 'grammy'
import type { ChatMember, User } from 'grammy/types'
import type { DatabaseSync } from 'node:sqlite'
import { get } from '../shared/store.ts'
import type { Reason } from '../shared/protocol.ts'

export interface Context {
  metrics?: import('./metrics.ts').Metrics
  db: DatabaseSync
  api: Pick<
    Api,
    | 'sendMessage'
    | 'pinChatMessage'
    | 'getChat'
    | 'getChatAdministrators'
    | 'getChatMember'
    | 'restrictChatMember'
    | 'answerCallbackQuery'
  >
  me: Pick<User, 'id' | 'username'>
  origin: string
  policyURL: string
  allows: (id: string) => boolean
  initialChats?: string[]
  clock: () => number
  canInitialize?: () => boolean
}

export type GroupType = 'group' | 'supergroup'
export type Chat = {
  chat_id: string
  chat_type: GroupType
  telegram_id: string
  setup_id: Uint8Array
  box_pk: Uint8Array
  sign_pk: Uint8Array
  publication: 'sending' | 'sent' | 'uncertain' | 'ready'
  start_msg_id: number | null
  recording: 'waiting' | 'active' | 'paused'
  reason: Reason | null
  last_run: string | null
  next_check: number
  failures: number
  paused_at: number | null
  checked_at: number | null
  confirmed_seq: number
}
export type Member = {
  chat_id: string
  user_id: string
  role: 'owner' | 'admin' | 'member' | 'left'
  consent: number
  prior_mask: string | null
  prior_until: number | null
  bot_mask: string | null
  reconcile: number
}

export function chatFor(db: DatabaseSync, id: string) {
  return get<Chat>(
    db,
    `SELECT c.*, coalesce(u.supergroup_id,c.chat_id) AS telegram_id
    FROM chats c LEFT JOIN group_upgrades u ON u.group_id=c.chat_id WHERE c.chat_id=?`,
    id,
  )
}
export function memberFor(db: DatabaseSync, id: string, uid: string) {
  return get<Member>(db, 'SELECT * FROM participants WHERE chat_id=? AND user_id=?', id, uid)
}
export function roleOf(m: ChatMember): Member['role'] {
  if (m.status === 'administrator') return 'admin'
  if (m.status === 'creator') return 'owner'
  if (m.status === 'member' || (m.status === 'restricted' && m.is_member)) return 'member'
  return 'left'
}
export function failure(m: ChatMember, type: GroupType): Reason | null {
  if (roleOf(m) === 'left') return 'absent'
  return m.status === 'administrator' && m.can_pin_messages && (type === 'group' || m.can_restrict_members)
    ? null
    : 'rights'
}
export function role(ctx: Context, id: string, uid: string, next: Member['role']) {
  const { db } = ctx
  const p = memberFor(db, id, uid)
  if (p?.role === next) return
  const consent = next === 'left' ? 0 : (p?.consent ?? 0)
  db.prepare(
    'INSERT INTO participants(chat_id,user_id,role,consent,changed_at,reconcile) VALUES(?,?,?,?,?,?) ON CONFLICT(chat_id,user_id) DO UPDATE SET role=excluded.role,consent=excluded.consent,changed_at=excluded.changed_at,reconcile=excluded.reconcile,retry_at=0,prior_mask=NULL,prior_until=NULL,bot_mask=NULL',
  ).run(id, uid, next, consent, ctx.clock(), Number(next === 'member'))
}
export function retrySeconds(error: unknown) {
  const delay = Number((error as { parameters?: { retry_after?: number } })?.parameters?.retry_after)
  return delay > 0 && Number.isSafeInteger(delay) ? delay : 0
}
