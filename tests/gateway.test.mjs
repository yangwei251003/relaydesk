import test from 'node:test'
import assert from 'node:assert/strict'
import { join, parse, resolve } from 'node:path'
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'node:fs'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import { WebSocket } from 'ws'
import { startHost } from '../server/host.mjs'
import { deviceAuth } from '../server/native.mjs'
import { b64, serveRelay, connectRelay } from '../shared/relay.mjs'
import nacl from 'tweetnacl'

import { FakeRpc, loopbackPorts } from './fixture.mjs'
class Client {
  q = []
  history = []
  constructor(url, origin) {
    this.s = new WebSocket(url.replace('http', 'ws'), { origin })
    this.s.on('message', (raw) => {
      const v = JSON.parse(raw)
      this.q.push(v)
      this.history.push(v)
    })
    this.s.on('error', () => {})
  }
  send(m) {
    this.s.send(JSON.stringify(m))
  }
  async wait(type, timeout = 3500) {
    const time = Date.now()
    while (Date.now() - time < timeout) {
      const index = this.q.findIndex((x) => x.type === type)
      if (index >= 0) return this.q.splice(index, 1)[0]
      await new Promise((r) => setTimeout(r, 10))
    }
    throw Error('Missing ' + type + '; received ' + this.history.map((x) => x.type).join(','))
  }
}
async function rig(t) {
  const dir = mkdtempSync(join(tmpdir(), 'relaydesk-gateway-')),
    dist = join(dir, 'site')
  mkdirSync(dist)
  writeFileSync(join(dist, 'index.html'), 'public client')
  writeFileSync(join(dir, 'private.txt'), 'private launch code')
  const [port, gatewayPort] = await loopbackPorts()
  const procs = []
  const host = await startHost({
    port,
    gatewayPort,
    dir,
    dist,
    owner: true,
    network: false,
    newRpc: () => {
      const p = new FakeRpc()
      procs.push(p)
      return p
    },
  })
  const link = new URL(host.url),
    origin = link.origin,
    remote = 'http://127.0.0.1:' + gatewayPort
  const secret = new URLSearchParams(link.hash.slice(1)).get('local')
  const own = new Client(origin + '/local', origin)
  const clients = [own]
  const device = (key) => {
    const c = new Client(remote + '/connect', remote)
    clients.push(c)
    c.key = key || generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey
    return c
  }
  const login = async (c, code, kind = 'web', identity = 'one-person') => {
    const nonce = (await c.wait('challenge')).nonce
    c.send({ ...deviceAuth(c.key, nonce, identity, { name: 'QA device', code }), kind })
  }
  const pair = async (kind = 'web') => {
    const c = device()
    own.send({ type: 'admin', action: 'newCode', days: 7 })
    const { code } = await own.wait('invitation')
    await login(c, code, kind)
    const { check } = await c.wait('pending')
    const { id } = host.hub.snapshot().devices.find((d) => d.check === check)
    own.send({ type: 'admin', action: 'approve', id, check })
    await c.wait('ready')
    return { c, id, code }
  }
  t.after(async () => {
    clients.forEach((c) => c.s.terminate())
    await host.stop()
    if (parse(dir).dir === resolve(tmpdir()) && parse(dir).base.startsWith('relaydesk-gateway-'))
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  })
  await own.wait('local')
  own.send({ type: 'localAuth', secret })
  await own.wait('localReady')
  return { host, procs, own, origin, remote, device, pair, login }
}
test('public server cannot serve launch files, source, admin endpoints or a cross-origin WebSocket', async (t) => {
  const { origin, remote } = await rig(t)
  const html = await fetch(remote)
  assert.equal(html.status, 200)
  assert.equal(html.headers.get('X-Frame-Options'), 'DENY')
  assert(html.headers.get('content-security-policy').includes("object-src 'none'"))
  for (const path of [
    '/open.html',
    '/local',
    '/devices.sqlite',
    '/api/admin',
    '/server/start.mjs',
    '/%2e%2e/private.txt',
    '/assets/%2f..%2fprivate.txt',
  ]) {
    assert.equal((await fetch(remote + path)).status, 404, path)
  }
  assert.equal((await fetch(remote, { method: 'POST' })).status, 405)
  for (const [url, source] of [
    [origin + '/local', remote],
    [remote + '/local', remote],
    [origin + '/local', 'https://other.example'],
    [remote + '/connect', 'https://other.example'],
  ]) {
    const ws = new WebSocket(url.replace('http', 'ws'), { origin: source })
    const [err] = await once(ws, 'error')
    assert.match(err.message, /403/)
  }
})
test('host authentication finishes before local tool discovery and discovery never exposes paths', async (t) => {
  const { own } = await rig(t)
  const early = await own.wait('environment')
  assert(early.ready)
  const updated = await own.wait('deviceInfo', 15000)
  assert.equal(updated.info.scanning, false)
  assert(updated.info.tools.every((name) => /^[a-z0-9]+$/.test(name)))
  assert.equal(updated.info.project, undefined)
  assert(
    own.history.findIndex((m) => m.type === 'environment') <
      own.history.findIndex((m) => m.type === 'deviceInfo'),
  )
})
test('local socket rejects an invalid launcher credential', async (t) => {
  const { origin } = await rig(t)
  const s = new Client(origin + '/local', origin)
  await s.wait('local')
  const closed = once(s.s, 'close')
  s.send({ type: 'localAuth', secret: 'incorrect' })
  assert.equal((await closed)[0], 1008)
  assert.equal(s.history.length, 1)
})
test('pending devices and old pairing codes cannot start a task', async (t) => {
  const { own, host, device, login, pair } = await rig(t)
  const { code } = await pair()
  const r = device()
  await login(r, code)
  assert.match((await r.wait('denied')).reason, /授权码/)
  const q = device()
  await login(q, host.hub.db.issue().code)
  await q.wait('pending')
  q.send({ type: 'start', task: { prompt: 'blocked' } })
  await q.wait('denied')
  assert(!host.hub.snapshot().devices.some((x) => x.active))
})
test('authorization requires local confirmation matching the device number', async (t) => {
  const { own, host, device, login } = await rig(t)
  const c = device()
  await login(c, host.hub.db.issue().code)
  await c.wait('pending')
  const d = host.hub.snapshot().devices[0]
  own.send({ type: 'admin', action: 'approve', id: d.id, check: '000000' })
  await own.wait('error')
  assert(!host.hub.db.allowed(d.id))
})
test('separate devices are isolated, the owner sees metadata and can stop exactly one', async (t) => {
  const { pair, own, host, procs } = await rig(t)
  const a = await pair(),
    b = await pair()
  const unique = randomUUID()
  a.c.send({ type: 'admin', action: 'newCode', days: 90 })
  await a.c.wait('error')
  assert.equal(host.hub.snapshot().codeExpiry, 0)
  for (const d of [a, b]) {
    d.c.send({
      type: 'start',
      task: { prompt: unique, chat: randomUUID(), mode: 'agent', project: true },
    })
    await d.c.wait('started')
  }
  const wa = host.hub.peers.get(a.id)
  wa.runner.rpc.emit('event', {
    method: 'item/agentMessage/delta',
    params: { threadId: 'test', turnId: 'run', itemId: 'id', delta: unique },
  })
  assert.equal((await a.c.wait('delta')).text, unique)
  assert(!JSON.stringify(b.c.history).includes(unique))
  assert(!JSON.stringify(own.history).includes(unique))
  assert(!JSON.stringify(host.hub.snapshot()).includes(unique))
  assert.equal(host.hub.snapshot().devices.filter((d) => d.active).length, 2)
  own.send({ type: 'admin', action: 'stop', id: a.id })
  assert.equal((await a.c.wait('done')).status, 'interrupted')
  assert.equal(host.hub.snapshot().devices.filter((d) => d.active).length, 1)
  assert(host.hub.peers.get(b.id).busy)
  own.send({ type: 'admin', action: 'revoke', id: b.id })
  await b.c.wait('denied')
  assert.equal(host.hub.snapshot().devices.filter((d) => d.active).length, 0)
  assert(!host.hub.db.allowed(b.id))
  assert.equal(procs.flatMap((p) => p.calls).filter((x) => x.method === 'turn/interrupt').length, 2)
})
test('pausing terminates a task, resume permits reconnection, revoke rejects the old identity', async (t) => {
  const { host, own, pair, device, login } = await rig(t)
  const a = await pair()
  a.c.send({ type: 'start', task: { prompt: 'test', chat: 'A', mode: 'agent' } })
  await a.c.wait('started')
  own.send({ type: 'admin', action: 'pause', id: a.id })
  await a.c.wait('denied')
  const reconnect = async () => {
    const b = device(a.c.key)
    await login(b)
    return b
  }
  await (await reconnect()).wait('denied')
  own.send({ type: 'admin', action: 'resume', id: a.id })
  const b = await reconnect()
  await b.wait('ready')
  own.send({ type: 'admin', action: 'revoke', id: a.id })
  await b.wait('denied')
  await (await reconnect()).wait('denied')
  assert.equal(host.hub.peers.size, 0)
})
test('native links require a matching profile and carry only control messages', async (t) => {
  const { host, own, login, device, pair } = await rig(t)
  const other = device()
  await login(other, host.hub.db.issue().code, 'native', 'wrong-profile')
  assert.match((await other.wait('denied')).reason, /相同/)
  const { c, id } = await pair('native')
  c.send({ type: 'start', task: { prompt: 'not admitted' } })
  await c.wait('error')
  c.send({ type: 'lease' })
  const lease = await c.wait('lease')
  assert.equal(host.hub.peers.get(id).runner, undefined)
  own.send({ type: 'admin', action: 'stop', id })
  assert.deepEqual(await c.wait('interrupt'), { type: 'interrupt', id: lease.id })
  c.send({ type: 'settle', id: lease.id, tokens: 25 })
  await new Promise((r) => setTimeout(r, 50))
  assert.equal(host.hub.db.getDevice(id).tokens, 25)
})
test('lease is stopped and late tool calls rejected on disconnect', async (t) => {
  const { host, pair } = await rig(t)
  const { c, id } = await pair()
  c.send({ type: 'start', task: { prompt: 'test', chat: 'B', mode: 'agent' } })
  await c.wait('started')
  const runner = host.hub.peers.get(id).runner
  c.s.terminate()
  await new Promise((r) => setTimeout(r, 110))
  assert(!host.hub.peers.has(id))
  assert.equal(runner.run, null)
  assert.throws(() => runner.answer({ id: 'old', ok: true, text: 'late' }))
})
test('encrypted relay reassembles private frames over an untrusted in-memory broadcast service', async (t) => {
  const sockets = new Set(),
    payloads = []
  class Broker {
    readyState = 1
    constructor() {
      sockets.add(this)
      queueMicrotask(() => this.onopen())
    }
    send(s) {
      const m = JSON.parse(s)
      if (m.event === 'phx_join')
        queueMicrotask(() =>
          this.onmessage({
            data: JSON.stringify({ event: 'phx_reply', ref: '1', payload: { status: 'ok' } }),
          }),
        )
      if (m.event === 'broadcast') {
        payloads.push(s)
        for (const b of sockets) if (b !== this) queueMicrotask(() => b.onmessage({ data: s }))
      }
    }
    close() {
      sockets.delete(this)
    }
  }
  const keys = nacl.box.keyPair()
  const address = 'a'.repeat(20) + '.sb_publishable_' + 'b'.repeat(35) + '.' + b64(keys.publicKey)
  const server = serveRelay(
    address,
    keys.secretKey,
    Broker,
    (p) => {
      p.on('message', (msg) => p.send('response:' + msg))
      p.send('welcome')
    },
    () => {},
  )
  const c = connectRelay(address, Broker)
  t.after(() => {
    c.close()
    server.close()
  })
  const secret = 'private-test-' + randomUUID()
  const data = secret + b64(nacl.randomBytes(38000))
  await new Promise((res, rej) => {
    const timer = setTimeout(() => rej(Error('no encrypted echo')), 5000)
    c.on('message', (msg) => {
      if (msg === 'welcome') c.send(data)
      else {
        assert.equal(msg, 'response:' + data)
        clearTimeout(timer)
        res()
      }
    })
  })
  assert(!payloads.some((p) => p.includes(secret)))
  assert(payloads.length > 6)
})
