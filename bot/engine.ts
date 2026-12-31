import { randomUUID } from 'node:crypto'
import type { ChatMember, Message, Update } from 'grammy/types'
import { all, get, last, transaction } from '../shared/store.ts'
import { isChat, type SkipReason } from '../shared/protocol.ts'
import {
  chatFor,
  failure,
  memberFor,
  retrySeconds,
  role,
  roleOf,
  type Chat,
  type Context,
  type GroupType,
} from './context.ts'
import { connect, verifyButton, inspect, updateGroup, type Decision, type Snapshot } from './connection.ts'
import { append, normalize } from './journal.ts'
import { deliveryUnknown, replies } from './messages.ts'
import { allowed, bindUpgrade, destination, guide, journalId, migratedTo, upgrade } from './onboarding.ts'
import { confirm, Outbox, status, warning } from './outbox.ts'
import { reconcile } from './rights.ts'

type Cursor = { epoch: number; last_id: number | null; last_at: number | null }
const day = 86400000

export function stale(u: Update, now: number) {
  const date =
    u.edited_message?.edit_date ??
    u.edited_message?.date ??
    u.message?.date ??
    u.chat_member?.date ??
    u.my_chat_member?.date
  return date !== undefined && date >= 0 && now - date * 1000 > 30000
}
const contentFields = [
  'text',
  'audio',
  'document',
  'animation',
  'photo',
  'video',
  'video_note',
  'voice',
  'sticker',
  'location',
  'venue',
  'contact',
  'dice',
  'poll',
  'game',
  'story',
  'paid_media',
  'checklist',
  'rich_message',
]

export class Engine {
  ctx: Context
  out: Outbox
  private readonly runId = randomUUID()
  private readonly run = 'running:' + this.runId
  initialized: number[] = []
  private lastTick = 0
  private nextWork = 0
  private jobs = new Map<string, Promise<void>>()
  private generation = 0
  private checking = new Set<string>()
  private draining = false

