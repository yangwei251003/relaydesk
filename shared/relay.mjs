// Supabase Realtime v1 broadcast. Never persist frames or give the broker
// a device identity key, the host private key or plaintext application data.
import nacl from 'tweetnacl'
import { deflateSync, inflateSync } from 'fflate'

const enc = new TextEncoder()
const dec = new TextDecoder('utf-8', { fatal: true })
export function b64(a) {
  let s = ''
  for (let i = 0; i < a.length; i += 16384) s += String.fromCharCode(...a.subarray(i, i + 16384))
  return btoa(s).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}
export function bytes(s) {
  if (typeof s !== 'string' || !/^[\w-]+$/.test(s)) throw Error('编码无效')
  return Uint8Array.from(atob(s.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0))
}
export function decodeAddress(address) {
  const [ref, key, host, extra] = address.split('.')
  if (
    extra !== undefined ||
    !/^[a-z0-9]{20}$/.test(ref) ||
    !/^sb_publishable_[\w-]{15,100}$/.test(key) ||
    !/^[-\w]{43}$/.test(host) ||
    bytes(host).length !== 32
  )
    throw Error('主机地址无效')
  return { ref, key, host }
}
export function parseLink(value) {
  const u = new URL(value)
  if (!['https:', 'http:'].includes(u.protocol)) throw Error('链接无效')
  const args = new URLSearchParams(u.hash.slice(1))
  const relay = args.get('relay')
  if (relay) decodeAddress(relay)
  return { origin: u.origin, relay, code: args.get('code') || '' }
}
export function makeLink(endpoint, code) {
  const u = new URL(endpoint)
  const params = new URLSearchParams(u.hash.slice(1))
  if (code) params.set('code', code)
  u.hash = params.toString()
  return u.href
}
class EventBus {
  handlers = new Map()
  on(k, cb) {
    if (!this.handlers.has(k)) this.handlers.set(k, new Set())
    this.handlers.get(k).add(cb)
    return this
  }
  once(k, cb) {
    const once = (...a) => {
      this.handlers.get(k)?.delete(once)
      cb(...a)
    }
    return this.on(k, once)
  }
  emit(k, ...args) {
    for (const fn of this.handlers.get(k) || []) fn(...args)
  }
}
class Broadcast extends EventBus {
  constructor(address, Socket) {
    super()
    const { ref, key, host } = decodeAddress(address)
    this.topic = 'realtime:rd1-' + host
    this.ws = new Socket(
      'wss://' + ref + '.supabase.co/realtime/v1/websocket?apikey=' + key + '&vsn=1.0.0',
    )
    this.serial = 0
    this.timer = setTimeout(() => this.close('连接中继超时'), 25000)
    this.ws.onopen = () => {
      this.write('phx_join', {
        config: { broadcast: { ack: false, self: false }, presence: { enabled: false }, private: false },
      })
    }
    this.ws.onmessage = (e) => {
      try {
        if (typeof e.data !== 'string' || e.data.length > 300000) return
        const x = JSON.parse(e.data)
        if (x.event === 'phx_reply' && x.ref === '1') {
          if (x.payload?.status !== 'ok') {
            this.close('中继拒绝连接')
            return
          }
          clearTimeout(this.timer)
          this.live = true
          this.last = Date.now()
          this.beat = setInterval(() => {
            if (Date.now() - this.last > 51000) this.close('中继心跳超时')
            else this.write('heartbeat', {}, 'phoenix')
          }, 20000)
          this.emit('open')
        } else if (x.event === 'phx_reply' && x.topic === 'phoenix') this.last = Date.now()
        else if (
          x.event === 'phx_error' ||
          x.event === 'phx_close' ||
          (x.event === 'system' && x.payload?.status === 'error')
        )
          this.close('中继会话已结束')
        else if (x.event === 'broadcast' && x.topic === this.topic && x.payload?.event === 'wire')
          this.emit('frame', x.payload.payload)
      } catch {
        /* Discard malformed broadcast packets from the public transport. */
      }
    }
    this.ws.onerror = () => this.close('无法连接中继')
    this.ws.onclose = () => this.close('中继连接中断')
  }
  write(event, payload, topic = this.topic) {
    if (this.ws.readyState === 1)
      this.ws.send(
        JSON.stringify({
          topic,
          event,
          payload,
          ref: String(++this.serial),
          join_ref: topic === 'phoenix' ? null : '1',
        }),
      )
  }
  post(payload) {
    this.write('broadcast', { type: 'broadcast', event: 'wire', payload })
  }
  close(reason = '已关闭') {
    if (this.closed) return
    this.closed = true
    this.live = false
    clearTimeout(this.timer)
    clearInterval(this.beat)
    try {
      this.ws.close()
    } catch {}
    this.emit('close', reason)
  }
}

