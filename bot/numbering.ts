// Только в памяти процесса. В журнал не попадают номера пропущенных сообщений.
// Ответ sendMessage может опережать очередь getUpdates, поэтому храним и будущие ID.
export class Numbering {
  private chats = new Map<string, { last: number; seen: Set<number> }>()

  observe(address: string, id: number) {
    const state = this.chats.get(address)
    if (!state || !Number.isSafeInteger(id) || id <= state.last) return
    // При переполнении оставляем разрыв необъяснённым.
    if (state.seen.size < 4096) state.seen.add(id)
  }

  covered(address: string, id: number) {
    const state = this.chats.get(address)
    if (!state || id <= state.last + 1 || id - state.last - 1 > state.seen.size) return false
    for (let n = state.last + 1; n < id; n++) if (!state.seen.has(n)) return false
    return true
  }

  // Продвигаем границу лишь после COMMIT оригинала, никогда по правке или ответу бота.
  recorded(address: string, id: number) {
    const state = this.chats.get(address)
    if (!state) this.chats.set(address, { last: id, seen: new Set() })
    else if (id > state.last) {
      state.last = id
      for (const n of state.seen) if (n <= id) state.seen.delete(n)
    }
  }

  reset(address: string) {
    this.chats.delete(address)
  }
}
