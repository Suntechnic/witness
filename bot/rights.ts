import type { ChatMember, ChatPermissions } from 'grammy/types'
import { all } from '../shared/store.ts'
import { retrySeconds, role, roleOf, type Chat, type Context, type Member } from './context.ts'
import { status } from './outbox.ts'

const sendKeys = [
  'can_send_messages',
  'can_send_audios',
  'can_send_documents',
  'can_send_photos',
  'can_send_videos',
  'can_send_video_notes',
  'can_send_voice_notes',
  'can_send_polls',
  'can_send_other_messages',
  'can_add_web_page_previews',
] as const
const keys = [
  ...sendKeys,
  'can_react_to_messages',
  'can_change_info',
  'can_invite_users',
  'can_edit_tag',
  'can_pin_messages',
  'can_manage_topics',
] as const
type Mask = Required<ChatPermissions>
const full = Object.fromEntries(keys.map((k) => [k, true])) as Mask
function mask(p: ChatPermissions): Mask {
  return Object.fromEntries(
    keys.map((k) => [
      k,
      !!(
        p[k] ??
        (k === 'can_react_to_messages'
          ? p.can_send_messages
          : k === 'can_edit_tag' || k === 'can_manage_topics'
            ? p.can_pin_messages
            : false)
      ),
    ]),
  ) as Mask
}

const conflicts = new WeakMap<Context, Map<string, number>>()
async function apply(ctx: Context, telegramId: string, p: Member, release: boolean) {
  const id = p.chat_id,
    uid = Number(p.user_id)
  const { db, api } = ctx
  const pending = conflicts.get(ctx) ?? new Map<string, number>()
  conflicts.set(ctx, pending)
  const key = id + ':' + p.user_id
  const next = pending.get(key)
  if (next && next > ctx.clock()) return
  const current: ChatMember = await api.getChatMember(telegramId, uid)
  if (roleOf(current) !== 'member') {
    pending.delete(key)
    // Только подтверждённое выбытие сбрасывает согласие. Новые роли сводятся при проверке администраторов.
    if (roleOf(current) === 'left') role(ctx, id, p.user_id, 'left')
    else db.prepare('UPDATE chats SET checked_at=NULL,next_check=0 WHERE chat_id=? AND failures=0').run(id)
    return
  }
  const done = () =>
    db.prepare('UPDATE participants SET reconcile=0 WHERE chat_id=? AND user_id=?').run(id, p.user_id)
  const clear = () =>
    db
      .prepare(
        'UPDATE participants SET prior_mask=NULL,prior_until=NULL,bot_mask=NULL,reconcile=0 WHERE chat_id=? AND user_id=?',
      )
      .run(id, p.user_id)
  if ((release || p.consent) && !p.bot_mask) {
    done()
    return
  }

  const group = await api.getChat(telegramId)
  if (group.type !== 'supergroup' || !group.permissions) return
  const defaults = mask(group.permissions)
  const limited = current.status === 'restricted'
  const actual = limited ? mask(current) : defaults
  const expiry = limited ? current.until_date * 1000 : null
  const prior: Mask = p.prior_mask ? JSON.parse(p.prior_mask) : actual
  const previousUntil = p.bot_mask ? p.prior_until : expiry
  const now = ctx.clock()
  const expired = !!previousUntil && previousUntil <= now
  const same = (other: Mask) => keys.every((k) => actual[k] === other[k])
  const isOriginal = previousUntil === null || expired ? !limited : same(prior) && expiry === previousUntil
  const owns = p.bot_mask && limited && same(JSON.parse(p.bot_mask)) && expiry === 0

  if (p.bot_mask && !owns && !isOriginal) {
    // Сохраняем задачу сверки, не стирая более поздние изменения модератора.
    if (!next) status(ctx, id, 'conflict')
    pending.set(key, now + 60000)
    return
  }
  pending.delete(key)
  if (release || p.consent) {
    if (isOriginal) {
      clear()
      return
    }
    if (!owns) return
    const restore = expired || previousUntil === null ? full : { ...prior }
    if (restore !== full) {
      for (const key of keys) restore[key] = restore[key] && defaults[key]
      if (previousUntil && previousUntil - now < 32000) return
    }
    await api.restrictChatMember(telegramId, uid, restore, {
      use_independent_chat_permissions: true,
      until_date: expired ? 0 : Math.floor((previousUntil ?? 0) / 1000),
    })
    clear()
    return
  }
  if (owns) {
    done()
    return
  }
  const muted = { ...actual }
  for (const key of sendKeys) muted[key] = false
  if (same(muted) && !expiry) {
    done()
    return
  }
  // Состояние сохраняется до запроса. При потере ответа следующий проход сверит реальные права.
  db.prepare(
    'UPDATE participants SET prior_mask=?,prior_until=?,bot_mask=?,reconcile=1 WHERE chat_id=? AND user_id=?',
  ).run(JSON.stringify(actual), expiry, JSON.stringify(muted), id, p.user_id)
  await api.restrictChatMember(telegramId, uid, muted, {
    until_date: 0,
    use_independent_chat_permissions: true,
  })
  done()
}

export async function reconcile(ctx: Context, chat: Chat, release = false) {
  if (chat.chat_type !== 'supergroup') return
  const rows = all<Member>(
    ctx.db,
    "SELECT * FROM participants WHERE chat_id=? AND role='member' AND reconcile=1 AND retry_at<=? ORDER BY retry_at,changed_at LIMIT 3",
    chat.chat_id,
    ctx.clock(),
  )
  for (const p of rows) {
    let delay = 10000
    try {
      await apply(ctx, chat.telegram_id, p, release)
    } catch (error) {
      delay = Math.max(delay, retrySeconds(error) * 1000)
      if (ctx.metrics) ctx.metrics.permissionErrors++
      console.warn('permission_retry')
    }
    ctx.db
      .prepare('UPDATE participants SET retry_at=? WHERE chat_id=? AND user_id=? AND reconcile=1')
      .run(ctx.clock() + delay, p.chat_id, p.user_id)
  }
}
