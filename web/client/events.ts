import type { JournalEvent, Verified } from '../../shared/protocol.ts'

export function severity(event: JournalEvent): 'info' | 'warning' | 'critical' {
  switch (event.kind) {
    case 'pause':
      return ['absent', 'rights'].includes(event.data.reason) ? 'critical' : 'warning'
    case 'skipped':
      return 'warning'
    case 'restart':
      if ('mode' in event.data) return event.data.mode === 'unexpected' ? 'warning' : 'info'
      return event.data.lost ? 'critical' : 'info'
    default:
      return 'info'
  }
}

// Сравниваем только оригиналы в пределах непрерывного участка записи.
// Пришедшие позже оригиналы и правки могут объяснить промежуточный ID.
// Интервалы не пересекаются. Даже для огромного скачка останавливаемся на первом неизвестном ID.
export function telegramGaps(records: Verified[]) {
  const gaps = new Set<number>()
  const seen = new Set<number>()
  const jumps: { from: number; to: number; seq: number }[] = []
  let last = 0
  function finish() {
    for (const { from, to, seq } of jumps) {
      for (let id = from + 1; id < to; id++) {
        if (!seen.has(id)) {
          gaps.add(seq)
          break
        }
      }
    }
    jumps.length = 0
    last = 0
    seen.clear()
  }
  for (const { record } of records) {
    if (record.kind === 'message' || record.kind === 'edit') {
      const id = Number(record.data.messageId)
      seen.add(id)
      if (record.kind === 'edit' || id <= last) continue
      if (last && id > last + 1 && !record.data.gapCovered)
        jumps.push({ from: last, to: id, seq: record.seq })
      last = id
    } else if (record.kind !== 'skipped') finish()
  }
  finish()
  return gaps
}