  constructor(ctx: Context) {
    this.ctx = ctx
    this.out = new Outbox(ctx)
    ctx.db.exec("UPDATE chats SET publication='uncertain' WHERE publication='sending'")
    // Изменение списка доступа не требует сетевого обхода.
    for (const { chat_id: id, reason, supergroup_id } of all<{
      chat_id: string
      reason: Chat['reason']
      supergroup_id: string | null
    }>(
      ctx.db,
      `SELECT chat_id,reason,supergroup_id FROM chats LEFT JOIN group_upgrades
        ON group_id=chat_id WHERE publication='ready'`,
    )) {
      const permitted = ctx.allows(id) || (!!supergroup_id && ctx.allows(supergroup_id))
      if (permitted === (reason === 'policy'))
        ctx.db.prepare('UPDATE chats SET next_check=0,failures=0 WHERE chat_id=?').run(id)
    }
    // Назначение могло быть обработано старой версией бота или истечь в очереди Telegram.
    for (const original of ctx.initialChats ?? []) {
      const id = destination(ctx, original)
      if (allowed(ctx, id) && !chatFor(ctx.db, journalId(ctx, id)))
        this.schedule(id, this.hasGroups() ? 5000 : 0)
    }
  }
  private hasGroups() {
    return !!this.ctx.db.prepare("SELECT 1 FROM chats WHERE chat_type='group' LIMIT 1").get()
  }
  private schedule(id: string, delay: number) {
    // Назначение в новом чате может опередить сообщение Telegram о переходе.
    // Дадим опросу получить связь адресов до необратимой публикации второго секрета.
    const { db, clock } = this.ctx
    db.prepare('INSERT OR IGNORE INTO pending_chats VALUES(?,?)').run(id, clock() + delay)
  }
  cursor() {
    return get<Cursor>(this.ctx.db, 'SELECT * FROM polling WHERE singleton=1')!
  }
  offset() {
    const { last_id, last_at } = this.cursor()
    return last_id === null || last_at === null || this.ctx.clock() - last_at > 6 * day
      ? undefined
      : last_id + 1
  }
  async setup(id: string, type: GroupType, cb?: Update['callback_query']) {
    const { clock, db } = this.ctx
    if (!chatFor(db, journalId(this.ctx, id))) {
      if (db.prepare('SELECT 1 FROM pending_chats WHERE chat_id=? AND next_check>?').get(id, clock())) return
      this.initialized = this.initialized.filter((t) => t > clock() - 60000)
      if (this.initialized.length >= 10) {
        db.prepare('INSERT OR REPLACE INTO pending_chats VALUES(?,?)').run(id, clock() + 60000)
        return
      }
      this.initialized.push(clock())
    }
    await connect(this.ctx, this.out, id, type, cb)
  }
  private async discover(id: string) {
    const ctx = this.ctx,
      { db, api } = ctx
    const remove = () => {
      db.prepare('DELETE FROM pending_chats WHERE chat_id=?').run(id)
    }
    if (!allowed(ctx, id) || chatFor(db, journalId(ctx, id))) return remove()
    let live
    try {
      live = await api.getChat(id)
    } catch (error) {
      const to = migratedTo(error)
      if (to && bindUpgrade(ctx, id, to)) {
        await this.setup(to, 'supergroup')
        return journalId(ctx, to)
      }
      if ([400, 403].includes(Number((error as { error_code?: number })?.error_code))) return remove()
      db.prepare('UPDATE pending_chats SET next_check=? WHERE chat_id=?').run(
        ctx.clock() + Math.max(60, retrySeconds(error)) * 1000,
        id,
      )
      return
    }
    if (String(live.id) !== id || (live.type !== 'group' && live.type !== 'supergroup')) return remove()
    await this.setup(id, live.type)
    return id
  }
  // Один писатель. Остановка помечает только журналы, которые обработал этот запуск.
  finishRun() {
    this.ctx.db.prepare('UPDATE chats SET last_run=? WHERE last_run=?').run('clean:' + this.runId, this.run)
  }
  private startRun(chat: Chat) {
    if (chat.last_run === this.run) return
    const { db, clock } = this.ctx
    if (chat.recording !== 'waiting') {
      // У прежнего формата (UUID без метки) нет сведений о завершении.
      const data = chat.last_run?.startsWith('clean:')
        ? { mode: 'planned' as const }
        : chat.last_run?.startsWith('running:')
          ? { mode: 'unexpected' as const }
          : { lost: null }
      append(db, chat, last(db, chat.chat_id), { kind: 'restart', data }, clock())
    }
    db.prepare('UPDATE chats SET last_run=? WHERE chat_id=?').run(this.run, chat.chat_id)
    db.prepare("UPDATE participants SET reconcile=1 WHERE chat_id=? AND role='member'").run(chat.chat_id)
  }
  private message(chat: Chat, msg: Message, edit: boolean, at: number) {
    const ctx = this.ctx,
      { db } = ctx,
      id = chat.chat_id
    if (!contentFields.some((k) => k in msg)) return
    const skip = (cause: SkipReason) => {
      if (chat.chat_type === 'group' && chat.recording === 'active')
        append(db, chat, last(db, id), { kind: 'skipped', data: { reason: cause } }, at)
      warning(ctx, id, cause)
    }
    if (msg.sender_chat || !msg.from) return skip('author')
    if (msg.from.is_bot) return
    const uid = String(msg.from.id)
    const p = memberFor(db, id, uid)
    if (!p || p.role === 'left') role(ctx, id, uid, 'member')
    if (!edit && (msg.text === '/witness_confirm' || msg.text === '/witness_confirm@' + ctx.me.username)) {
      confirm(ctx, id)
      return
    }
    if (chat.recording !== 'active') return warning(ctx, id, chat.recording)
    if (!p?.consent) return skip('consent')
    if (!msg.text) return
    const event = normalize(msg, edit)
    if (!event) return skip('invalid')
    if (event.kind === 'message' && this.out.numbering.covered(chat.telegram_id, msg.message_id))
      event.data.gapCovered = true
    if (!append(db, chat, last(db, id), event, at)) return skip('invalid')
    return event.kind
  }

