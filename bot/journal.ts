import type { DatabaseSync } from 'node:sqlite'
import type { Message } from 'grammy/types'
import sodium from 'libsodium-wrappers-sumo'
import {
  decode,
  digest,
  encode,
  maxPlain,
  pack,
  validSpan,
  type Entry,
  type JournalEvent,
  type Head,
} from '../shared/protocol.ts'
import { last } from '../shared/store.ts'

export function redact(value: string) {
  return value
    .replace(/https?:\/\/[^\s/#]+\/c\/-\d+#[\w-]{43}/gi, '[скрыто]')
    .replace(/(?<![\w-])[\w-]{43}(?![\w-])/g, '[скрыто]')
}

export function normalize(msg: Message, edit: boolean): JournalEvent | undefined {
  if (!msg.from || !msg.text || msg.from.is_bot || msg.sender_chat) return
  const user = msg.from
  const originalName = [user.first_name, user.last_name].filter(Boolean).join(' ')
  const positive = (n: number) => Number.isSafeInteger(n) && n > 0
  const date = (n: number) => Number.isSafeInteger(n) && n >= 0
  if (
    !positive(msg.message_id) ||
    !positive(user.id) ||
    !date(msg.date) ||
    (msg.edit_date !== undefined && !date(msg.edit_date)) ||
    (msg.message_thread_id !== undefined && !positive(msg.message_thread_id)) ||
    ![msg.text, originalName, user.username ?? ''].every((v) => v.isWellFormed())
  )
    return
  const text = redact(msg.text),
    name = redact(originalName)
  const username = user.username ? redact(user.username) : null
  const reply = msg.reply_to_message
  return {
    kind: edit ? 'edit' : 'message',
    data: {
      messageId: String(msg.message_id),
      replyToId:
        reply && reply.chat.id === msg.chat.id && positive(reply.message_id)
          ? String(reply.message_id)
          : null,
      threadId: msg.message_thread_id ? String(msg.message_thread_id) : null,
      author: { id: String(user.id), name, username },
      sentAt: msg.date,
      editedAt: edit ? (msg.edit_date ?? null) : null,
      text,
      redacted: text !== msg.text || name !== originalName || username !== (user.username ?? null),
      entities:
        text !== msg.text
          ? []
          : (msg.entities ?? [])
              .map(({ type, offset, length }) => ({ type, offset, length }))
              .filter((e) => validSpan(e, text)),
    },
  }
}

export type PublicChat = { chat_id: string; box_pk: Uint8Array }
export function append(db: DatabaseSync, chat: PublicChat, head: Head, event: JournalEvent, now: number) {
  if (!db.isTransaction) throw new Error('transaction_required')
  const current = last(db, chat.chat_id)
  if (head.seq !== current.seq || head.digest !== current.digest) throw new Error('head_changed')
  const entry: Entry = {
    v: 1,
    chatId: chat.chat_id,
    seq: head.seq + 1,
    receivedAt: now,
    prev: head.digest,
    nonce: encode(sodium.randombytes_buf(16)),
    ...event,
  }
  const bytes = pack(entry)
  try {
    if (bytes.length > maxPlain) return false
    const cipher = sodium.crypto_box_seal(bytes, chat.box_pk)
    db.prepare('INSERT INTO journal(chat_id,seq,received_at,digest,ciphertext) VALUES(?,?,?,?,?)').run(
      chat.chat_id,
      entry.seq,
      now,
      decode(digest(bytes), 32),
      cipher,
    )
    return true
  } finally {
    sodium.memzero(bytes)
  }
}
