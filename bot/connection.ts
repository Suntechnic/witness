import type { CallbackQuery, ChatMember } from 'grammy/types'
import sodium from 'libsodium-wrappers-sumo'
import { derive, encode, forget, type JournalEvent, type Reason } from '../shared/protocol.ts'
import { all, last, transaction } from '../shared/store.ts'
import {
  chatFor,
  failure,
  retrySeconds,
  role,
  roleOf,
  type Chat,
  type Context,
  type GroupType,
  type Member,
} from './context.ts'
import { append, redact } from './journal.ts'
import { allowed, guide, journalId, migratedTo } from './onboarding.ts'
import { welcome } from './messages.ts'
import { Outbox, panel, status } from './outbox.ts'

export type Snapshot = { reason: Reason | null; admins?: ChatMember[]; migratedTo?: string }
export type Decision = { user: string; role: Member['role']; action: 'yes' | 'no' | 'info' }

export async function inspect(ctx: Context, id: string, type: GroupType): Promise<Snapshot> {
  if (!allowed(ctx, id)) return { reason: 'policy' }
  try {
    const me = await ctx.api.getChatMember(id, ctx.me.id)
    const reason = failure(me, type)
    if (reason || type === 'group') return { reason }
    const admins = (await ctx.api.getChatAdministrators(id)).filter((a) => !a.user.is_bot)
    if (!admins.some((a) => a.status === 'creator')) return { reason: 'unknown' }
    return { reason: null, admins }
  } catch (error) {
    return { reason: 'unknown', migratedTo: migratedTo(error) }
  }
}

export function transition(ctx: Context, chat: Chat, reason: Reason | null) {
  const { db } = ctx
  const id = chat.chat_id
  if (chat.publication !== 'ready') return
  const now = ctx.clock()
  const next = reason === null ? 'active' : chat.recording === 'waiting' ? 'waiting' : 'paused'
  if (next !== chat.recording) {
    const event: JournalEvent = reason
      ? { kind: 'pause' as const, data: { reason } }
      : { kind: chat.recording === 'waiting' ? ('start' as const) : ('resume' as const), data: {} }
    append(db, chat, last(db, id), event, now)
    if (chat.chat_type === 'supergroup' || chat.recording !== 'waiting') status(ctx, id)
  } else if (next === 'paused' && reason !== chat.reason) status(ctx, id)
  db.prepare('UPDATE chats SET recording=?,reason=?,checked_at=? WHERE chat_id=?').run(
    next,
    next === 'paused' ? reason : null,
    now,
    id,
  )
}

export function updateGroup(ctx: Context, out: Outbox, chat: Chat, snap: Snapshot, decision?: Decision) {
  const { db } = ctx,
    id = chat.chat_id
  const now = ctx.clock()
  if (snap.admins) {
    const names = new Map<string, string>()
    for (const a of snap.admins) {
      const uid = String(a.user.id)
      role(ctx, id, uid, roleOf(a))
      names.set(uid, redact(a.user.first_name).slice(0, 40).toWellFormed() + ' (' + uid + ')')
    }
    out.names.set(id, names)
    for (const p of all<Member>(
      db,
      "SELECT * FROM participants WHERE chat_id=? AND role IN ('admin','owner')",
      id,
    )) {
      if (!names.has(p.user_id)) role(ctx, id, p.user_id, 'member')
    }
  }
  if (decision) {
    const { user, action } = decision
    const admin = snap.admins?.find((m) => String(m.user.id) === user)
    // Список мог измениться между проверкой кнопки и сверкой всех администраторов.
    if (snap.admins && !admin && decision.role !== 'member') snap.reason = 'unknown'
    role(ctx, id, user, admin ? roleOf(admin) : decision.role)
    if (action === 'info') status(ctx, id)
    else {
      db.prepare(
        "UPDATE participants SET consent=?,changed_at=?,reconcile=CASE WHEN role='member' THEN 1 ELSE 0 END WHERE chat_id=? AND user_id=? AND consent<>?",
      ).run(Number(action === 'yes'), now, id, user, Number(action === 'yes'))
    }
  }
  if (
    snap.reason === 'absent' ||
    snap.reason === 'policy' ||
    chat.reason === 'absent' ||
    chat.reason === 'policy'
  ) {
    db.prepare("UPDATE participants SET reconcile=1 WHERE chat_id=? AND role='member'").run(id)
  }
  const missing =
    chat.chat_type === 'supergroup' &&
    db
      .prepare(
        "SELECT 1 FROM participants WHERE chat_id=? AND role IN ('admin','owner') AND consent=0 LIMIT 1",
      )
      .get(id)
  if (chat.recording !== 'active') out.numbering.reset(chat.telegram_id)
  transition(ctx, chat, snap.reason ?? (missing ? 'consent' : null))
}

