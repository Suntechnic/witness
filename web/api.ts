import Fastify, { type FastifyReply } from 'fastify'
import type { DatabaseSync } from 'node:sqlite'
import sodium from 'libsodium-wrappers-sumo'
import { decode, encode, isChat, pack, ready, type Challenge, type Page } from '../shared/protocol.ts'
import { get, last, read, transaction } from '../shared/store.ts'

class Budgets {
  windows = new Map<string, number[]>()
  cleanup(now: number) {
    for (const [k, v] of this.windows) if (v.at(-1)! <= now - 60000) this.windows.delete(k)
  }
  wait(key: string, now: number, max: number, spend = true) {
    const times = (this.windows.get(key) ?? []).filter((t) => t > now - 60000)
    if (times.length >= max) return Math.max(1, Math.ceil((times[0] + 60000 - now) / 1000))
    if (spend) {
      if (this.windows.size >= 20000 && !this.windows.has(key)) return 60
      times.push(now)
      this.windows.set(key, times)
    }
    return 0
  }
}

function limited(reply: FastifyReply, seconds: number) {
  return reply.code(429).header('Retry-After', seconds).send({ error: 'rate_limited' })
}
function invalid(reply: FastifyReply) {
  return reply.code(400).send({ error: 'invalid_request' })
}
type Options = { origin: string; db: DatabaseSync; clock?: () => number; trustedProxy?: string }
type Input = { Params: { chatId: string }; Body: Record<string, unknown> }

export async function makeAPI({ origin, db, clock = Date.now, trustedProxy }: Options) {
  await ready
  const app = Fastify({ logger: false, bodyLimit: 4096, trustProxy: trustedProxy || false })
  const pending = new Map<string, Challenge>()
  const limits = new Budgets()
  const cleanup = setInterval(() => {
    const now = clock()
    for (const [key, c] of pending) if (c.expiresAt * 1000 <= now) pending.delete(key)
    limits.cleanup(now)
  }, 10000)
  cleanup.unref()
  app.addHook('onClose', async () => {
    clearInterval(cleanup)
    pending.clear()
  })
  app.addHook('onRequest', async (req, reply) => {
    reply.headers({
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Content-Security-Policy':
        "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; connect-src 'self'; img-src 'self' data:; font-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    })
    if (!req.url.startsWith('/api/')) return
    const delay = limits.wait('ip:' + req.ip, clock(), 120)
    if (delay) return limited(reply, delay)
    if (req.headers.origin && req.headers.origin !== origin) return invalid(reply)
    if (req.url.includes('?')) return invalid(reply)
    if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
      return reply.code(415).send({ error: 'invalid_request' })
    }
  })
  // Оба входных объекта плоские, строго из двух примитивных полей.
  app.removeContentTypeParser('application/json')
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, raw, done) => {
    try {
      const body = JSON.parse(String(raw))
      const names = String(raw).match(/"(?:[^"\\]|\\.)*"\s*:/g)
      if (
        !body ||
        typeof body !== 'object' ||
        Array.isArray(body) ||
        names?.length !== 2 ||
        Object.keys(body).length !== 2
      )
        throw new Error()
      done(null, body)
    } catch {
      done(Object.assign(new Error('invalid_request'), { statusCode: 400 }))
    }
  })
  app.setErrorHandler((e, _req, reply) => {
    const code = (e as { statusCode?: number }).statusCode
    if (code && [400, 413, 415].includes(code)) return reply.code(code).send({ error: 'invalid_request' })
    console.error('web_unavailable')
    return reply.code(503).send({ error: 'unavailable' })
  })
  app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: 'invalid_request' }))
  app.post<Input>('/api/v1/chats/:chatId/challenge', async (req, reply) => {
    const { chatId } = req.params
    const { after, through } = req.body
    if (
      !isChat(chatId) ||
      typeof after !== 'number' ||
      !Number.isSafeInteger(after) ||
      !(
        (after === 0 && through === null) ||
        (after > 0 && typeof through === 'number' && Number.isSafeInteger(through) && through > after)
      )
    ) {
      return invalid(reply)
    }
    const now = clock()
    const delay = limits.wait('challenge:' + req.ip + ':' + chatId, now, 60)
    if (delay) return limited(reply, delay)
    if (pending.size >= 10000) return reply.code(503).send({ error: 'unavailable' })
    const c: Challenge = {
      v: 1,
      op: 'witness.read',
      aud: origin,
      chatId,
      after,
      through,
      nonce: encode(sodium.randombytes_buf(32)),
      expiresAt: Math.floor(now / 1000) + 60,
    }
    pending.set(c.nonce, c)
    return c
  })
  app.post<Input>('/api/v1/chats/:chatId/records', async (req, reply) => {
    const { chatId } = req.params
    const { nonce, signature } = req.body
    if (!isChat(chatId) || typeof nonce !== 'string' || typeof signature !== 'string') return invalid(reply)
    const saved = pending.get(nonce)
    pending.delete(nonce)
    const now = clock()
    const budget = 'failure:' + req.ip + ':' + chatId
    const delay = limits.wait(budget, now, 10, false)
    if (delay) return limited(reply, delay)
    let sig
    try {
      decode(nonce, 32)
      sig = decode(signature, 64)
    } catch {
      return invalid(reply)
    }
    const deny = () => {
      limits.wait(budget, now, 10)
      return reply.code(401).send({ error: 'unauthorized' })
    }
    if (
      !saved ||
      saved.chatId !== chatId ||
      saved.expiresAt * 1000 <= now ||
      saved.aud !== origin ||
      saved.op !== 'witness.read'
    )
      return deny()
    const chat = get<{ sign_pk: Uint8Array }>(
      db,
      'SELECT sign_pk FROM chats WHERE chat_id=? AND publication=?',
      chatId,
      'ready',
    )
    if (!chat || !sodium.crypto_sign_verify_detached(sig, pack(saved), chat.sign_pk)) return deny()

    const page = transaction(
      db,
      (): Page | undefined => {
        const after = saved.after
        const end = last(db, chatId, saved.through ?? undefined)
        if (saved.through !== null && saved.through !== end.seq) return
        const rows = read(db, chatId, after, end.seq, 100)
        if ((rows.length === 0 && end.seq > after) || rows.some((row, i) => row.seq !== after + i + 1)) return
        return {
          chatId,
          after,
          through: end.seq,
          head: end.digest,
          rows,
          more: after + rows.length < end.seq,
        }
      },
      false,
    )
    if (!page) return reply.code(409).send({ error: 'snapshot_unavailable' })
    return page
  })
  return app
}
