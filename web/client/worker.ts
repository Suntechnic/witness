import sodium from 'libsodium-wrappers-sumo'
import { ready, derive, forget, decode, isChat, type Keys } from '../../shared/protocol.ts'
import { fetchArchive, Reader, ReadError } from './reader.ts'

let keys: Keys | undefined
let chat = ''
self.onmessage = async ({ data }) => {
  try {
    await ready
    if (data.close) {
      if (keys) forget(keys)
      keys = undefined
      self.postMessage({ closed: true })
      return
    }
    if (data.demo) {
      const fixture = (await import('../../spec/vector-v1.json')).default
      const demo = derive(Uint8Array.from({ length: 32 }, (_, i) => i))
      try {
        self.postMessage({ archive: new Reader(fixture.page.chatId, demo).accept(fixture.page) })
      } finally {
        forget(demo)
      }
      return
    }
    if (data.secret) {
      if (!isChat(data.chatId)) throw new ReadError('link')
      let bytes
      try {
        bytes = decode(data.secret, 32)
      } catch {
        throw new ReadError('link')
      }
      data.secret = ''
      try {
        keys = derive(bytes)
        chat = data.chatId
      } finally {
        sodium.memzero(bytes)
      }
    }
    if (!keys) throw new ReadError('link')
    const archive = await fetchArchive(chat, keys, (n, total, wait) => self.postMessage({ n, total, wait }))
    self.postMessage({ archive })
  } catch (e) {
    const err = e instanceof ReadError ? e : new ReadError('unavailable')
    self.postMessage({ code: err.code, seq: err.seq, wait: err.wait })
  }
}