function defer(ctx: Context, id: string, delay: number) {
  ctx.db.prepare('INSERT OR REPLACE INTO pending_chats VALUES(?,?)').run(id, ctx.clock() + delay)
}

// Ни ссылка, ни объект ответа Telegram не сериализуются в outbox.
export async function connect(
  ctx: Context,
  out: Outbox,
  telegramId: string,
  type: GroupType,
  cb?: CallbackQuery,
) {
  const { db, api } = ctx
  if (!allowed(ctx, telegramId)) return
  const id = journalId(ctx, telegramId)
  let chat = chatFor(db, id)
  if (!chat) {
    const snap = await inspect(ctx, telegramId, type)
    if (snap.reason) {
      if (snap.reason === 'rights') await guide(ctx, out, telegramId, type)
      if (snap.reason === 'unknown') defer(ctx, id, 60000)
      else db.prepare('DELETE FROM pending_chats WHERE chat_id=?').run(id)
      return
    }
    if (ctx.canInitialize?.() === false || !out.reserve(id)) {
      defer(ctx, id, 60000)
      return
    }
    const setup = sodium.randombytes_buf(16)
    const secret = sodium.randombytes_buf(32)
    let messageId: number
    try {
      const keys = derive(secret)
      try {
        transaction(db, () => {
          db.prepare(
            "INSERT INTO chats(chat_id,chat_type,setup_id,box_pk,sign_pk,publication) VALUES(?,?,?,?,?,'sending')",
          ).run(id, type, setup, keys.box.publicKey, keys.sign.publicKey)
          db.prepare('DELETE FROM pending_chats WHERE chat_id=?').run(id)
        })
      } finally {
        forget(keys)
      }
      const text = welcome(type, ctx, ctx.origin + '/c/' + id + '#' + encode(secret))
      try {
        messageId = (
          await api.sendMessage(telegramId, text, {
            reply_markup: panel(setup),
            link_preview_options: { is_disabled: true },
          })
        ).message_id
      } catch (e) {
        const code = Number((e as { error_code?: number })?.error_code)
        if ([400, 403, 429].includes(code)) {
          transaction(db, () => {
            db.prepare("DELETE FROM chats WHERE chat_id=? AND publication='sending'").run(id)
            const wait = retrySeconds(e)
            if (wait) out.blocked = ctx.clock() + wait * 1000
            defer(ctx, id, (wait || 60) * 1000)
          })
        } else db.prepare("UPDATE chats SET publication='uncertain' WHERE chat_id=?").run(id)
        return
      }
    } finally {
      sodium.memzero(secret)
    }
    db.prepare("UPDATE chats SET publication='sent', start_msg_id=? WHERE chat_id=?").run(messageId, id)
    chat = chatFor(db, id)!
  }
  if (chat.publication === 'uncertain' && cb && validButton(ctx, chat, cb) && cb.message) {
    const user = await currentMember(ctx, telegramId, cb.from.id)
    if (!user || !['owner', 'admin'].includes(roleOf(user))) return
    db.prepare("UPDATE chats SET publication='sent',start_msg_id=? WHERE chat_id=?").run(
      cb.message.message_id,
      id,
    )
    chat = chatFor(db, id)!
  }
  if (chat.publication === 'sent') {
    try {
      await api.pinChatMessage(telegramId, chat.start_msg_id!, { disable_notification: true })
    } catch {
      const state = await api.getChat(telegramId).catch(() => null)
      if (!state || !('pinned_message' in state) || state.pinned_message?.message_id !== chat.start_msg_id)
        return
    }
    transaction(db, () => {
      db.prepare("UPDATE chats SET publication='ready' WHERE chat_id=?").run(id)
      if (type === 'supergroup') status(ctx, id)
    })
  }
}

export async function currentMember(ctx: Context, id: string, uid: number) {
  try {
    return await ctx.api.getChatMember(id, uid)
  } catch (e) {
    if ([400, 403].includes(Number((e as { error_code?: number })?.error_code))) return
    throw e
  }
}

export function validButton(ctx: Context, chat: Chat, cb: CallbackQuery) {
  const m = cb.message
  return !!(
    m &&
    m.date &&
    m.chat.type === chat.chat_type &&
    String(m.chat.id) === chat.telegram_id &&
    'from' in m &&
    m.from?.id === ctx.me.id &&
    !m.forward_origin &&
    !cb.from.is_bot &&
    ['yes', 'no', 'info'].some((a) => cb.data === 'w1:' + a + ':' + encode(chat.setup_id))
  )
}
