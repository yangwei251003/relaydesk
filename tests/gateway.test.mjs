import { detectedTools } from '../server/tool-paths.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { join, parse, resolve } from 'node:path'
import {
  mkdtempSync,
  writeFileSync,
  readFileSync,
  existsSync,
  readdirSync,
  rmSync,
  mkdirSync,
} from 'node:fs'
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
  const [port, gatewayPort, clientPort] = await loopbackPorts(3)
  const procs = []
  const host = await startHost({
    port,
    gatewayPort,
    clientPort,
    dir,
    dist,
    owner: true,
    publicDist: dist,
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
  const login = async (c, code, kind = 'web') => {
    const nonce = (await c.wait('challenge')).nonce
    c.send({ ...deviceAuth(c.key, nonce, { name: 'QA device', code }), kind })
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
  return { host, procs, own, origin, remote, device, pair, login, dir, dist, clientPort, gatewayPort }
}
test('a signed-in host serves a paired companion without a target Codex, credentials or a shared folder', async (t) => {
  const { host, own, remote, dir, dist, clientPort, gatewayPort } = await rig(t)
  const state = join(dir, 'state'),
    folder = join(dir, 'target-work')
  const marker = 'test-only-' + randomUUID()
  let attempts = 0,
    client,
    device
  try {
    client = await startHost({
      port: clientPort,
      gatewayPort,
      dir: state,
      dist,
      owner: false,
      newRpc: () => {
        attempts++
        throw Error('No Codex installed here')
      },
    })
    const uri = new URL(client.url)
    device = new Client(uri.origin + '/local', uri.origin)
    await device.wait('local')
    device.send({ type: 'localAuth', secret: new URLSearchParams(uri.hash.slice(1)).get('local') })
    assert.equal((await device.wait('localReady')).role, 'client')
    device.send({ type: 'admin', action: 'newCode' })
    assert.match((await device.wait('error')).reason, /仅限/)
    own.send({ type: 'admin', action: 'newCode', days: 1, minutes: 30 })
    const { code } = await own.wait('invitation')
    device.send({ type: 'connect', name: 'Test machine', url: remote, code })
    const { check } = await device.wait('pending')
    const { id } = host.hub.snapshot().devices.find((d) => d.check === check)
    assert.equal((await own.wait('notice')).action, '申请配对')
    own.send({ type: 'admin', action: 'approve', id, check })
    await device.wait('ready')
    assert.equal((await own.wait('notice')).action, '已连接')
    assert(!readFileSync(join(state, 'connection.json'), 'utf8').includes(code))
    device.send({ type: 'folder', path: dir, newName: '../escape' })
    await device.wait('error')
    device.send({ type: 'folder', path: dir, newName: 'target-work' })
    // Allow the folder worker's 6.5s operation timeout plus process startup on Windows.
    const scope = (await device.wait('folder', 15000)).path
    await device.wait('extensions', 15000)
    assert(existsSync(folder))
    device.send({ type: 'selfTest', scope })
    assert.match((await device.wait('selfTest', 13000)).info, /Node.js/)
    assert.deepEqual(readdirSync(folder), [])
    assert.equal(host.hub.snapshot().devices[0].turns, 0)
    writeFileSync(join(folder, 'check.mjs'), 'console.log(' + JSON.stringify(marker) + ')')
    device.send({ type: 'start', task: { chat: 'test1', prompt: 'Verify', scope, mode: 'agent' } })
    await device.wait('started')
    const worker = host.hub.peers.get(id).runner.rpc
    assert(!JSON.stringify(worker.calls).includes('target-work'))
    const call = (id, tool, args) =>
      worker.emit('event', {
        method: 'item/tool/call',
        id,
        params: { threadId: 'test', turnId: 'run', tool, arguments: args },
      })
    call(7, 'run_command', { program: 'node', args: ['check.mjs'] })
    const cmd = await device.wait('request')
    assert.equal(cmd.kind, 'approval')
    device.send({ type: 'answer', id: cmd.id, ok: true })
    const result = await device.wait('command', 8000)
    assert.equal(result.output.trim(), marker)
    call(8, 'write_file', { path: 'result.txt', content: marker })
    const edit = await device.wait('request')
    assert.equal(edit.kind, 'localFile')
    assert(!existsSync(join(folder, 'result.txt')))
    device.send({ type: 'answer', id: edit.id, ok: true })
    await device.wait('localChange')
    assert.equal(readFileSync(join(folder, 'result.txt'), 'utf8'), marker)
    assert(!existsSync(join(dir, 'empty/result.txt')))
    assert(!JSON.stringify(host.hub.snapshot()).includes(marker))
    call(9, 'write_file', { path: 'blocked.txt', content: 'never' })
    const last = await device.wait('request')
    own.send({ type: 'admin', action: 'stop', id })
    await device.wait('done')
    device.send({ type: 'answer', id: last.id, ok: true })
    await device.wait('error')
    assert(!existsSync(join(folder, 'blocked.txt')))
    own.send({ type: 'admin', action: 'revoke', id })
    assert.match((await device.wait('denied')).reason, /撤销/)
    assert.equal(attempts, 0)
  } finally {
    device?.s.terminate()
    await client?.stop()
  }
})
test('stopping a partial upload discards the connection before any model call', async (t) => {
  const { host, pair, own, procs } = await rig(t)
  const { c, id } = await pair()
  const p = host.hub.peers.get(id)
  p.ws.emit('progress', 24576)
  assert(host.hub.snapshot().devices[0].uploading)
  own.send({ type: 'admin', action: 'stop', id })
  assert.equal((await c.wait('denied')).retry, true)
  assert(!host.hub.peers.has(id))
  assert(procs.every((w) => !w.calls.some((c) => c.method === 'turn/start')))
  assert(host.hub.db.allowed(id))
})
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
  assert(
    updated.info.tools.every((name) => detectedTools.includes(name) && /^[a-zA-Z0-9_+-]+$/.test(name)),
  )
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
for (const kind of ['web', 'native']) {
  test(kind + ' pairing hides host metadata and rejects owner actions', async (t) => {
    const { pair, host, own } = await rig(t)
    const other = await pair()
    const hub = host.hub
    const plan = randomUUID()
    const meter = randomUUID()
    hub.modelInfo.plan = plan
    hub.limits = [{ id: meter }]
    const { c, id, code } = await pair(kind)
    const ready = c.history.find((m) => m.type === 'ready')
    assert.equal(ready.kind, kind)
    assert.equal(ready.nativeAutomation, kind === 'native' ? 1 : undefined)
    assert.equal(ready.nativeTools, kind === 'native' ? 1 : undefined)
    assert.equal(ready.device.id, id)
    assert.deepEqual(Object.keys(ready.device).sort(), ['id', 'name', 'until'])
    assert.deepEqual(Object.keys(ready).sort(), [
      'device',
      'kind',
      'models',
      ...(kind === 'native' ? ['nativeAutomation', 'nativeTools'] : []),
      'parallel',
      'portable',
      'protocol',
      'receiptHeartbeat',
      'type',
    ])
    const ownerSecret = new URLSearchParams(new URL(host.url).hash.slice(1)).get('local')
    assert(ownerSecret)
    own.send({ type: 'admin', action: 'newCode', days: 7 })
    const pending = await own.wait('invitation')
    const expiry = hub.snapshot().codeExpiry
    const grant = hub.db.getDevice(other.id).until
    assert.equal(hub.snapshot().plan, plan)
    assert.equal(hub.snapshot().limits[0].id, meter)
    assert(expiry > Date.now())
    for (const action of [
      'prepareInvite',
      'newCode',
      'cancelCode',
      'approve',
      'extend',
      'pause',
      'revoke',
      'stopAll',
      'tunnel',
      'shutdown',
    ]) {
      c.send({ type: 'admin', action, id: other.id, days: 90 })
      assert.equal((await c.wait('error')).at, 'admin')
    }
    assert.equal(hub.snapshot().codeExpiry, expiry)
    assert.equal(hub.db.getDevice(other.id).until, grant)
    assert(hub.db.allowed(other.id) && hub.db.allowed(id))
    assert.equal(hub.snapshot().devices.filter((d) => d.online).length, 2)
    const packets = JSON.stringify(c.history)
    for (const value of [ownerSecret, other.id, plan, meter, hub.db.get('owner'), code, pending.code]) {
      assert(!packets.includes(value))
    }
    assert(!c.history.some((m) => ['admin', 'invitation', 'localReady'].includes(m.type)))
  })
}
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
test('only a v2 native connector gets isolated project tools and host-measured usage', async (t) => {
  const { host, own, device, pair } = await rig(t)
  const legacy = device()
  const nonce = (await legacy.wait('challenge')).nonce
  legacy.send({
    ...deviceAuth(legacy.key, nonce, { name: 'old', code: host.hub.db.issue().code }),
    protocol: 1,
  })
  assert.match((await legacy.wait('denied')).reason, /新版/)
  const { c, id } = await pair('native')
  c.send({ type: 'lease' })
  await c.wait('error')
  const trace = 't'.repeat(24)
  c.send({ type: 'start', trace, task: { prompt: 'work', mode: 'agent', project: true, chat: 'abc' } })
  assert.equal((await c.wait('started')).trace, trace)
  const rpc = host.hub.peers.get(id).runner.rpc
  const cfg = rpc.calls.find((m) => m.method === 'thread/start').params
  assert.equal(cfg.isolatedDynamicTools, true)
  assert.deepEqual(cfg.environments, [])
  assert.equal(cfg.cwd, undefined)
  assert(cfg.dynamicTools.some((t) => t.name === 'run_command'))
  rpc.emit('event', {
    method: 'thread/tokenUsage/updated',
    params: { threadId: 'test', tokenUsage: { total: { totalTokens: 123 } } },
  })
  assert.equal(host.hub.snapshot().devices.find((d) => d.id === id).tokens, 123)
  c.send({ type: 'settle', tokens: 999 })
  await c.wait('error')
  own.send({ type: 'admin', action: 'stop', id })
  assert.equal((await c.wait('interrupt')).trace, trace)
  assert.equal((await c.wait('done')).status, 'interrupted')
  assert.equal(host.hub.db.getDevice(id).tokens, 123)
})
test('host logout immediately invalidates live turns and admissions', async (t) => {
  const { host, pair } = await rig(t)
  const { c, id } = await pair('native')
  c.send({
    type: 'start',
    trace: 'x'.repeat(24),
    task: { prompt: 'task', chat: 'b', project: true, mode: 'agent' },
  })
  await c.wait('started')
  const runner = host.hub.peers.get(id).runner
  host.hub.control.emit('event', { method: 'account/updated', params: { authMode: null } })
  assert.equal((await c.wait('denied')).retry, true)
  assert(!host.hub.modelInfo)
  assert(!host.hub.peers.size)
  assert.equal(runner.run, null)
})
test('active model task is stopped and late tool calls rejected on disconnect', async (t) => {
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
for (const bulk of [false, true])
  test(
    'encrypted relay reassembles private frames over an untrusted in-memory broadcast service, bulk=' +
      bulk,
    async (t) => {
      const sockets = new Set(),
        payloads = []
      class Broker {
        readyState = 1
        n = 0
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
            // Mix delay, duplicates and one lost frame. Only a single, complete
            // application message should reach the recipient.
            const i = ++this.n
            if (m.payload.payload.from === 'c' && i === 3) return
            for (const b of sockets)
              if (b !== this) {
                const once = () => b.onmessage({ data: s })
                setTimeout(once, i === 4 ? 140 : 0)
                if (i === 5) setTimeout(once, 8)
              }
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
          if (bulk) p.enableBulk()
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
      const data = secret + b64(nacl.randomBytes(bulk ? 524288 : 180000))
      await new Promise((res, rej) => {
        const timer = setTimeout(() => rej(Error('no encrypted echo')), 32000)
        c.on('message', (msg) => {
          if (msg === 'welcome') {
            assert.equal(sockets.size, 2)
            if (bulk) c.enableBulk()
            c.send(data)
          } else {
            assert.equal(msg, 'response:' + data)
            clearTimeout(timer)
            res()
          }
        })
      })
      assert(!payloads.some((p) => p.includes(secret)))
      assert(payloads.length > 6)
      assert.equal(sockets.size, bulk ? 8 : 2)
      if (bulk) {
        c.send(data)
        assert.equal(c.cancelUpload(), true)
        assert.equal(c.readyState, 3)
      }
      c.close()
      server.close()
      assert.equal(sockets.size, 0)
    },
  )
