import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { existsSync, readFileSync } from 'node:fs'
import { encode, zeroHash, type Head, type Row } from './protocol.ts'

export function migrate(path: string) {
  const db = new DatabaseSync(path)
  try {
    const version = db.prepare('PRAGMA user_version').get()!.user_version
    const schema = readFileSync(new URL('../spec/schema.sql', import.meta.url), 'utf8')
    if (version === 0) db.exec(schema)
    else if (version === 1) {
      // В v1 подключались только супергруппы. Таблица переходов была не во всех сборках.
      transaction(db, () => {
        db.exec(`CREATE TABLE IF NOT EXISTS group_upgrades (
          group_id TEXT PRIMARY KEY, supergroup_id TEXT NOT NULL UNIQUE
        ) STRICT, WITHOUT ROWID;
        ALTER TABLE chats ADD COLUMN chat_type TEXT NOT NULL DEFAULT 'supergroup'
          CHECK(chat_type IN ('group','supergroup'));
        PRAGMA user_version=2;`)
      })
    }
    if (version === 1 || version === 2) {
      // Та же секция ALTER TABLE, что и при создании пустой БД.
      const migration = schema.split(/^-- v3\s*$/m)[1]?.split('COMMIT;')[0]
      if (!migration) throw new Error('schema_migration')
      transaction(db, () => db.exec(migration))
    } else if (version !== 0 && version !== 3) throw new Error('schema_version')
    if (
      db.prepare('PRAGMA integrity_check').get()!.integrity_check !== 'ok' ||
      db.prepare('PRAGMA foreign_key_check').get()
    )
      throw new Error('integrity')
  } finally {
    db.close()
  }
}

export function openDB(path: string, readOnly: boolean, legacyBackup = false) {
  if (!existsSync(path)) throw new Error('missing_database')
  const db = new DatabaseSync(path, { readOnly })
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;')
  db.exec(readOnly ? 'PRAGMA query_only=ON' : 'PRAGMA synchronous=FULL')
  const version = db.prepare('PRAGMA user_version').get()!.user_version
  if (version !== 3 && !(readOnly && legacyBackup && (version === 1 || version === 2))) {
    db.close()
    throw new Error('schema_version')
  }
  return db
}

export function transaction<T>(db: DatabaseSync, fn: () => T, write = true): T {
  db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN')
  try {
    const value = fn()
    db.exec('COMMIT')
    return value
  } catch (e) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw e
  }
}

export function get<T>(db: DatabaseSync, sql: string, ...args: SQLInputValue[]): T | undefined {
  return db.prepare(sql).get(...args) as T | undefined
}
export function all<T>(db: DatabaseSync, sql: string, ...args: SQLInputValue[]): T[] {
  return db.prepare(sql).all(...args) as T[]
}

export function last(db: DatabaseSync, chat: string, seq?: number): Head {
  const row =
    seq === undefined
      ? db
          .prepare('SELECT seq,digest,received_at FROM journal WHERE chat_id=? ORDER BY seq DESC LIMIT 1')
          .get(chat)
      : db.prepare('SELECT seq,digest,received_at FROM journal WHERE chat_id=? AND seq=?').get(chat, seq)
  return row
    ? { seq: Number(row.seq), digest: encode(row.digest as Uint8Array), receivedAt: Number(row.received_at) }
    : { seq: 0, digest: zeroHash, receivedAt: 0 }
}

export function read(db: DatabaseSync, chat: string, after: number, through: number, limit: number): Row[] {
  const rows: Row[] = []
  let size = 512
  for (const r of db
    .prepare(
      'SELECT seq,digest,received_at,ciphertext FROM journal WHERE chat_id=? AND seq>? AND seq<=? ORDER BY seq LIMIT ?',
    )
    .iterate(chat, after, through, limit)) {
    const row = {
      seq: Number(r.seq),
      receivedAt: Number(r.received_at),
      digest: encode(r.digest as Uint8Array),
      ciphertext: encode(r.ciphertext as Uint8Array),
    }
    size += JSON.stringify(row).length + 1
    if (size > 2 * 1024 * 1024) break
    rows.push(row)
  }
  return rows
}
