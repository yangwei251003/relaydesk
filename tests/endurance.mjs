// By default this uses wall time. --virtual advances only the current Node
// process's test clock and injects extra loss and latency in the memory relay.
// Neither mode uses a real network, Codex process, project or stored grant.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import { mock } from 'node:test'
import { setImmediate as yieldLoop, setTimeout as sleep } from 'node:timers/promises'
import nacl from 'tweetnacl'
import { b64, connectRelay, serveRelay } from '../shared/relay.mjs'
import { Hub } from '../server/hub.mjs'
import { Registry } from '../server/security.mjs'
import { deviceAuth } from '../server/native.mjs'
import { FakeRpc } from './fixture.mjs'

const seconds = Number(process.argv[2] || 120)
const virtual = process.argv[3] === '--virtual'
assert(process.argv.length <= 3 || (virtual && process.argv.length === 4), 'unexpected arguments')
assert(
  Number.isSafeInteger(seconds) && seconds >= 30 && seconds <= 31 * 86400,
  'expected seconds from 30 to 2678400',
)
if (virtual) {
  mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: Date.now() })
}
const delay = virtual
  ? async (ms) => {
      // Advance in small steps so request, response and retry handlers run
      // between Hub ticks. Give promise callbacks a turn on every step.
      while (ms > 0) {
        const step = Math.min(100, ms)
        mock.timers.tick(step)
        ms -= step
        await Promise.resolve()
      }
    }
  : sleep
process.env.RELAYDESK_DIRECT = 'off'
const wires = new Set()
let sent = 0
let dropped = 0
let delayed = 0
let duplicated = 0
class MemorySocket {
  readyState = 1
  bufferedAmount = 0
  constructor() {
    wires.add(this)
    queueMicrotask(() => this.onopen())
  }
  send(raw) {
    const { topic, event, ref } = JSON.parse(raw)
    if (event === 'phx_join' || event === 'heartbeat') {
      if (event === 'phx_join') this.topic = topic
      const data = JSON.stringify({ topic, ref, event: 'phx_reply', payload: { status: 'ok' } })
      queueMicrotask(() => this.onmessage({ data }))
    } else if (event === 'broadcast') {
      sent++
      for (const w of wires) {
        if (w === this || w.topic !== topic) continue
        const deliver = () => {
          if (w.readyState === 1) w.onmessage({ data: raw })
        }
        if (virtual && sent % 113 === 0) {
          dropped++
          continue
        }
        const lag = virtual && sent % 71 === 0
        if (lag) delayed++
        setTimeout(deliver, lag ? 1400 : 9)
        if (sent % 13 === 0) {
          duplicated++
          setTimeout(deliver, 22)
        }
      }
    }
  }
  close() {
    this.readyState = 3
    wires.delete(this)
    queueMicrotask(() => this.onclose())
  }
}
class Model extends FakeRpc {
  counts = new Map()
  async call(method, params) {
    this.counts.set(method, (this.counts.get(method) || 0) + 1)
    this.calls.length = 0
    return super.call(method, params)
  }
}
const model = new Model()
const db = new Registry(':memory:')
const hub = new Hub({ db, control: new FakeRpc(), newRpc: () => model })
hub.portable = { list: () => [], apply: (task) => task }
const admin = Object.assign(new EventEmitter(), { readyState: 1, send() {} })
const keys = nacl.box.keyPair()
const address = 'x'.repeat(20) + '.sb_publishable_' + 'y'.repeat(24) + '.' + b64(keys.publicKey)
const secretKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey
let client, service, peer, origin, current, failure, complete, lastAck
let recoveries = 0,
  progress = 0,
  steers = 0,
  completions = 0,
  connections = 0,
  maxSilence = 0,
  peakMB = 0
const send = (msg) => client.send(JSON.stringify(msg))
const until = async (f) => {
  const end = Date.now() + 45000
  do {
    if (failure) throw failure
    if (f()) return
    await delay(150)
  } while (Date.now() < end)
  throw Error('No response in 45s')
}
const elapsed = () => Math.floor((Date.now() - origin) / 1000)
const report = (status) =>
  console.log(
    virtual ? 'virtual+' + elapsed() + 's' : new Date().toISOString(),
    status,
    JSON.stringify({
      clock: virtual ? 'virtual' : 'wall',
      dropped,
      delayed,
      duplicated,
      seconds: elapsed(),
      recoveries,
      progress,
      steers,
      connections,
      completions,
      maxSilence,
      peakMB,
      frames: sent,
      pending: client.pending.size + peer.ws.pending.size,
      cpuSeconds: Math.round((process.cpuUsage().user + process.cpuUsage().system) / 1000000),
    }),
  )