  setBacklog(draining: boolean) {
    this.draining = draining
    if (draining) this.generation++
  }

  async process(u: Update, uncertain = false) {
    const ctx = this.ctx,
      { db, clock, api } = ctx,
      at = clock()
    const previous = this.cursor()
    const epoch = previous.epoch + Number(previous.last_at !== null && at - previous.last_at > 6 * day)
    if (db.prepare('SELECT 1 FROM receipts WHERE epoch=? AND update_id=?').get(epoch, u.update_id)) return
    const msg = u.message ?? u.edited_message
    const cb = u.callback_query
    const changed = u.chat_member?.new_chat_member
    const mine = u.my_chat_member?.new_chat_member
    const group = u.my_chat_member?.chat ?? u.chat_member?.chat ?? msg?.chat ?? cb?.message?.chat
    // Фон не продвигает курсор. Ждём только работу с тем же журналом.
    const address = journalId(ctx, String(group?.id))
    const pending = this.jobs.get(address)
    const migration = u.message?.migrate_to_chat_id ?? u.message?.migrate_from_chat_id
    // Текст, пришедший во время проверки, решаем до её завершения. Успешная
    // сверка разрешит только следующие события, даже при непрерывной переписке.
    const inFlight =
      this.checking.has(address) && msg && !migration && !msg.left_chat_member && !msg.new_chat_members
    if (!inFlight) {
      this.checking.delete(address)
      if (pending) await pending
      if (migration) await this.jobs.get(journalId(ctx, String(migration)))
    }
    const commitDecision = () => {
      db.prepare('INSERT INTO receipts VALUES(?,?,?)').run(epoch, u.update_id, at)
      db.prepare('UPDATE polling SET epoch=?, last_id=?, last_at=? WHERE singleton=1').run(
        epoch,
        u.update_id,
        at,
      )
    }
    if (migration && u.message && !u.message.forward_origin) {
      // Связь адресов, upgrade и задание на сверку переживают сбой только
      // вместе с квитанцией. Сетевые действия продолжаются после COMMIT.
      const target = transaction(db, () => {
        const to = upgrade(ctx, u.message!)
        if (to && !chatFor(db, journalId(ctx, to))) this.schedule(to, 0)
        commitDecision()
        return to
      })
      if (target && !this.draining && !uncertain) {
        const journal = journalId(ctx, target)
        if (!chatFor(db, journal)) await this.setup(target, 'supergroup')
        const row = chatFor(db, journal)
        if (row?.publication === 'ready' && (!row.failures || row.next_check <= clock()))
          await this.refresh(journal)
      }
      return
    }
    const telegramId = String(group?.id)
    const type = group?.type
    const relevant =
      (type === 'group' || type === 'supergroup') && isChat(telegramId) && allowed(ctx, telegramId)
    const id = relevant ? journalId(ctx, telegramId) : telegramId
    const stored = relevant ? chatFor(db, id) : undefined
    let chat = stored?.chat_type === type ? stored : undefined
    let snapshot: Snapshot | undefined, decision: Decision | undefined
    if (relevant && (!stored || chat)) {
      const issue = mine && failure(mine, type)
      if (u.my_chat_member && issue && (!chat || (chat.recording === 'waiting' && !chat.failures)))
        await guide(ctx, this.out, telegramId, type, u.my_chat_member)
      if (mine && !issue && type === 'supergroup' && !chat && this.hasGroups()) {
        this.schedule(telegramId, 5000)
      } else if ((mine && !issue) || (chat?.publication === 'uncertain' && cb)) {
        await this.setup(telegramId, type, cb)
        chat = chatFor(db, id)
      }
      if (chat?.publication === 'ready') {
        const blocked = chat.failures > 0 && at < chat.next_check
        const date = u.edited_message?.edit_date ?? msg?.date
        const content = msg && contentFields.some((k) => k in msg)
        const historical =
          this.draining ||
          uncertain ||
          inFlight ||
          stale(u, clock()) ||
          (content &&
            (chat.last_run !== this.run ||
              chat.checked_at === null ||
              (date !== undefined && date >= 0 && date < Math.floor(chat.checked_at / 1000))))
        if (cb) {
          const result = await verifyButton(ctx, chat, cb, blocked, !!historical)
          decision = result.decision
          snapshot = result.failure
        }
        const needsCheck =
          mine ||
          changed ||
          decision ||
          chat.last_run !== this.run ||
          chat.checked_at === null ||
          u.message?.left_chat_member ||
          u.message?.new_chat_members
        if (issue) snapshot = { reason: issue, deferred: blocked || this.draining || uncertain }
        else if (!snapshot && (historical || blocked)) {
          snapshot = { reason: 'unknown', deferred: true }
        } else if (!snapshot && needsCheck) {
          snapshot = await inspect(ctx, telegramId, type)
          if (changed && !changed.user.is_bot && snapshot.admins) {
            const listed = snapshot.admins.find((a) => a.user.id === changed.user.id)
            const admin = ['owner', 'admin'].includes(roleOf(changed))
            if (!!listed !== admin || (listed && roleOf(listed) !== roleOf(changed)))
              snapshot = { reason: 'unknown' }
          }
          // Ответ не разрешает задним числом текст из паузы или долгого запроса.
          if (msg && !snapshot.reason && (chat.recording !== 'active' || stale(u, clock())))
            snapshot = { reason: 'unknown', deferred: true }
        }
      }
    }
    let recorded = false
    transaction(db, () => {
      if (chat && chat.publication === 'ready') {
        this.startRun(chat)
        if (
          snapshot?.migratedTo &&
          chat.chat_type === 'group' &&
          bindUpgrade(ctx, telegramId, snapshot.migratedTo)
        ) {
          chat = chatFor(db, id)!
          if (decision?.action !== 'no') decision = undefined
          snapshot = { reason: 'unknown', deferred: true }
        }
        if (changed && !changed.user.is_bot) this.membership(id, changed)
        if (chat.chat_type === 'group' && u.message) {
          const left = u.message.left_chat_member
          if (left && !left.is_bot) role(ctx, id, String(left.id), 'left')
          for (const user of u.message.new_chat_members ?? []) {
            if (user.is_bot) continue
            const prior = memberFor(db, id, String(user.id))
            if (!prior || prior.role === 'left') this.membership(id, { status: 'member', user })
          }
        }
        if (snapshot) updateGroup(ctx, this.out, chat, snapshot, decision)
        if (mine && stored?.publication === 'ready' && !snapshot?.reason && !failure(mine, chat.chat_type))
          status(ctx, id)
        if (msg && chat.telegram_id === telegramId)
          recorded = this.message(chatFor(db, id)!, msg, !!u.edited_message, clock()) === 'message'
      }
      commitDecision()
    })
    if (chat?.publication === 'ready' && msg) {
      if (recorded) this.out.numbering.recorded(telegramId, msg.message_id)
      else this.out.numbering.observe(telegramId, msg.message_id)
    }
    if (cb) {
      const text = replies[decision?.action ?? 'unavailable']
      await api.answerCallbackQuery(cb.id, { text }).catch(() => {})
    }
    if (
      !this.draining &&
      !uncertain &&
      chat?.publication === 'ready' &&
      (snapshot ? !snapshot.reason : !chat.reason || chat.reason === 'consent')
    )
      await reconcile(ctx, chat)
  }
  private membership(id: string, m: ChatMember) {
    const ctx = this.ctx,
      uid = String(m.user.id),
      r = roleOf(m)
    const was = memberFor(ctx.db, id, uid)
    role(ctx, id, uid, r)
    if (r === 'member') {
      if (was?.role !== 'member') status(ctx, id)
      ctx.db.prepare('UPDATE participants SET reconcile=1 WHERE chat_id=? AND user_id=?').run(id, uid)
    }
  }
  private async refresh(id: string) {
    if (this.draining) return
    const ctx = this.ctx,
      { db } = ctx,
      generation = this.generation
    const row = chatFor(db, id)!
    const telegramId = row.telegram_id
    if (
      row.publication === 'uncertain' &&
      allowed(ctx, telegramId) &&
      row.last_run !== this.run &&
      this.out.reserve(telegramId)
    ) {
      await ctx.api.sendMessage(telegramId, deliveryUnknown).then(
        () => {
          db.prepare('UPDATE chats SET last_run=? WHERE chat_id=?').run(this.run, id)
        },
        () => {},
      )
    }
    if (row.publication === 'sent' && allowed(ctx, telegramId)) await this.setup(telegramId, row.chat_type)
    let chat = chatFor(db, id)!
    if (chat.publication !== 'ready') {
      db.prepare('UPDATE chats SET next_check=? WHERE chat_id=?').run(ctx.clock() + 60000, id)
      return
    }
    this.checking.add(id)
    let snap = await inspect(ctx, telegramId, chat.chat_type)
    if (snap.migratedTo && chat.chat_type === 'group' && bindUpgrade(ctx, telegramId, snap.migratedTo)) {
      chat = chatFor(db, id)!
      snap = await inspect(ctx, chat.telegram_id, chat.chat_type)
    }
    const current = this.checking.delete(id) && generation === this.generation
    if (!current && !snap.reason) return
    transaction(db, () => {
      // Пока ждали ответ, могли зафиксировать пропуск или начало запуска.
      chat = chatFor(db, id)!
      this.startRun(chat)
      updateGroup(ctx, this.out, chat, snap)
    })
    if (!snap.reason || snap.reason === 'policy') await reconcile(ctx, chat, snap.reason === 'policy')
  }

