import type { ChatMember, ChatMemberUpdated, Message } from 'grammy/types'
import { isChat } from '../shared/protocol.ts'
import { get, last, transaction } from '../shared/store.ts'
import { chatFor, failure, retrySeconds, type Context, type GroupType } from './context.ts'
import { append } from './journal.ts'
import { setupGuide, type Permission } from './messages.ts'
import { status, type Outbox } from './outbox.ts'

export function destination(ctx: Context, id: string) {
  return (
    get<{ supergroup_id: string }>(ctx.db, 'SELECT supergroup_id FROM group_upgrades WHERE group_id=?', id)
      ?.supergroup_id ?? id
  )
}

// В v1 ссылка могла быть опубликована только после перехода, уже с новым ID.
// Если журнал начат до перехода, все его внешние ключи и адрес чтения остаются прежними.
export function journalId(ctx: Context, telegramId: string) {
  return (
    get<{ group_id: string }>(
      ctx.db,
      'SELECT group_id FROM group_upgrades JOIN chats ON chat_id=group_id WHERE supergroup_id=?',
      telegramId,
    )?.group_id ?? telegramId
  )
}

export function allowed(ctx: Context, telegramId: string) {
  if (destination(ctx, telegramId) !== telegramId) return false
  if (ctx.allows(telegramId)) return true
  const row = get<{ group_id: string }>(
    ctx.db,
    'SELECT group_id FROM group_upgrades WHERE supergroup_id=?',
    telegramId,
  )
  return !!row && ctx.allows(row.group_id)
}

export function upgrade(ctx: Context, msg: Message) {
  if (msg.forward_origin) return
  if (msg.chat.type === 'group' && msg.migrate_to_chat_id)
    return bindUpgrade(ctx, String(msg.chat.id), String(msg.migrate_to_chat_id))
  if (msg.chat.type === 'supergroup' && msg.migrate_from_chat_id)
    return bindUpgrade(ctx, String(msg.migrate_from_chat_id), String(msg.chat.id))
}

// Вызывается также для ResponseParameters.migrate_to_chat_id при пропущенном служебном сообщении.
export function bindUpgrade(ctx: Context, from: string, to: string) {
  if (!isChat(from) || !isChat(to) || from === to || !(ctx.allows(from) || ctx.allows(to))) return
  const { db } = ctx
  const apply = () => {
    const known = destination(ctx, from)
    if (known !== from) return known === to ? to : undefined
    const old = chatFor(db, from)
    if (
      destination(ctx, to) !== to ||
      db.prepare('SELECT 1 FROM group_upgrades WHERE supergroup_id IN (?,?)').get(from, to)
    )
      return
    if (old && (old.chat_type !== 'group' || chatFor(db, to))) {
      console.warn('upgrade_conflict')
      return
    }
    db.prepare('INSERT INTO group_upgrades VALUES(?,?)').run(from, to)
    db.prepare('DELETE FROM pending_chats WHERE chat_id=?').run(from)
    if (old) {
      db.prepare('DELETE FROM pending_chats WHERE chat_id=?').run(to)
      // Номера сообщений двух чатов могут совпасть. Не закрепляем чужое сообщение по старому номеру.
      db.prepare(
        `UPDATE chats SET chat_type='supergroup',checked_at=NULL,
        next_check=CASE WHEN failures=0 THEN 0 ELSE next_check END,
        publication=CASE WHEN publication='sent' THEN 'uncertain' ELSE publication END,
        start_msg_id=CASE WHEN publication='sent' THEN NULL ELSE start_msg_id END WHERE chat_id=?`,
      ).run(from)
      db.prepare("UPDATE participants SET reconcile=1 WHERE chat_id=? AND role='member'").run(from)
      if (old.recording !== 'waiting')
        append(db, old, last(db, from), { kind: 'upgrade', data: {} }, ctx.clock())
      if (old.publication === 'ready') status(ctx, from)
    }
    return to
  }
  return db.isTransaction ? apply() : transaction(db, apply)
}

export function migratedTo(error: unknown) {
  const id = (error as { parameters?: { migrate_to_chat_id?: number } })?.parameters?.migrate_to_chat_id
  return id && isChat(String(id)) ? String(id) : undefined
}

function missing(member: ChatMember, type: GroupType) {
  const admin = member.status === 'administrator'
  const rights: Permission[] = []
  if (!admin || !member.can_pin_messages) rights.push('pin')
  if (type === 'supergroup' && (!admin || !member.can_restrict_members)) rights.push('ban')
  return rights
}

export async function guide(
  ctx: Context,
  out: Outbox,
  id: string,
  type: GroupType,
  event?: ChatMemberUpdated,
) {
  const old = event?.old_chat_member
  const member = event?.new_chat_member
  if (member && failure(member, type) !== 'rights') return
  if (member?.status === 'restricted' && !member.can_send_messages) return
  if (member && old?.status === member.status && missing(old, type).join() === missing(member, type).join())
    return
  // При разборе очереди права уже могли измениться.
  const live = await ctx.api.getChatMember(id, ctx.me.id).catch(() => undefined)
  if (!live || failure(live, type) !== 'rights' || (live.status === 'restricted' && !live.can_send_messages))
    return
  const rights = missing(live, type)
  if (member && (member.status !== live.status || rights.join() !== missing(member, type).join())) return
  if (!out.reserve(id)) return
  const text = setupGuide(type, live.status === 'administrator', '@' + ctx.me.username, rights)
  try {
    const sent = await ctx.api.sendMessage(id, text)
    out.numbering.observe(id, sent.message_id)
    console.info('setup_guide_sent')
  } catch (error) {
    const wait = retrySeconds(error)
    if (wait) out.blocked = ctx.clock() + wait * 1000
    console.warn('setup_guide_failed')
  }
}
