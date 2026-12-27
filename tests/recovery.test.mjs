import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { randomUUID, generateKeyPairSync } from 'node:crypto'
import nacl from 'tweetnacl'
import { b64, serveRelay, connectRelay } from '../shared/relay.mjs'
import { Hub } from '../server/hub.mjs'
import { TurnRunner } from '../server/tasks.mjs'
import { Registry } from '../server/security.mjs'
import { deviceAuth } from '../server/native.mjs'
import { FakeRpc } from './fixture.mjs'

async function until(f, ms = 8000) {
  const end = Date.now() + ms
  do {
    if (f()) return
    await delay(15)
  } while (Date.now() < end)
  throw Error('timed out waiting for test condition')
}

test('a lost transport, its peer or both recover in place without duplicate application events', async (t) => {
  const all = new Set(),
    actions = [],
    replies = [],
    phases = []
  let peer,
    opened = 0,
    disconnected = 0,
    suspended = false
  class Transport {
    readyState = 1
    bufferedAmount = 0
    constructor() {
      all.add(this)
      queueMicrotask(() => this.onopen())
    }
    send(raw) {
      const m = JSON.parse(raw)
      if (m.event === 'phx_join') {
        this.topic = m.topic
        queueMicrotask(() =>
          this.onmessage({
            data: JSON.stringify({ event: 'phx_reply', ref: '1', payload: { status: 'ok' } }),
          }),
        )
        return
      }
      if (m.event !== 'broadcast' || suspended) return
      for (const target of all)
        if (target !== this && target.topic === m.topic) {
          setTimeout(() => target.onmessage({ data: raw }), 5)
          setTimeout(() => target.onmessage({ data: raw }), 15)
        }
    }
    close() {
      this.readyState = 3
      all.delete(this)
      queueMicrotask(() => this.onclose())
    }
  }
  const keys = nacl.box.keyPair()
  const address = 'x'.repeat(20) + '.sb_publishable_' + 'y'.repeat(24) + '.' + b64(keys.publicKey)
  const service = serveRelay(
    address,
    keys.secretKey,
    Transport,
    (p) => {
      peer = p
      opened++
      p.on('message', (x) => {
        actions.push(x)
        p.send('done ' + x)
      })
      p.on('close', () => disconnected++)
      p.send('ready')
    },
    (ok, reason, restoring) => phases.push(ok ? 'up' : restoring ? 'joining' : 'down'),
  )
  const c = connectRelay(address, Transport)
  c.on('message', (m) => replies.push(m))
  t.after(() => {
    c.close()
    service.close()
  })
  await until(() => replies[0] === 'ready')
  const original = c.session
  c.send('write once')
  await until(() => actions.length === 1)
  // Terminate while the pending write is unacknowledged.
  assert(c.pending.size > 0)
  c.broker.transport.close('test')
  c.send('next')
  await until(() => replies.includes('done next'))
  service.reconnect()
  peer.send('partial')
  c.send('command once')
  await until(() => replies.includes('done command once'), 11000)
  c.broker.transport.close('test')
  service.reconnect()
  c.send('read once')
  peer.send('still working')
  await until(() => replies.includes('done read once'), 11000)
  await until(() => !c.pending.size && !peer.pending.size)
  assert.equal(c.session, original)
  assert.equal(opened, 1)
  assert.equal(disconnected, 0)
  assert.deepEqual(actions, ['write once', 'next', 'command once', 'read once'])
  assert.deepEqual(replies, [
    'ready',
    'done write once',
    'done next',
    'partial',
    'done command once',
    'still working',
    'done read once',
  ])
  assert.equal(phases.filter((x) => x === 'up').length, 3)
  let pings = 0,
    pongs = 0
  c.on('ping', () => pings++)
  peer.on('pong', () => pongs++)
  peer.ping()
  await until(() => pings === 1 && pongs === 1 && !peer.pending.size && !c.pending.size)
  c.useReceiptHeartbeat()
  peer.ping()
  await until(() => pings === 2 && !peer.pending.size)
  assert.equal(pongs, 1)
  // A suspended client cannot answer pings. A whole minute of heartbeats
  // must leave room for both a streaming answer and its final receipt.
  for (const stage of ['still running', 'completed during suspension']) {
    suspended = true
    for (let i = 0; i < 18; i++) peer.ping()
    assert.equal([...peer.pending.values()].filter((x) => x.op === 'ping').length, 1)
    peer.send('stream ' + stage)
    peer.flush()
    peer.send('done ' + stage)
    peer.flush()
    assert(peer.pending.size <= 4)
    await delay(1250)
    suspended = false
    c.lastProbe = 0
    c.checkPath()
    await until(() => replies.includes('done ' + stage), 4000)
    await until(() => peer.pending.size === 0)
    assert.equal(replies.filter((s) => s === 'done ' + stage).length, 1)
    assert.equal(c.session, original)
    if (stage === 'still running') {
      c.send('steer once')
      await until(() => replies.includes('done steer once'))
      assert.equal(actions.filter((x) => x === 'steer once').length, 1)
    }
  }
  assert.equal(opened, 1)
  c.broker.transport.close('test')
  c.close()
  service.close()
  await delay(850)
  assert.equal(all.size, 0)
  assert.equal(opened, 1)
})