// A new client box key is generated per connection. The host public key
// is pinned by the out-of-band pairing link. Device login still requires
// a distinct P-256 signature over the fresh challenge inside this tunnel.
class SealedSocket extends EventBus {
  readyState = 1
  queue = []
  parts = []
  outbound = []
  received = 0
  sent = 0
  size = 0
  constructor(broker, hostSide, keys, peer) {
    super()
    this.broker = broker
    this.hostSide = hostSide
    this.id = hostSide ? b64(peer) : b64(keys.publicKey)
    this.key = nacl.box.before(peer, keys.secretKey)
    this.session = hostSide ? b64(nacl.randomBytes(20)) : ''
    this.last = Date.now()
  }
  get bufferedAmount() {
    return this.size + (this.broker.ws.bufferedAmount || 0)
  }
  send(text) {
    if (this.readyState !== 1) return
    if (typeof text !== 'string' || text.length > 11534336 || this.size > 12000000) {
      this.terminate()
      return
    }
    this.size += text.length
    this.queue.push(text)
    if (!this.flushTimer) this.flushTimer = setTimeout(() => this.flush(), this.hostSide ? 80 : 5)
  }
  flush() {
    clearTimeout(this.flushTimer)
    this.flushTimer = null
    if (!this.queue.length) return
    const original = enc.encode(JSON.stringify(this.queue))
    if (original.length > 12582912) {
      this.terminate()
      return
    }
    const zipped = original.length > 900 ? deflateSync(original, { level: 3 }) : null
    const content = zipped && zipped.length < original.length ? zipped : original
    const payload = new Uint8Array(content.length + 5)
    const view = new DataView(payload.buffer)
    view.setUint32(0, original.length)
    payload[4] = content === original ? 0 : 1
    payload.set(content, 5)
    this.queue = []
    this.size = 0
    for (let i = 0; i < payload.length; i += 7800) {
      const chunk = payload.subarray(i, i + 7800)
      this.outbound.push([i + chunk.length < payload.length ? 'part' : 'end', chunk])
    }
    if (this.outbound.length > 1700) {
      this.terminate()
      return
    }
    this.drain()
  }
  drain() {
    if (this.running || this.readyState !== 1) return
    const item = this.outbound.shift()
    if (!item) return
    this.packet(...item)
    if (item[1].length > 2500 || this.outbound.length)
      this.running = setTimeout(() => {
        this.running = null
        this.drain()
      }, 130)
  }
  packet(op, data = new Uint8Array()) {
    if (!this.broker.live || !this.session) return
    const head = enc.encode([this.hostSide ? 'h' : 'c', this.session, ++this.sent, op].join(' ') + '\n')
    const buf = new Uint8Array(head.length + data.length)
    buf.set(head)
    buf.set(data, head.length)
    const nonce = nacl.randomBytes(nacl.box.nonceLength)
    const body = nacl.box.after(buf, nonce, this.key)
    this.broker.post({ id: this.id, from: this.hostSide ? 'h' : 'c', n: b64(nonce), data: b64(body) })
  }
  receive(f) {
    if (
      this.readyState !== 1 ||
      !f ||
      f.id !== this.id ||
      f.from !== (this.hostSide ? 'c' : 'h') ||
      !f.data ||
      f.data.length > 180000 ||
      f.n?.length !== 32
    )
      return
    let data
    try {
      data = nacl.box.open.after(bytes(f.data), bytes(f.n), this.key)
    } catch {
      return
    }
    if (!data) return
    const i = data.indexOf(10)
    if (i < 0 || i > 80) return
    const [side, session, seq, op] = dec.decode(data.subarray(0, i)).split(' ')
    if (
      side !== f.from ||
      !session ||
      (this.session && session !== this.session) ||
      Number(seq) <= this.received
    )
      return
    if (Number(seq) !== this.received + 1) {
      this.terminate()
      return
    }
    this.session = session
    this.received++
    this.last = Date.now()
    if (op === 'ping' && !this.hostSide) {
      this.packet('pong')
      this.emit('ping')
      return
    }
    if (op === 'pong' && this.hostSide) {
      this.emit('pong')
      return
    }
    if (op === 'close') {
      this.terminate()
      return
    }
    if (op !== 'part' && op !== 'end') return
    this.parts.push(data.subarray(i + 1))
    this.emit('progress')
    if (this.parts.length > 1650 || data.length - i > 7801) {
      this.terminate()
      return
    }
    if (op === 'end') {
      const all = new Uint8Array(this.parts.reduce((n, x) => n + x.length, 0))
      let pos = 0
      for (const part of this.parts) {
        all.set(part, pos)
        pos += part.length
      }
      this.parts = []
      try {
        const len = new DataView(all.buffer).getUint32(0)
        if (len > 12582912 || len < 2) throw Error()
        const body =
          all[4] === 1 ? inflateSync(all.subarray(5), { out: new Uint8Array(len) }) : all.subarray(5)
        if (body.length !== len) throw Error()
        const msgs = JSON.parse(dec.decode(body))
        if (!Array.isArray(msgs) || msgs.length > 300) throw Error()
        for (const msg of msgs) {
          if (this.readyState !== 1) break
          if (typeof msg !== 'string' || msg.length > 11534336) throw Error()
          this.emit('message', msg, false)
        }
      } catch {
        this.terminate()
      }
    }
  }
  ping() {
    this.packet('ping')
  }
  close() {
    if (this.readyState !== 1) return
    this.flush()
    this.packet('close')
    this.terminate()
  }
  terminate() {
    if (this.readyState === 3) return
    this.readyState = 3
    this.key.fill(0)
    clearTimeout(this.flushTimer)
    clearTimeout(this.running)
    clearInterval(this.watch)
    this.emit('close')
    if (!this.hostSide) this.broker.close()
  }
}
export function connectRelay(address, Socket = WebSocket) {
  const { host } = decodeAddress(address)
  const key = nacl.box.keyPair()
  const broker = new Broadcast(address, Socket)
  const socket = new SealedSocket(broker, false, key, bytes(host))
  key.secretKey.fill(0)
  broker.on('open', () => {
    const hello = () => {
      if (!socket.session && socket.readyState === 1) broker.post({ id: socket.id, from: 'hello' })
    }
    hello()
    socket.emit('open')
    const timer = setInterval(() => {
      if (socket.session) clearInterval(timer)
      else hello()
    }, 3500)
    socket.once('close', () => clearInterval(timer))
  })
  broker.on('frame', (f) => socket.receive(f))
  broker.on('close', (reason) => {
    if (socket.readyState === 1) {
      socket.emit('error', new Error(reason))
      socket.terminate()
    }
  })
  socket.watch = setInterval(() => {
    if (Date.now() - socket.last > 30000) {
      socket.emit('error', new Error('未收到主机响应'))
      socket.terminate()
    }
  }, 3000)
  return socket
}
export function serveRelay(address, privateKey, Socket, onPeer, onState) {
  const key = nacl.box.keyPair.fromSecretKey(privateKey)
  if (b64(key.publicKey) !== decodeAddress(address).host) throw Error('中继公钥不匹配')
  const broker = new Broadcast(address, Socket)
  const peers = new Map()
  const recent = new Map()
  let period = Date.now(),
    count = 0
  broker.on('open', () => onState(true))
  broker.on('frame', (f) => {
    if (!f || typeof f.id !== 'string' || !/^[-\w]{43}$/.test(f.id)) return
    const current = peers.get(f.id)
    if (current) {
      current.receive(f)
      return
    }
    if (f.from !== 'hello' || peers.size >= 20 || recent.has(f.id)) return
    const now = Date.now()
    if (now - period > 60000) {
      period = now
      count = 0
    }
    if (++count > 45) return
    for (const [id, at] of recent) if (now - at > 180000) recent.delete(id)
    recent.set(f.id, now)
    const remote = bytes(f.id)
    if (b64(remote) !== f.id || remote.length !== 32) return
    const s = new SealedSocket(broker, true, key, remote)
    peers.set(s.id, s)
    s.once('close', () => peers.delete(s.id))
    onPeer(s)
  })
  broker.on('close', (reason) => {
    for (const p of peers.values()) p.terminate()
    onState(false, reason)
  })
  return {
    close: () => {
      for (const p of peers.values()) p.close()
      broker.close()
    },
  }
}
