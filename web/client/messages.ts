import type { Content, JournalEvent } from '../../shared/protocol.ts'

export type MessageVersion = {
  record: { seq: number; receivedAt: number; kind: 'message' | 'edit'; data: Content }
}

// Порядок первого появления в журнале сохраняется при добавлении записей.
// Назначаем цвета до группировки, поиска и разбиения ленты на страницы.
export function assignAvatarColors(records: { record: JournalEvent }[]) {
  const paletteSize = 16
  const colors = new Map<string, number>()
  const used = new Set<number>()
  for (const { record } of records) {
    if (record.kind !== 'message' && record.kind !== 'edit') continue
    const id = record.data.author.id
    if (colors.has(id)) continue
    if (used.size === paletteSize) used.clear()
    let color = Number(id) % paletteSize
    while (used.has(color)) color = (color + 1) % paletteSize
    used.add(color)
    colors.set(id, color)
  }
  return colors
}

export function focusMessage(feed: HTMLElement | undefined, seq: number) {
  const message = feed?.querySelector<HTMLElement>(`[data-seq="${seq}"]`)
  if (!message) return
  message.focus({ preventScroll: true })
  message.scrollIntoView({ block: message.offsetHeight > window.innerHeight ? 'start' : 'center' })
  message.animate({ backgroundColor: ['var(--soft)', 'var(--soft)', 'var(--panel)'] }, 1600)
}
