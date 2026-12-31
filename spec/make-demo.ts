// Локальная подготовка публичного примера. Рабочие чаты и база бота не используются.
import { readFileSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { append } from '../bot/journal.ts'
import { decode, ready, type Content, type JournalEvent, type Page } from '../shared/protocol.ts'
import { last, read, transaction } from '../shared/store.ts'
import vector from './vector-v1.json' with { type: 'json' }

await ready
const db = new DatabaseSync(':memory:')
const { chatId, rows } = vector.page
const chat = { chat_id: chatId, box_pk: decode(vector.boxPk) }
const anna = { id: '123456789', name: 'Анна', username: null }
const mikhail = { id: '234567890', name: 'Михаил', username: null }
const vera = { id: '345678901', name: 'Вера', username: null }

function add(time: string, event: JournalEvent) {
  const receivedAt = Date.parse(time + 'Z') + 125
  if (!append(db, chat, last(db, chatId), event, receivedAt)) throw new Error('Слишком большая запись')
}

function message(time: string, id: number, author: Content['author'], text: string, replyTo?: number) {
  add(time, {
    kind: 'message',
    data: {
      messageId: String(id),
      replyToId: replyTo ? String(replyTo) : null,
      threadId: null,
      author,
      text,
      sentAt: Date.parse(time + 'Z') / 1000,
      editedAt: null,
      entities: [],
      redacted: false,
    },
  })
}

db.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'))
transaction(db, () => {
  db.prepare(
    "INSERT INTO chats(chat_id,setup_id,box_pk,sign_pk,publication,start_msg_id) VALUES(?,?,?,?,'ready',1)",
  ).run(chatId, new Uint8Array(16), chat.box_pk, decode(vector.signPk))
  const insert = db.prepare('INSERT INTO journal VALUES(?,?,?,?,?)')
  for (const row of rows)
    insert.run(chatId, row.seq, row.receivedAt, decode(row.digest), decode(row.ciphertext))

  message('2027-01-15T08:01:12', 44, mikhail, 'Аванс получил, спасибо!')
  message('2027-01-15T08:01:25', 45, mikhail, 'Первый макет афиши пришлю в понедельник до 15:00.')
  message('2027-01-15T08:01:38', 46, mikhail, 'Какой формат нужен для печати?')
  message('2027-01-15T08:02:06', 47, anna, 'А3. И ещё нужна квадратная версия для соцсетей.', 46)
  message('2027-01-15T08:03:14', 48, vera, 'Дату и время открытия уже утвердили?')
  message(
    '2027-01-15T08:04:02',
    49,
    anna,
    'Да, открытие 23 января в 18:00.\nГалерея «Линия», второй этаж.',
    48,
  )
  add('2027-01-15T08:05:10', { kind: 'skipped', data: {} })
  message('2027-01-15T08:07:45', 50, vera, 'Типография ждёт макет во вторник до 12:00.')

  // ID 51 и 52 отсутствуют. Просмотрщик сам покажет разрыв перед записью № 16.
  message(
    '2027-01-18T11:24:30',
    53,
    mikhail,
    'Оба макета у вас на почте. Проверьте, пожалуйста, дату и адрес.',
  )
  message('2027-01-18T11:39:12', 54, anna, 'Всё верно. Утверждаю оба варианта, можно печатать.', 53)
  message('2027-01-18T12:05:03', 55, vera, 'Передала макет в типографию. Тираж заберу в четверг.')
})

const head = last(db, chatId)
const page: Page = {
  chatId,
  after: 0,
  through: head.seq,
  head: head.digest,
  rows: read(db, chatId, 0, head.seq, head.seq),
  more: false,
}
db.close()
writeFileSync(new URL('./demo-page.json', import.meta.url), JSON.stringify(page, null, 2) + '\n')