  private launch(id: string, work: () => Promise<void>) {
    if (this.jobs.has(id) || (id !== 'outbox' && this.jobs.size >= 5)) return
    const job = work()
      .catch(() => {
        console.error('maintenance_failed')
      })
      .finally(() => this.jobs.delete(id))
    this.jobs.set(id, job)
  }
  async idle() {
    await Promise.all(this.jobs.values())
  }
  // Опрос запускает работу между страницами, но не ждёт сетевых запросов.
  maintain(force = false) {
    const ctx = this.ctx,
      { db, clock } = ctx,
      now = clock()
    if (!force && now < this.nextWork) return
    this.nextWork = now + 2000
    if (force || now - this.lastTick >= 60000) {
      this.lastTick = now
      db.prepare('DELETE FROM receipts WHERE decided_at<?').run(now - 3 * day)
    }
    this.launch('outbox', () => this.out.flush())
    if (this.draining) return
    const due = (sql: string, ...args: number[]) => get<{ chat_id: string }>(db, sql, ...args)?.chat_id
    const pending = due(
      'SELECT chat_id FROM pending_chats WHERE next_check<=? ORDER BY next_check LIMIT 1',
      now,
    )
    if (pending)
      this.launch(pending, async () => {
        const id = await this.discover(pending)
        if (id && chatFor(db, id)) await this.refresh(id)
      })
    const check =
      due('SELECT chat_id FROM chats WHERE next_check<=? ORDER BY next_check LIMIT 1', now) ??
      (force ? due('SELECT chat_id FROM chats WHERE failures=0 ORDER BY next_check LIMIT 1') : undefined)
    if (check) this.launch(check, () => this.refresh(check))
    const member = due(
      `SELECT p.chat_id FROM participants p JOIN chats c USING(chat_id)
      WHERE p.role='member' AND p.reconcile=1 AND p.retry_at<=? AND c.chat_type='supergroup'
      AND c.publication='ready' AND c.failures=0 AND (c.reason IS NULL OR c.reason IN ('consent','policy'))
      ORDER BY p.retry_at LIMIT 1`,
      now,
    )
    if (member)
      this.launch(member, async () => {
        const chat = chatFor(db, member)!
        if (chat.checked_at === null || chat.last_run !== this.run) await this.refresh(member)
        else await reconcile(ctx, chat, chat.reason === 'policy')
      })
  }
  async tick(force = false) {
    this.maintain(force)
    await this.idle()
  }
}
