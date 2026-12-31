import sodium from 'libsodium-wrappers-sumo'
import {
  decode,
  digest,
  validSpan,
  type Entry,
  type Content,
  type Challenge,
  type Archive,
  type Page,
  reasons,
  skipReasons,
  pack,
  zeroHash,
  encode,
  maxPlain,
  type Keys,
} from '../../shared/protocol.ts'

function exact(x: unknown, keys: string): boolean {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return false
  const expected = keys ? keys.split(' ') : []
  return Object.keys(x).length === expected.length && expected.every((k) => Object.hasOwn(x, k))
}
const nat = (x: unknown) => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0
const id = (x: unknown) =>
  typeof x === 'string' && /^[1-9]\d{0,15}$/.test(x) && Number.isSafeInteger(Number(x))
const validString = (x: unknown): x is string => typeof x === 'string' && x.isWellFormed()
const nullable = (x: unknown) => x === null || id(x)

function content(c: Content & { gapCovered?: true }, original = false) {
  const keys = 'messageId replyToId threadId author sentAt editedAt text redacted entities'
  return (
    (exact(c, keys) || (original && exact(c, keys + ' gapCovered') && c.gapCovered === true)) &&
    id(c.messageId) &&
    nullable(c.replyToId) &&
    nullable(c.threadId) &&
    nat(c.sentAt) &&
    (c.editedAt === null || nat(c.editedAt)) &&
    exact(c.author, 'id name username') &&
    id(c.author.id) &&
    validString(c.author.name) &&
    (c.author.username === null || validString(c.author.username)) &&
    validString(c.text) &&
    typeof c.redacted === 'boolean' &&
    Array.isArray(c.entities) &&
    c.entities.every((e) => exact(e, 'type offset length') && validSpan(e, c.text))
  )
}
function event(r: Entry) {
  if (!exact(r, 'v chatId seq kind receivedAt prev nonce data')) return false
  decode(r.nonce, 16)
  switch (r.kind) {
    case 'start':
    case 'resume':
    case 'upgrade':
      return exact(r.data, '')
    case 'skipped':
      return exact(r.data, '') || (exact(r.data, 'reason') && skipReasons.includes(r.data.reason!))
    case 'restart':
      if ('mode' in r.data)
        return exact(r.data, 'mode') && (r.data.mode === 'planned' || r.data.mode === 'unexpected')
      return exact(r.data, 'lost') && (r.data.lost === null || nat(r.data.lost))
    case 'pause':
      return exact(r.data, 'reason') && reasons.includes(r.data.reason)
    case 'message':
      return content(r.data, true) && r.data.editedAt === null
    case 'edit':
      return content(r.data)
    default:
      return false
  }
}

export class ReadError extends Error {
  code: string
  seq?: number
  wait?: number
  constructor(code: string, seq?: number, wait?: number) {
    super(code)
    this.code = code
    this.seq = seq
    this.wait = wait
  }
}

export class Reader {
  chatId: string
  keys: Keys
  records: Archive['records'] = []
  through: number | null = null
  head = zeroHash
  prev = zeroHash
  size = 0
  constructor(chatId: string, keys: Keys) {
    this.chatId = chatId
    this.keys = keys
  }

  proof(c: Challenge, origin: string) {
    if (
      !exact(c, 'v op aud chatId after through nonce expiresAt') ||
      c.v !== 1 ||
      c.op !== 'witness.read' ||
      c.aud !== origin ||
      c.chatId !== this.chatId ||
      c.after !== this.records.length ||
      c.through !== this.through ||
      !nat(c.expiresAt)
    )
      throw new ReadError('challenge')
    decode(c.nonce, 32)
    return {
      nonce: c.nonce,
      signature: encode(sodium.crypto_sign_detached(pack(c), this.keys.sign.privateKey)),
    }
  }

  accept(page: Page): Archive | undefined {
    try {
      if (
        !exact(page, 'chatId after through head rows more') ||
        page.chatId !== this.chatId ||
        page.after !== this.records.length ||
        !nat(page.through) ||
        !Array.isArray(page.rows) ||
        page.rows.length > 100 ||
        (this.through !== null && (page.through !== this.through || page.head !== this.head)) ||
        (!page.rows.length && page.through !== 0)
      )
        throw new Error()
      decode(page.head, 32)
      this.through = page.through
      this.head = page.head
      for (const row of page.rows) {
        if (
          !exact(row, 'seq receivedAt digest ciphertext') ||
          row.seq !== this.records.length + 1 ||
          !nat(row.receivedAt) ||
          row.seq > page.through ||
          typeof row.ciphertext !== 'string' ||
          row.ciphertext.length > 349590
        )
          throw new Error()
        const cipher = decode(row.ciphertext)
        if (cipher.length < 49 || cipher.length > maxPlain + 48) throw new Error()
        const plain = sodium.crypto_box_seal_open(cipher, this.keys.box.publicKey, this.keys.box.privateKey)
        try {
          this.size += plain.length
          if (this.size > 128 * 1024 * 1024) throw new ReadError('limit')
          const r: Entry = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plain))
          if (r.v !== 1) throw new ReadError('version', row.seq)
          if (
            !event(r) ||
            r.chatId !== this.chatId ||
            r.seq !== row.seq ||
            r.receivedAt !== row.receivedAt ||
            r.prev !== this.prev ||
            !sodium.memcmp(pack(r), plain) ||
            digest(plain) !== row.digest
          )
            throw new Error()
          this.records.push({ record: r, digest: row.digest })
          this.prev = row.digest
        } finally {
          sodium.memzero(plain)
        }
      }
      const remaining = this.records.length < page.through
      if (page.more !== remaining) throw new Error()
      if (page.more) return
      if (this.prev !== page.head) throw new ReadError('broken', page.through)
      return {
        format: 'witness.export.v1',
        chatId: this.chatId,
        through: page.through,
        head: page.head,
        records: this.records,
      }
    } catch (e) {
      if (e instanceof ReadError) throw e
      throw new ReadError('broken', this.records.length + 1)
    }
  }
}

async function post(path: string, body: object) {
  let res: Response
  try {
    res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store',
      credentials: 'omit',
      mode: 'same-origin',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(20000),
      body: JSON.stringify(body),
    })
  } catch {
    throw new ReadError('network')
  }
  if (res.status === 401) throw new ReadError('auth')
  if (res.status === 429) throw new ReadError('rate', undefined, Number(res.headers.get('Retry-After')) || 60)
  if (res.status === 409) throw new ReadError('snapshot')
  if (!res.ok) throw new ReadError('unavailable')
  return res.json()
}

export async function fetchArchive(
  chat: string,
  keys: Keys,
  progress: (n: number, total: number, wait?: number) => void,
) {
  const reader = new Reader(chat, keys)
  const path = '/api/v1/chats/' + chat + '/'
  for (;;) {
    let page: Page
    for (let attempt = 0; ; attempt++) {
      try {
        const c = await post(path + 'challenge', { after: reader.records.length, through: reader.through })
        page = await post(path + 'records', reader.proof(c, location.origin))
        break
      } catch (e) {
        if (attempt || !(e instanceof ReadError)) throw e
        // Если журнал длиннее минутной квоты, продолжаем с той же границы.
        if (e.code === 'rate' && e.wait && e.wait > 0 && e.wait <= 60) {
          progress(reader.records.length, reader.through ?? 0, e.wait)
          await new Promise((resolve) => setTimeout(resolve, e.wait! * 1000))
        } else if (!['auth', 'network'].includes(e.code)) throw e
      }
    }
    const result = reader.accept(page)
    progress(reader.records.length, page.through)
    if (result) return result
  }
}
