import sodium from 'libsodium-wrappers-sumo'
import canonicalize from 'canonicalize'

export const ready = sodium.ready
export const zeroHash = 'A'.repeat(43)
export const maxPlain = 262144
export const isChat = (id: string) => /^-[1-9]\d{0,15}$/.test(id) && Number.isSafeInteger(Number(id))
export const encode = (data: Uint8Array) => sodium.to_base64(data, sodium.base64_variants.URLSAFE_NO_PADDING)

export function decode(s: string, length?: number) {
  if (typeof s !== 'string' || !/^[\w-]+$/.test(s) || (length && s.length !== Math.ceil((length * 4) / 3))) {
    throw new Error('invalid_encoding')
  }
  const bytes = sodium.from_base64(s, sodium.base64_variants.URLSAFE_NO_PADDING)
  if (encode(bytes) !== s || (length && bytes.length !== length)) throw new Error('invalid_encoding')
  return bytes
}

const utf8 = new TextEncoder()
export function pack(value: object) {
  return utf8.encode(canonicalize(value))
}
export function digest(data: Uint8Array) {
  return encode(sodium.crypto_generichash(32, data, null))
}
export function derive(master: Uint8Array) {
  const boxSeed = sodium.crypto_kdf_derive_from_key(32, 1, 'WITBOX01', master)
  const signSeed = sodium.crypto_kdf_derive_from_key(32, 2, 'WITSIG01', master)
  try {
    return { box: sodium.crypto_box_seed_keypair(boxSeed), sign: sodium.crypto_sign_seed_keypair(signSeed) }
  } finally {
    sodium.memzero(boxSeed)
    sodium.memzero(signSeed)
  }
}
export type Keys = ReturnType<typeof derive>
export function forget(keys: Keys) {
  sodium.memzero(keys.box.privateKey)
  sodium.memzero(keys.sign.privateKey)
}

export const styles = [
  'bold',
  'italic',
  'underline',
  'strikethrough',
  'spoiler',
  'code',
  'pre',
  'blockquote',
  'expandable_blockquote',
]
export type Entity = { type: string; offset: number; length: number }
export type Content = {
  messageId: string
  replyToId: string | null
  threadId: string | null
  author: { id: string; name: string; username: string | null }
  text: string
  redacted: boolean
  sentAt: number
  editedAt: number | null
  entities: Entity[]
}
export const reasons = ['absent', 'rights', 'unknown', 'consent', 'policy'] as const
export type Reason = (typeof reasons)[number]
export const skipReasons = ['consent', 'author', 'invalid'] as const
export type SkipReason = (typeof skipReasons)[number]
export type JournalEvent =
  | { kind: 'message'; data: Content & { gapCovered?: true } }
  | { kind: 'edit'; data: Content }
  | { kind: 'pause'; data: { reason: Reason } }
  | { kind: 'restart'; data: { lost: number | null } | { mode: 'planned' | 'unexpected' } }
  | { kind: 'skipped'; data: { reason?: SkipReason } }
  | { kind: 'start' | 'resume' | 'upgrade'; data: Record<string, never> }
export type Entry = JournalEvent & {
  v: 1
  chatId: string
  seq: number
  receivedAt: number
  prev: string
  nonce: string
}
export type Verified = { record: Entry; digest: string }
export type Head = { seq: number; digest: string; receivedAt: number }
export type Row = Head & { ciphertext: string }
export type Cursor = { after: number; through: number | null }
export type Challenge = Cursor & {
  v: 1
  op: 'witness.read'
  aud: string
  chatId: string
  nonce: string
  expiresAt: number
}
export type Page = {
  chatId: string
  after: number
  through: number
  head: string
  rows: Row[]
  more: boolean
}
export type Archive = {
  format: 'witness.export.v1'
  chatId: string
  through: number
  head: string
  records: Verified[]
}

export function validSpan({ type, offset, length }: Entity, text: string) {
  const split = (n: number) => n > 0 && n < text.length && /[\udc00-\udfff]/.test(text[n])
  return (
    styles.includes(type) &&
    Number.isSafeInteger(offset) &&
    Number.isSafeInteger(length) &&
    offset >= 0 &&
    length > 0 &&
    offset + length <= text.length &&
    !split(offset) &&
    !split(offset + length)
  )
}