class Channel extends EventEmitter {
  readyState = 1
  sent = []
  send(s) {
    this.sent.push(JSON.parse(s))
  }
  close() {
    this.readyState = 3
    this.emit('close')
  }
  ping() {
    this.emit('pong')
  }
  inbound(m) {
    this.emit('message', Buffer.from(JSON.stringify(m)), false)
  }
}
async function fixture(t, days = 90, reliable = false) {
  const initial = Date.now()
  let now = initial
  const db = new Registry(':memory:', () => now)
  const control = new FakeRpc()
  const hub = new Hub({ db, control, newRpc: () => new FakeRpc(), now: () => now })
  clearInterval(hub.interval)
  t.after(() => {
    hub.close()
    db.close()
  })
  await hub.warmup()
  const ws = new Channel(),
    admin = new Channel()
  ws.reliable = reliable
  hub.registerAdmin(admin)
  hub.attach(ws, 'relay')
  const challenge = ws.sent[0].nonce
  const { code } = db.issue(days)
  const key = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey
  ws.inbound({ ...deviceAuth(key, challenge, { code, name: 'Long test' }), kind: 'web' })
  await until(() => hub.waiting.size)
  const p = [...hub.waiting.values()][0]
  await hub.adminAction(admin, { action: 'approve', id: p.id, check: p.check })
  assert.equal(ws.sent.at(-1).type, 'ready')
  ws.inbound({ type: 'start', task: { chat: randomUUID(), prompt: 'only fake work', mode: 'ask' } })
  await until(() => p.runner?.run?.turnId)
  return { hub, p, admin, ws, db, initial, advance: (ms) => (now += ms) }
}

test('verified delivery replaces redundant heartbeats only on compatible authenticated sessions', async (t) => {
  for (const reliable of [true, false]) {
    const { hub, ws, p, advance, admin } = await fixture(t, 90, reliable)
    assert.equal(ws.sent.find((m) => m.type === 'ready').receiptHeartbeat, reliable)
    let pings = 0
    ws.ping = () => {
      pings++
    }
    for (let i = 0; i < 12; i++) {
      if (!(i % 3)) ws.emit('receipt')
      advance(4000)
      hub.tick()
      if (hub.checking) await hub.checking
    }
    assert.equal(pings, reliable ? 0 : 12)
    advance(4000)
    hub.tick()
    assert.equal(pings, reliable ? 1 : 13)
    assert(p.alive && p.busy)
    await hub.adminAction(admin, { action: 'revoke', id: p.id })
    assert(!p.alive)
  }
})

test('simulated 31 days of heartbeats preserve one authorized turn, then a pause terminates it immediately', async (t) => {
  const { p, hub, admin, ws, advance, db } = await fixture(t)
  const run = p.runner.run
  // One heartbeat per simulated minute including the entire thirtieth day.
  for (let i = 0; i < 31 * 1440; i++) {
    advance(60000)
    hub.tick()
    if (hub.checking) await hub.checking
    assert(p.alive && p.busy && p.runner.run === run)
  }
  assert.equal(db.getDevice(p.id).turns, 1)
  assert.equal(p.runner.rpc.calls.filter((c) => c.method === 'turn/start').length, 1)
  assert(!hub.standby)
  await hub.adminAction(admin, { action: 'pause', id: p.id })
  assert(!p.alive)
  assert(!db.allowed(p.id))
  assert.equal(ws.readyState, 3)
  assert(db.snapshot().audit.some((x) => /主动停止/.test(x.action)))
})

test('release a session on expiry or prolonged disappearance, tolerate short stalls and accept signed receipts', async (t) => {
  for (const expiry of [true, false]) {
    const { hub, p, ws, db, advance } = await fixture(t, 1)
    advance(77000)
    ws.emit('receipt')
    advance(75000)
    hub.tick()
    assert(p.alive && p.busy)
    if (expiry) {
      advance(86400000)
      ws.emit('receipt')
    } else advance(91000)
    hub.tick()
    assert(!p.alive)
    assert.equal(ws.readyState, 3)
    const last = db.db.prepare('SELECT action FROM audit ORDER BY id DESC LIMIT 1').get()
    assert.equal(last.action, expiry ? '运行中断 · 授权失效' : '运行中断 · 心跳超时')
    if (hub.checking) await hub.checking
  }
})

