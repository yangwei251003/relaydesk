// Supabase Realtime v1 broadcast. Never persist frames or give the broker
// a device identity key, the host private key or plaintext application data.
import nacl from 'tweetnacl'
import { deflateSync, inflateSync } from 'fflate'
import { DirectLink } from './direct.mjs'

const enc = new TextEncoder()
const dec = new TextDecoder('utf-8', { fatal: true })
// A bounded window keeps interactive messages fast and limits retransmission
// memory. Only authenticated, contiguous frames reach the application.
const CHUNK = 40 * 1024
const WINDOW = 12
const MAX_FRAME = 12 * 1024 * 1024
export function b64(a) {
  if (typeof a.toBase64 === 'function') return a.toBase64({ alphabet: 'base64url', omitPadding: true })
  let s = ''
  for (let i = 0; i < a.length; i += 16384) s += String.fromCharCode(...a.subarray(i, i + 16384))
  return btoa(s).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}
export function bytes(s) {
  if (typeof s !== 'string' || !/^[\w-]+$/.test(s)) throw Error('编码无效')
  if (typeof Uint8Array.fromBase64 === 'function')
    return Uint8Array.fromBase64(s, { alphabet: 'base64url' })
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
  constructor(address, Socket, lane) {
    super()
    const { ref, key, host } = decodeAddress(address)
    this.topic = 'realtime:' + (lane || 'rd1-' + host)
    this.fork = (suffix) => new Broadcast(address, Socket, 'rd2-' + suffix)
    this.ws = new Socket(
      'wss://' + ref + '.supabase.co/realtime/v1/websocket?apikey=' + key + '&vsn=1.0.0',
    )
    this.serial = 0
    this.timer = setTimeout(() => this.close('连接中继超时'), 14000)
    this.ws.onopen = () => {
      if (this.closed) return
      this.write('phx_join', {
        config: { broadcast: { ack: false, self: false }, presence: { enabled: false }, private: false },
      })
    }
    this.ws.onmessage = (e) => {
      if (this.closed) return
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
            if (Date.now() - this.last > 21000) this.close('中继心跳超时')
            else this.write('heartbeat', {}, 'phoenix')
          }, 9000)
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
      try {
        this.ws.send(
          JSON.stringify({
            topic,
            event,
            payload,
            ref: String(++this.serial),
            join_ref: topic === 'phoenix' ? null : '1',
          }),
        )
      } catch {
        this.close('中继发送失败')
      }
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

// Hold onto the live sealed session when only the broker connection is lost.
// Do not reconnect a terminated session or reconstruct a model request.
class ResilientBroadcast extends EventBus {
  constructor(address, Socket) {
    super()
    this.address = address
    this.Socket = Socket
    this.backoff = 500
    this.join()
  }
  get ws() {
    return this.transport.ws
  }
  get live() {
    return !this.closed && this.transport.live
  }
  fork(suffix) {
    return this.transport.fork(suffix)
  }
  post(frame) {
    if (this.live) this.transport.post(frame)
  }
  join() {
    if (this.closed) return
    let current
    try {
      current = this.transport = new Broadcast(this.address, this.Socket)
    } catch {
      if (!this.started) throw Error('无法建立中继连接')
      this.retry = setTimeout(() => this.join(), this.backoff)
      this.backoff = Math.min(9000, this.backoff * 2)
      return
    }
    current.on('frame', (frame) => {
      if (this.transport === current && !this.closed) this.emit('frame', frame)
    })
    current.on('open', () => {
      if (this.transport !== current || this.closed) return
      this.backoff = 500
      const event = this.started ? 'restored' : 'open'
      this.started = true
      this.emit(event)
    })
    current.on('close', (reason) => {
      if (this.closed || this.transport !== current) return
      if (!this.started) {
        this.close(reason)
        return
      }
      this.emit('retrying', reason)
      this.retry = setTimeout(() => this.join(), this.backoff + Math.floor(250 * Math.random()))
      this.backoff = Math.min(9000, this.backoff * 2)
    })
  }
  close(reason) {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.retry)
    this.transport.close()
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
  pending = new Map()
  reordered = new Map()
  incomingBytes = 0
  waitingBytes = 0
  acked = 0
  lastAck = 0
  relayWindow = 6
  constructor(broker, hostSide, keys, peer, reliable = false) {
    super()
    this.broker = broker
    this.hostSide = hostSide
    this.id = hostSide ? b64(peer) : b64(keys.publicKey)
    this.key = nacl.box.before(peer, keys.secretKey)
    this.reliable = reliable
    this.session = hostSide ? (reliable ? 'v2-' : '') + b64(nacl.randomBytes(20)) : ''
    this.last = Date.now()
  }
  useReceiptHeartbeat() {
    if (this.reliable && !this.hostSide) this.receiptHeartbeat = true
  }
  checkPath() {
    if (this.readyState !== 1 || !this.reliable || !this.session) return
    if (!this.direct && this.broker.live && Date.now() - this.broker.transport.last > 21000) {
      this.broker.transport.close('重新检查中继连接')
      return
    }
    if (Date.now() - (this.lastProbe || 0) > 3000) {
      this.lastProbe = Date.now()
      this.packet('probe')
    }
  }
  // After a suspended tab wakes, the oldest receipt can leave a whole window
  // of frames stranded behind one missing sequence number. Refill that gap
  // as one paced batch. An earlier receipt skips already accepted parts.
  catchUp(gap = false) {
    if (
      !this.reliable ||
      this.readyState !== 1 ||
      (!this.direct && !this.broker.live) ||
      this.catching ||
      !this.pending.size ||
      Date.now() - (this.lastBatch || 0) < (gap ? 600 : 1800)
    )
      return
    const now = Date.now()
    const delayed = [...this.pending.values()].filter((p) => !p.seen && now - p.at >= (gap ? 450 : 1100))
    if (!delayed.length) return
    this.lastBatch = now
    const step = () => {
      this.catching = null
      if (this.readyState !== 1 || (!this.direct && !this.broker.live)) return
      let p
      do {
        p = delayed.shift()
      } while (p && !this.pending.has(p.seq))
      if (!p) return
      if (!p.seen) {
        p.at = Date.now()
        p.gapAt = 0
        this.deliver(p.frame, p)
      }
      if (delayed.length) this.catching = setTimeout(step, this.direct ? 12 : 115)
    }
    step()
  }
  recover() {
    if (this.readyState !== 1 || !this.broker.live) return
    if (!this.direct) {
      // Pending entries already have a sequence number. Re-deliver only the
      // same sealed frames. Duplicate receipts and payloads are idempotent.
      this.lastAck = 0
      for (const part of this.pending.values()) {
        part.at = 0
        part.lastPath = undefined
      }
      this.catchUp()
      this.watchDelivery()
      this.drain()
      this.acknowledge()
      this.checkPath()
      if (!this.hostSide && this.directAllowed && this.fast?.closed) this.enableDirect(this.createPeer)
    }
    this.emit('route', this.direct ? 'direct' : 'relay')
    this.emit('restored')
  }
  // Separate large transfers from the main heartbeat, pairing and control
  // connection. Only authenticated peers can allocate these temporary pipes.
  // Each pipe carries the same authenticated, sequenced frames as the main one.
  enableBulk() {
    this.bulkAllowed = this.reliable && this.readyState === 1
  }
  openPipes(announce) {
    if (!this.bulkAllowed || this.direct || !this.broker.live || this.readyState !== 1) return
    if (this.pipes) {
      if (!announce) for (const [i, w] of this.pipes.entries()) if (w.live) this.packet('lane' + i)
      return
    }
    const now = Date.now()
    if (this.nextPipes > now) return
    this.nextPipes = now + 28000
    this.prepareUntil = now + 4200
    this.remotePipes = new Set()
    this.pipes = []
    this.pipeLast = now
    if (announce) this.packet('lanes')
    for (let i = 0; i < 3; i++) {
      const w = this.broker.fork(this.session + '-' + i)
      this.pipes.push(w)
      w.on('open', () => {
        if (this.pipes?.[i] === w) this.packet('lane' + i)
      })
      w.on('frame', (f) => {
        if (this.pipes?.[i] !== w) return
        this.receive(f)
        this.pipeLast = this.last
      })
    }
    this.pipeTimer = setInterval(() => {
      if (Date.now() - this.pipeLast > 35000) this.closePipes()
    }, 5000)
  }
  closePipes() {
    clearInterval(this.pipeTimer)
    for (const w of this.pipes || []) w.close()
    this.pipes = null
    this.remotePipes = null
  }
  bulkPaths() {
    return this.pipes?.filter((p, i) => p.live && this.remotePipes.has(i)) || []
  }
  enableDirect(create) {
    if (!this.reliable || (this.fast && !this.fast.closed) || this.readyState !== 1) return
    this.createPeer = create
    this.directAllowed = true
    clearTimeout(this.upgradeTimer)
    this.fast = new DirectLink({
      create,
      host: this.hostSide,
      signal: (s) => this.packet('rtc', enc.encode(s)),
      frame: (f) => this.receive(f),
      open: () => {
        clearTimeout(this.resumeTimer)
        this.retryDirect = 0
        this.direct = true
        this.emit('route', 'direct')
        this.drain()
      },
      end: () => {
        if (this.readyState === 1 && !this.hostSide && this.broker.live) {
          const delay = this.direct ? 18000 : Math.min(600000, (this.retryDirect || 45000) * 2)
          this.retryDirect = delay
          this.upgradeTimer = setTimeout(() => {
            if (this.broker.live && !this.direct) this.enableDirect(create)
          }, delay)
        }
        if (!this.direct) return
        this.direct = false
        if (this.readyState !== 1) return
        this.emit('route', 'relay')
        this.catchUp()
        if (this.broker.live) {
          // A previously direct peer may have lost its relay connection as
          // well. Recheck immediately instead of waiting a full heartbeat.
          const probe = this.sent + 1
          this.packet('probe')
          this.resumeTimer = setTimeout(() => {
            if (this.readyState === 1 && !this.direct && this.pending.has(probe)) this.emit('degraded')
          }, 8000)
        }
      },
    })
  }
  deliver(frame, part) {
    if (this.direct && this.fast?.post(frame)) return
    if (part?.bytes > 2500 && this.pipes && part.bulk) {
      const ready = this.bulkPaths()
      if (ready.length) {
        const now = Date.now()
        const paths = ready.filter((p) => p !== part.lastPath && p.ws.bufferedAmount < 400000)
        const path = paths
          .map((p, i) => paths[(i + part.seq) % paths.length])
          .sort((a, b) => {
            const weight = (p) =>
              (p.slowUntil > now ? 4 : 0) +
              Array.from(this.pending.values()).filter((x) => x.lastPath === p && !x.seen).length
            return weight(a) - weight(b)
          })[0]
        if (path) {
          this.pipeLast = Date.now()
          part.lastPath = path
          path.post(frame)
          return
        }
      }
    }
    if (this.broker.live) this.broker.post(frame)
    else if (!this.reliable) this.terminate()
  }
  get bufferedAmount() {
    return this.size + this.waitingBytes + (this.broker.ws.bufferedAmount || 0)
  }
  cancelUpload() {
    if (this.hostSide || !this.reliable || this.readyState !== 1) return false
    if (
      !this.outbound.length &&
      !this.queue.length &&
      ![...this.pending.values()].some((p) => p.bulk && p.bytes > 2500)
    )
      return false
    this.packet('close')
    this.terminate()
    return true
  }
  send(text) {
    if (this.readyState !== 1) return
    if (typeof text !== 'string' || text.length > 11534336 || this.size > 12000000) {
      this.terminate()
      return
    }
    this.size += text.length
    this.queue.push(text)
    if (this.queue.length >= 200) this.flush()
    else if (!this.flushTimer)
      this.flushTimer = setTimeout(() => this.flush(), this.hostSide ? (this.direct ? 48 : 112) : 3)
  }
  flush() {
    clearTimeout(this.flushTimer)
    this.flushTimer = null
    if (!this.queue.length) return
    const original = enc.encode(JSON.stringify(this.queue))
    if (original.length > MAX_FRAME || this.waitingBytes + original.length > MAX_FRAME * 1.25) {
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
    if (!this.direct && payload.length >= 98304) this.openPipes(true)
    const step = this.reliable ? (this.direct ? CHUNK : this.pipes ? 24576 : 12288) : 7800
    this.waitingBytes += payload.length
    for (let i = 0; i < payload.length; i += step) {
      const chunk = payload.subarray(i, i + step)
      this.outbound.push([i + chunk.length < payload.length ? 'part' : 'end', chunk])
    }
    if (this.outbound.length > 1700) {
      this.terminate()
      return
    }
    this.drain()
  }
  drain() {
    if (this.running || this.readyState !== 1 || (!this.direct && !this.broker.live)) return
    const bulk = !this.direct && this.pipes && this.outbound[0]?.[1]?.length > 2500
    const parallel = bulk ? this.bulkPaths().length : 0
    if (bulk && parallel < 3 && Date.now() < this.prepareUntil) {
      this.again(80)
      return
    }
    if (this.reliable && this.pending.size >= (this.direct || parallel >= 2 ? WINDOW : this.relayWindow))
      return
    if (
      (this.direct ? this.fast?.channel?.bufferedAmount : this.broker.ws.bufferedAmount) >
      512 * 1024
    ) {
      this.again(80)
      return
    }
    const item = this.outbound.shift()
    if (!item) return
    this.waitingBytes -= item[1].length
    this.packet(...item)
    if (item[1].length > 2500 || this.outbound.length)
      this.again(this.reliable ? (this.direct ? 7 : 90) : 130)
  }
  again(delay) {
    this.running = setTimeout(() => {
      this.running = null
      this.drain()
    }, delay)
  }
  // Lost acknowledgements can only cause retransmission of the same sealed
  // packet, never a repeated tool execution. Timers stop while idle.
  watchDelivery() {
    if (this.delivery || !this.pending.size) return
    this.delivery = setTimeout(() => {
      this.delivery = null
      if (this.readyState !== 1) return
      if (!this.direct && !this.broker.live) return
      if (this.catching) {
        this.watchDelivery()
        return
      }
      const now = Date.now()
      for (const p of this.pending.values()) {
        const timeout = this.direct ? 1300 : Math.min(11500, 4200 + p.retries * 1600)
        // Later chunks prove there is a gap. Move only missing frames
        // to a different pipe instead of blocking all lanes behind it.
        const gap = !this.direct && p.gapAt && !p.seen && p.lastPath && p.retries < 2
        if (gap ? now - p.gapAt < 1700 + p.retries * 1500 : now - Math.max(p.at, this.lastAck) < timeout)
          continue
        if (p.seen && now - p.at < 18000) continue
        if (this.direct && p.retries >= 2 && this.broker.live) {
          this.fast?.close()
          this.emit('degraded')
        }
        if (p.retries >= 8) {
          this.terminate('投递确认超时')
          return
        }
        p.retries++
        if (p.lastPath) p.lastPath.slowUntil = now + 8000
        p.gapAt = 0
        if (!this.direct) this.relayWindow = Math.max(3, this.relayWindow - 1)
        p.at = now
        this.deliver(p.frame, p)
        break
      }
      this.watchDelivery()
    }, 220)
  }
  acknowledge() {
    if (!this.reliable || this.ackTimer || this.readyState !== 1) return
    this.ackTimer = setTimeout(
      () => {
        this.ackTimer = null
        this.packet('ack', Uint8Array.from([...this.reordered.keys()].map((n) => n - this.received)))
      },
      this.direct ? 38 : 180,
    )
  }
  packet(op, data = new Uint8Array()) {
    if ((!this.broker.live && !this.direct) || !this.session || this.readyState !== 1) return
    // Extra heartbeats cannot overtake an unacknowledged heartbeat. Keep a
    // slot free for user data, including the task's completion receipt.
    if (
      this.reliable &&
      ['ping', 'pong', 'probe'].includes(op) &&
      (this.pending.size >= WINDOW || [...this.pending.values()].some((p) => p.op === op))
    )
      return
    const seq = op === 'ack' ? this.received : ++this.sent
    const head = enc.encode([this.hostSide ? 'h' : 'c', this.session, seq, op].join(' ') + '\n')
    const buf = new Uint8Array(head.length + data.length)
    buf.set(head)
    buf.set(data, head.length)
    const nonce = nacl.randomBytes(nacl.box.nonceLength)
    const body = nacl.box.after(buf, nonce, this.key)
    const frame = { id: this.id, from: this.hostSide ? 'h' : 'c', n: b64(nonce), data: b64(body) }
    if (this.reliable && op !== 'ack' && op !== 'close') {
      if (this.pending.size >= WINDOW + 4) return this.terminate()
      this.pending.set(seq, {
        op,
        frame,
        bytes: data.length,
        at: Date.now(),
        retries: 0,
        seq,
        bulk: op === 'part' || op === 'end',
      })
      this.watchDelivery()
    }
    this.deliver(frame, op === 'ack' ? null : this.pending.get(seq))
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
      !Number.isSafeInteger(Number(seq)) ||
      Number(seq) < 0
    )
      return
    const order = Number(seq)
    if (!this.session) {
      if (!/^(?:v2-)?[\w-]{27}$/.test(session) || op === 'ack') return
      this.session = session
      this.reliable = session.length === 30
    }
    if (this.reliable && op === 'ack') {
      if (order < this.acked || order > this.sent) return
      const ahead = data.subarray(i + 1)
      if (ahead.length && ahead.length <= WINDOW + 4) {
        const max = order + Math.max(...ahead)
        if (max <= this.sent)
          for (const p of this.pending.values()) {
            if (p.seq <= order || p.seq > max) continue
            if (ahead.includes(p.seq - order)) p.seen = true
            else p.gapAt ||= Date.now()
          }
      }
      if (order === this.acked) {
        if (ahead.length && [...this.pending.values()].some((p) => p.gapAt && !p.seen && p.retries > 0))
          this.catchUp(true)
        return
      }
      this.acked = order
      this.lastAck = Date.now()
      const latest = this.pending.get(order)
      if (!this.direct && latest && !latest.retries) {
        const latency = this.lastAck - latest.at
        if (latency < 1100) this.relayWindow = Math.min(WINDOW, this.relayWindow + 1)
        if (latency > 4000) this.relayWindow = Math.max(3, this.relayWindow - 1)
      }
      for (const n of this.pending.keys()) if (n <= order) this.pending.delete(n)
      if (
        this.pending.size &&
        (Date.now() - this.last > 4500 ||
          (ahead.length && [...this.pending.values()].some((p) => p.retries && !p.seen)))
      )
        this.catchUp(true)
      this.last = Date.now()
      this.emit('receipt')
      this.drain()
      if (!this.pending.size && !this.outbound.length) this.emit('delivered')
      else
        this.emit(
          'outgoing',
          this.waitingBytes + [...this.pending.values()].reduce((s, p) => s + p.bytes, 0),
        )
      return
    }
    if (this.reliable) this.acknowledge()
    if (this.reliable && op === 'close' && order > this.received + 1) {
      // Cancellation while an upload is still in flight discards incomplete
      // bytes immediately. A late fragment can never start a cancelled turn.
      this.terminate()
      return
    }
    if (order <= this.received) return
    if (order !== this.received + 1) {
      if (!this.reliable || order > this.received + WINDOW + 4) return this.terminate()
      if (!this.reordered.has(order)) this.reordered.set(order, [op, data.subarray(i + 1)])
      return
    }
    if (Date.now() - this.last > 6500) this.catchUp()
    let next = [op, data.subarray(i + 1)]
    while (next && this.readyState === 1) {
      this.received++
      this.last = Date.now()
      this.reordered.delete(this.received)
      this.dispatch(...next)
      next = this.reordered.get(this.received + 1)
    }
  }
  dispatch(op, chunk) {
    if (op === 'lanes') {
      this.openPipes(false)
      return
    }
    if (/^lane[012]$/.test(op)) {
      this.remotePipes?.add(Number(op[4]))
      return
    }
    if (op === 'rtc') {
      if (
        this.directAllowed &&
        this.hostSide &&
        this.fast?.closed &&
        this.broker.live &&
        chunk.length <= 15000 &&
        Date.now() > (this.nextOffer || 0)
      ) {
        this.nextOffer = Date.now() + 15000
        this.enableDirect(this.createPeer)
      }
      if (this.fast && chunk.length <= 15000) void this.fast.accept(dec.decode(chunk))
      return
    }
    if (op === 'probe') {
      this.catchUp(true)
      return
    }
    if (op === 'ping' && !this.hostSide) {
      // receive() already scheduled an authenticated cumulative ACK.
      // Only peers explicitly advertising support may omit the extra pong.
      if (!this.receiptHeartbeat) this.packet('pong')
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
    this.parts.push(chunk)
    this.incomingBytes += chunk.length
    this.emit('progress', op === 'part' ? this.incomingBytes : 0)
    if (
      this.parts.length > 1650 ||
      this.incomingBytes > MAX_FRAME + 5 ||
      chunk.length > (this.reliable ? CHUNK : 7800)
    ) {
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
      this.incomingBytes = 0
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
  terminate(reason) {
    if (this.readyState === 3) return
    this.readyState = 3
    this.closePipes()
    this.fast?.close()
    this.key.fill(0)
    clearTimeout(this.flushTimer)
    clearTimeout(this.delivery)
    clearTimeout(this.catching)
    clearTimeout(this.resumeTimer)
    clearTimeout(this.upgradeTimer)
    clearTimeout(this.ackTimer)
    this.queue = []
    this.parts = []
    this.outbound = []
    this.pending.clear()
    this.reordered.clear()
    clearTimeout(this.running)
    clearInterval(this.watch)
    this.emit('close', reason)
    if (!this.hostSide) this.broker.close()
  }
}
export function connectRelay(address, Socket = WebSocket) {
  const { host } = decodeAddress(address)
  const key = nacl.box.keyPair()
  const broker = new ResilientBroadcast(address, Socket)
  const socket = new SealedSocket(broker, false, key, bytes(host))
  key.secretKey.fill(0)
  broker.on('open', () => {
    const hello = () => {
      if (!socket.session && socket.readyState === 1) broker.post({ id: socket.id, from: 'hello', v: 2 })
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
  broker.on('retrying', () => {
    if (!socket.direct) socket.emit('recovering')
  })
  broker.on('restored', () => socket.recover())
  broker.on('close', (reason) => {
    if (socket.readyState === 1 && !socket.direct) {
      socket.emit('error', new Error(reason))
      socket.terminate()
    }
  })
  socket.watch = setInterval(() => {
    const now = Date.now()
    if (socket.session && now - socket.last > (socket.receiptHeartbeat ? 23000 : 16000)) {
      if (!socket.delayed) {
        socket.delayed = true
        socket.emit('degraded')
      }
      socket.checkPath()
    } else if (socket.delayed) {
      socket.delayed = false
      socket.emit('restored')
    }
    if (now - socket.last > (socket.session ? 84000 : 17000)) {
      socket.emit('error', new Error('未收到主机响应'))
      socket.terminate()
    }
  }, 3000)
  return socket
}
export function serveRelay(address, privateKey, Socket, onPeer, onState) {
  const key = nacl.box.keyPair.fromSecretKey(privateKey)
  if (b64(key.publicKey) !== decodeAddress(address).host) throw Error('中继公钥不匹配')
  const broker = new ResilientBroadcast(address, Socket)
  const peers = new Map()
  const recent = new Map()
  let period = Date.now(),
    count = 0
  broker.on('open', () => onState(true))
  broker.on('retrying', (reason) => {
    onState(false, reason, true)
    for (const p of peers.values()) if (!p.direct) p.emit('recovering')
  })
  broker.on('restored', () => {
    onState(true)
    for (const p of peers.values()) p.recover()
  })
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
    const s = new SealedSocket(broker, true, key, remote, f.v === 2)
    peers.set(s.id, s)
    s.once('close', () => peers.delete(s.id))
    onPeer(s)
  })
  broker.on('close', (reason) => {
    for (const p of peers.values()) if (!p.direct) p.terminate()
    onState(false, reason)
  })
  return {
    reconnect: () => broker.transport.close('重新建立中继连接'),
    close: () => {
      for (const p of peers.values()) p.close()
      broker.close()
    },
  }
}
