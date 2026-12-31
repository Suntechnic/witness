import type { Api } from 'grammy'
import { transaction } from '../shared/store.ts'
import { Engine, stale } from './engine.ts'

const limit = 50
const minute = 60000

export class Polling {
  private engine: Engine
  private lastSuccess?: number
  private draining = true
  private saved: number

  constructor(engine: Engine) {
    this.engine = engine
    this.saved = Number(engine.ctx.db.prepare('SELECT live_at FROM polling').get()!.live_at)
  }

  async poll(api: Pick<Api, 'getUpdates'>, signal?: AbortSignal) {
    const engine = this.engine
    const { clock, db, metrics } = engine.ctx
    const updates = await api.getUpdates({
      offset: this.lastSuccess === undefined ? undefined : engine.offset(),
      timeout: 2,
      limit,
      allowed_updates: ['my_chat_member', 'chat_member', 'callback_query', 'message', 'edited_message'],
    })
    const now = clock()
    const disconnected = this.lastSuccess === undefined || now - this.lastSuccess >= minute
    const full = updates.length === limit
    this.draining ||= disconnected || full
    engine.setBacklog(this.draining)
    // Маркер связи не продвигает offset. Даже пустая выдача подтверждает связь.
    if (disconnected || now - this.saved >= minute) {
      transaction(db, () => {
        if (disconnected) {
          db.exec("UPDATE chats SET checked_at=NULL WHERE publication='ready'")
          // После истечения очереди уже нельзя исключить пропущенный отзыв.
          if (this.saved && now - this.saved >= 24 * 60 * minute)
            db.exec('UPDATE participants SET consent=0,reconcile=1 WHERE consent=1')
        }
        db.prepare('UPDATE polling SET live_at=?').run(now)
      })
      this.saved = now
    }
    this.lastSuccess = now
    // В короткой выдаче ответ API при нажатии кнопки уже может учитывать
    // понижение администратора из конца той же выдачи.
    const lastRole = new Map<number, number>()
    const late = new Set<number>()
    for (const update of updates) {
      const change = update.chat_member ?? update.my_chat_member
      if (change) lastRole.set(change.chat.id, update.update_id)
      const chat = change?.chat ?? update.message?.chat ?? update.edited_message?.chat
      if (chat && stale(update, now)) late.add(chat.id)
    }
    for (const update of updates) {
      if (signal?.aborted) return
      const started = clock()
      const chat =
        update.callback_query?.message?.chat ?? update.chat_member?.chat ?? update.my_chat_member?.chat
      const address = chat ?? update.message?.chat ?? update.edited_message?.chat
      const uncertain =
        (!!address && late.has(address.id)) || (!!chat && (lastRole.get(chat.id) ?? 0) > update.update_id)
      await engine.process(update, uncertain)
      if (metrics) {
        metrics.updates++
        metrics.maxProcessingMs = Math.max(metrics.maxProcessingMs, clock() - started)
      }
    }
    this.draining = full
    engine.setBacklog(full)
    engine.maintain()
  }
}
