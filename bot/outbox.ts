import { Numbering } from './numbering.ts'
import { InlineKeyboard } from 'grammy'
import { encode } from '../shared/protocol.ts'
import { all, last, transaction } from '../shared/store.ts'
import { chatFor, retrySeconds, type Context } from './context.ts'
import { buttons, confirmation, stateText, termsPanel, warningText, type Cause } from './messages.ts'

// Оставляем место для обеих версий условий, адреса политики и длинных имён.
const namesPerPanel = 30
type Batch = {
  batch_id: number
  chat_id: string
  kind: 'status' | 'confirm' | 'warning'
  quantity: number
  paused_at: number | null
  resumed_at: number | null
  ref_seq: number | null
  reason: Cause | null
}
export function panel(id: Uint8Array) {
  const suffix = encode(id)
  return new InlineKeyboard()
    .text(buttons.yes, 'w1:yes:' + suffix)
    .row()
    .text(buttons.no, 'w1:no:' + suffix)
}
export function warning(ctx: Context, id: string, cause: Cause) {
  const now = ctx.clock()
  ctx.db
    .prepare(
      `INSERT INTO outbox(chat_id,kind,reason,quantity,created_at,next_try,paused_at)
       SELECT chat_id,'warning',?,1,?,?,CASE WHEN ?='paused' THEN paused_at END FROM chats WHERE chat_id=?
       ON CONFLICT DO UPDATE SET quantity=quantity+1`,
    )
    .run(cause, now, now, cause, id)
}
export function status(ctx: Context, id: string, kind: 'status' | 'conflict' = 'status') {
  queuePanel(ctx, id, kind === 'conflict' ? 2 : 1)
}
function queuePanel(ctx: Context, id: string, code: number) {
  const now = ctx.clock()
  ctx.db
    .prepare(
      "INSERT INTO outbox(chat_id,kind,quantity,created_at,next_try) SELECT ?,'status',?,?,? WHERE NOT EXISTS (SELECT 1 FROM outbox WHERE kind='status' AND chat_id=? AND quantity=? AND state='pending')",
    )
    .run(id, code, now, now, id, code)
}
export function confirm(ctx: Context, id: string) {
  const now = ctx.clock()
  const seq = last(ctx.db, id).seq
  ctx.db
    .prepare(
      "INSERT INTO outbox(chat_id,kind,quantity,ref_seq,created_at,next_try) VALUES(?,'confirm',1,?,?,?)",
    )
    .run(id, seq, now, now)
}

export class Outbox {
  numbering = new Numbering()
  ctx: Context
  sends = new Map<string, number[]>()
  global: number[] = []
  blocked = 0
  names = new Map<string, Map<string, string>>()
  constructor(ctx: Context) {
    this.ctx = ctx
  }

  reserve(id: string) {
    const now = this.ctx.clock()
    this.global = this.global.filter((t) => t > now - 1000)
    const chat = (this.sends.get(id) ?? []).filter((t) => t > now - 60000)
    if (
      now < this.blocked ||
      this.global.length >= 25 ||
      chat.length >= 20 ||
      (chat.length && chat.at(-1)! > now - 1000)
    )
      return false
    this.sends.set(id, [...chat, now])
    this.global.push(now)
    return true
  }
  async flush() {
    const { db, api, clock } = this.ctx
    // Сначала берём одну партию от каждого доступного чата.
    const due = all<Batch>(
      db,
      `SELECT * FROM (
      SELECT o.*, row_number() OVER (PARTITION BY o.chat_id ORDER BY o.next_try,o.batch_id) AS rank
      FROM outbox o JOIN chats c USING(chat_id)
      WHERE o.next_try<=? AND c.publication='ready' AND c.reason IS NOT 'absent'
      AND (o.paused_at IS NULL OR o.resumed_at IS NOT NULL)
      AND (c.reason IS NOT 'unknown' OR c.failures>=2 OR o.kind<>'status')
    ) WHERE rank=1 ORDER BY next_try,batch_id LIMIT 25`,
      clock(),
    )
    for (const dueBatch of due) {
      // За время отправки в другой чат счётчик мог вырасти.
      const batch = db.prepare('SELECT * FROM outbox WHERE batch_id=?').get(dueBatch.batch_id) as Batch
      if (!batch || (batch.paused_at !== null && batch.resumed_at === null)) continue
      const id = batch.chat_id
      const chat = chatFor(db, id)
      if (
        !chat ||
        chat.publication !== 'ready' ||
        chat.reason === 'absent' ||
        (chat.reason === 'unknown' && chat.failures < 2 && batch.kind === 'status') ||
        !this.reserve(chat.telegram_id)
      )
        continue
      const strict = chat.chat_type === 'supergroup'
      const missing = strict
        ? all<{ user_id: string }>(
            db,
            "SELECT user_id FROM participants WHERE chat_id=? AND role IN ('admin','owner') AND consent=0 ORDER BY user_id",
            id,
          )
        : []
      // У status значения 1 и 2 означают панель и конфликт, начиная с 3 — продолжение списка.
      const part = batch.kind === 'status' ? Math.max(0, batch.quantity - 2) : 0
      const pending = missing
        .slice(part * namesPerPanel, (part + 1) * namesPerPanel)
        .map((m) => this.names.get(id)?.get(m.user_id) ?? 'ID ' + m.user_id)
      const state = stateText(chat, pending)
      const keyboard =
        batch.kind === 'status'
          ? panel(chat.setup_id)
          : new InlineKeyboard().text(buttons.info, 'w1:info:' + encode(chat.setup_id))
      let text = ''
      const isPoint = batch.kind === 'confirm' && batch.ref_seq! > chat.confirmed_seq
      if (batch.kind === 'confirm') {
        text = confirmation(isPoint ? last(db, id, batch.ref_seq!) : undefined)
      } else if (batch.kind === 'warning') {
        text = warningText(batch.quantity, batch.reason!, batch.batch_id, batch.paused_at, batch.resumed_at)
      } else {
        text = termsPanel(chat, this.ctx, batch.quantity === 2)
      }
      db.prepare("UPDATE outbox SET state='sending' WHERE batch_id=?").run(batch.batch_id)
      try {
        const sent = await api.sendMessage(chat.telegram_id, text + '\n\n' + state, {
          reply_markup: keyboard,
          link_preview_options: { is_disabled: true },
        })
        this.numbering.observe(chat.telegram_id, sent.message_id)
      } catch (e) {
        const retry = retrySeconds(e)
        if (retry) this.blocked = clock() + retry * 1000
        db.prepare('UPDATE outbox SET next_try=? WHERE batch_id=?').run(
          clock() + 1000 * (retry || 10),
          batch.batch_id,
        )
        continue
      }
      transaction(db, () => {
        if (batch.kind === 'warning' && this.ctx.metrics) {
          this.ctx.metrics.sentWarnings++
          this.ctx.metrics.skipped += batch.quantity
        }
        if (isPoint)
          db.prepare('UPDATE chats SET confirmed_seq=max(confirmed_seq,?) WHERE chat_id=?').run(
            batch.ref_seq,
            id,
          )
        if (missing.length > (part + 1) * namesPerPanel) queuePanel(this.ctx, id, part + 3)
        db.prepare('DELETE FROM outbox WHERE batch_id=?').run(batch.batch_id)
      })
    }
  }
}
