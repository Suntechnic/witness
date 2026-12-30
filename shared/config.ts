import { isChat } from './protocol.ts'

export function origin(value = process.env.PUBLIC_ORIGIN) {
  if (!value || value.length > 255) throw new Error('PUBLIC_ORIGIN')
  const url = new URL(value)
  if (
    url.origin !== value ||
    (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
  ) {
    throw new Error('PUBLIC_ORIGIN')
  }
  return url.origin
}

export function dbPath() {
  const path = process.env.DB_PATH
  if (!path) throw new Error('DB_PATH')
  return path
}

export function accessPolicy() {
  const mode = process.env.ACCESS_MODE
  if (mode !== 'allowlist' && mode !== 'public') throw new Error('ACCESS_MODE')
  const ids = new Set(
    (process.env.ALLOWED_CHAT_IDS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  )
  if (![...ids].every(isChat)) throw new Error('ALLOWED_CHAT_IDS')
  return {
    allows: (chat: string) => mode === 'public' || ids.has(chat),
    initialChats: mode === 'allowlist' ? [...ids] : [],
  }
}
