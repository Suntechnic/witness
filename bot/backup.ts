import { backup } from 'node:sqlite'
import { existsSync, readFileSync, writeFileSync, linkSync, unlinkSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { all, last, migrate, openDB } from '../shared/store.ts'
import { encode } from '../shared/protocol.ts'
import { isDeepStrictEqual } from 'node:util'

function inspect(path: string) {
  const db = openDB(path, true)
  try {
    if (
      db.prepare('PRAGMA integrity_check').get()!.integrity_check !== 'ok' ||
      db.prepare('PRAGMA foreign_key_check').get()
    )
      throw new Error('integrity')
    const chats = all<{ chat_id: string; box_pk: Uint8Array; sign_pk: Uint8Array }>(
      db,
      'SELECT chat_id,box_pk,sign_pk FROM chats ORDER BY chat_id',
    )
    return chats.map(({ chat_id, box_pk, sign_pk }) => {
      const head = last(db, chat_id)
      const rows = Number(db.prepare('SELECT count(*) AS n FROM journal WHERE chat_id=?').get(chat_id)!.n)
      if (head.seq !== rows) throw new Error('incomplete')
      return { chatId: chat_id, boxPk: encode(box_pk), signPk: encode(sign_pk), head, rows }
    })
  } finally {
    db.close()
  }
}

// Публикуем новый файл только после всех проверок. Существующую БД никогда не перезаписываем.
async function copy(path: string, target: string, verify: (file: string) => void) {
  if (!target || existsSync(target)) throw new Error('destination')
  const tmp = target + '.' + randomUUID() + '.tmp'
  writeFileSync(tmp, '', { mode: 0o600, flag: 'wx' })
  try {
    const src = openDB(path, true, true)
    try {
      await backup(src, tmp)
    } finally {
      src.close()
    }
    migrate(tmp)
    verify(tmp)
    linkSync(tmp, target)
  } finally {
    unlinkSync(tmp)
  }
}

export async function snapshot(path: string, target: string) {
  await copy(path, target, (tmp) => {
    writeFileSync(target + '.json', JSON.stringify(inspect(tmp)), { mode: 0o600, flag: 'wx' })
  })
}

export async function restore(source: string, target: string, latestManifest: string) {
  const expected = JSON.parse(readFileSync(source + '.json', 'utf8'))
  const latest = JSON.parse(readFileSync(latestManifest, 'utf8'))
  await copy(source, target, (tmp) => {
    const manifest = inspect(tmp)
    if (!isDeepStrictEqual(manifest, expected)) throw new Error('manifest_mismatch')
    if (!Array.isArray(latest)) throw new Error('invalid_checkpoint')
    const db = openDB(tmp, false)
    try {
      for (const saved of latest) {
        const chat = manifest.find((c) => c.chatId === saved.chatId)
        if (
          !chat ||
          chat.signPk !== saved.signPk ||
          chat.boxPk !== saved.boxPk ||
          !Number.isSafeInteger(saved.head.seq) ||
          saved.head.seq < 0 ||
          saved.head.seq > chat.head.seq ||
          !isDeepStrictEqual(last(db, chat.chatId, saved.head.seq), saved.head)
        )
          throw new Error('checkpoint_mismatch')
      }
      // Копия может не содержать более поздние отзывы согласия.
      db.exec(
        'UPDATE participants SET consent=0,reconcile=1; UPDATE chats SET checked_at=NULL,last_run=NULL;',
      )
    } finally {
      db.close()
    }
  })
}