try {
  await hub.warmup()
  hub.registerAdmin(admin)
  const { code } = db.issue(90)
  service = serveRelay(
    address,
    keys.secretKey,
    MemorySocket,
    (ws) => {
      connections++
      hub.attach(ws, 'relay')
    },
    () => {},
  )
  client = connectRelay(address, MemorySocket)
  client.on('close', () => {
    failure = Error('Original session was closed')
  })
  client.on('message', (raw) => {
    const m = JSON.parse(raw)
    if (m.type === 'challenge')
      send({ ...deviceAuth(secretKey, m.nonce, { code, name: 'Test device' }), kind: 'web' })
    if (m.type === 'ready') {
      assert.equal(m.receiptHeartbeat, true)
      client.useReceiptHeartbeat()
      send({ type: 'start', task: { chat: randomUUID(), prompt: 'Endurance fixture', mode: 'ask' } })
    }
    if (m.type === 'started') current = m.run
    if (m.type === 'steered') {
      lastAck = m.id
      steers++
    }
    if (m.type === 'progress') progress++
    if (m.type === 'done') {
      complete = m.status
      completions++
    }
    if (m.type === 'error' || m.type === 'denied') failure = Error('Rejected request: ' + m.type)
  })
  await until(() => hub.waiting.size)
  peer = [...hub.waiting.values()][0]
  await hub.adminAction(admin, { action: 'approve', id: peer.id, check: peer.check })
  await until(() => current && peer.runner?.run?.turnId)
  const session = client.session
  const original = peer.runner.run
  origin = Date.now()
  let nextDrop = 3,
    nextYield = 300,
    nextReport = 0
  const interval = Math.max(9, Math.ceil(seconds / 900), Math.min(900, Math.floor(seconds / 4)))
  while (elapsed() < seconds) {
    if (virtual && elapsed() >= nextYield) {
      // Let Node finish deferred native cleanup during accelerated runs.
      await yieldLoop()
      nextYield += 300
    }
    assert(
      !failure && peer.alive && peer.busy && client.session === session && peer.runner.run === original,
    )
    assert.equal(connections, 1)
    maxSilence = Math.max(maxSilence, Math.floor((Date.now() - client.last) / 1000))
    peakMB = Math.max(peakMB, Math.ceil(process.memoryUsage().rss / 1048576))
    if (elapsed() >= nextDrop && seconds - elapsed() > 5) {
      const mode = recoveries % 3
      if (mode !== 0) client.broker.transport.close('test')
      if (mode !== 1) service.reconnect()
      const id = randomUUID()
      send({ type: 'steer', run: current, id, text: 'Keep this turn.' })
      await until(() => lastAck === id)
      recoveries++
      assert.equal(steers, recoveries)
      nextDrop += interval
    }
    if (elapsed() >= nextReport) {
      report('RUNNING')
      nextReport += virtual
        ? Math.min(86400, Math.max(10, Math.floor(seconds / 6)))
        : Math.min(600, Math.max(10, Math.floor(seconds / 6)))
    }
    await delay(
      Math.min(
        1000 * Math.max(1, Math.min(seconds - elapsed(), nextDrop - elapsed())),
        seconds > 120 ? 5000 : 1000,
      ),
    )
  }
  assert.equal(peer.runner.run, original)
  model.emit('event', {
    method: 'turn/completed',
    params: { threadId: 'test', turn: { id: 'run', status: 'completed' } },
  })
  await until(() => complete && !client.pending.size && !peer.ws.pending.size)
  assert.equal(complete, 'completed')
  assert.equal(completions, 1)
  assert.equal(connections, 1)
  assert.equal(wires.size, 2)
  assert.equal(client.reordered.size + peer.ws.reordered.size, 0)
  assert.equal(client.session, session)
  assert.equal(client.receiptHeartbeat, true)
  if (seconds >= 600) {
    // Catch accidental reintroduction of redundant liveness traffic.
    assert(sent < seconds * 0.34 + recoveries * 20 + 30, 'unexpected background frame volume')
  }
  assert.equal(model.counts.get('turn/start'), 1)
  assert.equal(model.counts.get('turn/steer'), recoveries)
  if (virtual && seconds >= 3600) {
    assert(dropped && delayed && duplicated)
    assert.equal(recoveries, Math.ceil((seconds - 8) / interval))
  }
  assert(progress > 0 && recoveries > 0 && db.getDevice(peer.id).turns === 1 && !peer.busy)
  report('PASS')
} finally {
  client?.close()
  service?.close()
  hub.close()
  db.close()
  if (virtual) mock.timers.reset()
}