test('quiet model probes read metadata only and do not retry tools, timeouts or model turns', async (t) => {
  const messages = [],
    rpc = new FakeRpc()
  const r = new TurnRunner({
    web: true,
    rpc,
    identity: rpc.account.identity,
    emit: (m) => messages.push(m),
  })
  t.after(() => r.dispose())
  await r.start({ chat: randomUUID(), mode: 'agent', prompt: 'an isolated fixture', project: true })
  const run = r.run
  run.changed = Date.now() - 61000
  const before = messages.length
  await r.progress(run.id)
  assert.equal(messages.length, before + 1)
  assert.equal(messages.at(-1).phase, 'active')
  assert.equal(messages.at(-1).quiet >= 60, true)
  assert.deepEqual(rpc.calls.at(-1).params, { threadId: 'test', includeTurns: false })
  rpc.emit('event', {
    id: 5,
    method: 'item/tool/call',
    params: { threadId: 'test', turnId: 'run', tool: 'read_file', arguments: { path: 'temp.txt' } },
  })
  const tool = messages.at(-1)
  await r.progress(run.id, true)
  assert.equal(messages.at(-1).phase, 'tool')
  assert.equal(rpc.calls.filter((c) => c.method === 'thread/read').length, 1)
  r.answer({ id: tool.id, ok: true, text: 'local fixture' })
  rpc.call = async () => {
    throw Error('test timeout')
  }
  run.checked = 0
  await r.progress(run.id, true)
  assert.equal(messages.at(-1).phase, 'unknown')
  assert.equal(r.run, run)
  rpc.call = async () => ({ thread: { id: 'test', status: { type: 'idle' } } })
  run.checked = 0
  await r.progress(run.id, true)
  assert.equal(messages.at(-1).phase, 'confirming')
  assert.equal(r.run, run)
  run.checked = 0
  run.inactive = Date.now() - 8500
  await r.progress(run.id, true)
  assert.equal(messages.at(-1).type, 'done')
  assert.equal(messages.at(-1).status, 'failed')
  assert.equal(messages.filter((x) => x.type === 'done').length, 1)
  assert.equal(rpc.calls.filter((x) => x.method === 'turn/start').length, 1)
})

test('a late probe cannot overwrite a real completion, next turn or pending user decision', async (t) => {
  const { p, ws } = await fixture(t)
  const runner = p.runner
  const old = runner.run
  let resolve
  const call = runner.rpc.call.bind(runner.rpc)
  runner.rpc.call = (method, ...args) =>
    method === 'thread/read' ? new Promise((r) => (resolve = r)) : call(method, ...args)
  const probe = runner.progress(old.id, true)
  runner.rpc.emit('event', {
    method: 'turn/completed',
    params: { threadId: 'test', turn: { id: 'run', status: 'completed' } },
  })
  assert(!p.busy)
  const last = ws.sent.at(-1)
  ws.inbound({ type: 'progress', run: old.id })
  assert.deepEqual(ws.sent.at(-1), last)
  ws.inbound({ type: 'start', task: { chat: randomUUID(), prompt: 'new', mode: 'ask' } })
  await until(() => runner.run?.turnId)
  const fresh = runner.run
  resolve({ thread: { id: 'test', status: { type: 'idle' } } })
  await probe
  assert.equal(runner.run, fresh)
  assert.equal(ws.sent.at(-1).type, 'started')
  assert.equal(fresh.inactive, undefined)
})

test('only the registered owner can extend an unexpired grant, with no interruption or revival', async (t) => {
  const { p, hub, ws, admin, advance, db } = await fixture(t, 1)
  const run = p.runner.run
  const before = db.getDevice(p.id).until
  await assert.rejects(hub.adminAction(ws, { action: 'extend', id: p.id }))
  ws.inbound({ type: 'admin', action: 'extend', id: p.id })
  assert.equal(db.getDevice(p.id).until, before)
  await hub.adminAction(admin, { action: 'extend', id: p.id })
  assert.equal(db.getDevice(p.id).until, before + 89 * 86400000)
  assert.equal(ws.sent.find((x) => x.type === 'authorization').until, before + 89 * 86400000)
  assert(p.alive && p.busy && p.runner.run === run)
  await assert.rejects(hub.adminAction(admin, { action: 'extend', id: p.id }))
  advance(91 * 86400000)
  await assert.rejects(hub.adminAction(admin, { action: 'extend', id: p.id }))
  assert(!db.allowed(p.id))
})
