import { WebSocket } from 'ws'
import { guard, safeMessage, Limiter } from './guards.mjs'

export function send(ws, msg) {
  if (ws.readyState !== WebSocket.OPEN) return
  if (ws.bufferedAmount > 12 * 1024 * 1024) {
    ws.terminate()
    return
  }
  ws.send(JSON.stringify(msg))
}
export function errorFrame(e, at) {
  return { type: 'error', at, reason: safeMessage(e) }
}
export function listen(ws, fn, { limit = 200 } = {}) {
  const limiter = new Limiter()
  ws.on('error', () => ws.terminate())
  ws.on('message', async (bytes, binary) => {
    let at = 'request'
    try {
      if (binary || !limiter.allow('packet', limit, 10000)) {
        ws.close(1008, 'Rate limit')
        return
      }
      const data = JSON.parse(bytes.toString())
      guard(data && typeof data.type === 'string' && data.type.length < 48)
      at = data.type
      await fn(data, bytes.length)
    } catch (e) {
      send(ws, errorFrame(e, at))
    }
  })
}
