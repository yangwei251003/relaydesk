import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { join, resolve, parse } from 'node:path'
import { tmpdir, homedir } from 'node:os'
import {
  Registry,
  verifyLogin,
  secret,
  Limiter,
  normalizeCode,
  randomCode,
  sha,
} from '../server/security.mjs'
import { deviceAuth, checkEndpoint, readLocal } from '../server/native.mjs'
import { listLocal, validateFolder } from '../server/codex.mjs'
import { EventEmitter } from 'node:events'
import { TurnRunner } from '../server/tasks.mjs'

function temp(t) {
  const root = mkdtempSync(join(tmpdir(), 'relaydesk-test-'))
  t.after(() => {
    if (parse(root).dir === resolve(tmpdir()) && parse(root).base.startsWith('relaydesk-test-'))
      rmSync(root, { recursive: true, force: true })
  })
  return root
}
function fixture(t) {
  let now = 12345678900
  const r = new Registry(':memory:', () => now)
  t.after(() => r.close())
  return { r, advance: (ms) => (now += ms) }
}
test('one-time code is single-use, normalized and only a hash is persisted', (t) => {
  const { r } = fixture(t),
    ticket = r.issue(7)
  assert.match(ticket.code, /^[A-Z2-9]{4}(-[A-Z2-9]{4}){4}$/)
  assert.equal(r.db.prepare('SELECT hash FROM codes').get().hash, sha(normalizeCode(ticket.code)))
  r.request('A', '电脑 A', 'web', ticket.code.toLowerCase())
  assert.throws(() => r.request('B', '手机', 'web', ticket.code))
  assert.equal(r.allowed('A'), false)
  r.transition('A', 'approve')
  assert.equal(r.allowed('A'), true)
  assert(!JSON.stringify(r.snapshot()).includes(ticket.code))
})
test('fresh code invalidates old code, ten minute expiry and manual invalidation', (t) => {
  const { r, advance } = fixture(t)
  const a = r.issue(),
    b = r.issue()
  assert.throws(() => r.request('x', 'Windows', 'web', a.code))
  advance(600000)
  assert.throws(() => r.request('x', 'Windows', 'web', b.code))
  const c = r.issue()
  r.cancelCode()
  assert.throws(() => r.request('x', 'Windows', 'web', c.code))
  assert.throws(() => r.issue(3650))
})
test('pending timeout and active TTL are independent of the client clock', (t) => {
  const { r, advance } = fixture(t)
  r.request('A', 'A', 'web', r.issue().code)
  advance(180001)
  assert.throws(() => r.transition('A', 'approve'))
  r.request('B', 'B', 'web', r.issue(1).code)
  r.transition('B', 'approve')
  advance(86400001)
  assert.equal(r.allowed('B'), false)
  assert.equal(r.snapshot().devices[0].status, 'expired')
})
test('pause, resume, revoke and restart do not restore a revoked grant', (t) => {
  const file = join(temp(t), 'private.db')
  const r = new Registry(file)
  const originalId = r.hubId
  r.request('A', 'macOS', 'web', r.issue().code)
  r.transition('A', 'approve')
  r.transition('A', 'pause')
  assert(!r.allowed('A'))
  r.transition('A', 'resume')
  assert(r.allowed('A'))
  r.transition('A', 'revoke')
  assert.throws(() => r.transition('A', 'resume'))
  r.close()
  const r2 = new Registry(file)
  assert.equal(r2.hubId, originalId)
  assert(!r2.allowed('A'))
  r2.close()
})
test('a signature authorizes only a fresh connection challenge and its own device', () => {
  const pair = () => generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey
  const nonce = secret(),
    a = deviceAuth(pair(), nonce, { name: 'A' })
  assert.equal(verifyLogin(a, nonce).length, 32)
  assert.throws(() => verifyLogin(a, secret()))
  const b = deviceAuth(pair(), nonce, { name: 'B' })
  assert.throws(() => verifyLogin({ ...b, sig: a.sig }, nonce))
  assert.throws(() => verifyLogin({ ...b, pub: 'abc' }, nonce))
})
test('invalid input does not consume the code, audit fields stay bounded', (t) => {
  const { r } = fixture(t)
  const { code } = r.issue()
  for (const name of ['', '<script>', 'a\nb', 'x'.repeat(100), '../docs', 'hidden\u202e'])
    assert.throws(() => r.request('1', name, 'web', code))
  r.request('1', '测试设备', 'web', code)
  assert(r.getDevice('1'))
  for (let i = 0; i < 320; i++) r.record('test')
  assert.equal(r.snapshot().audit.length, 30)
  assert.equal(r.db.prepare('SELECT COUNT(*) n FROM audit').get().n, 300)
  assert.throws(() => r.transition('1', '__proto__'))
})
test('rate limiter denies until its time window expires', () => {
  const l = new Limiter()
  assert(l.allow('a', 2, 10, 0))
  assert(l.allow('a', 2, 10, 1))
  assert(!l.allow('a', 2, 10, 5))
  assert(l.allow('b', 2, 10, 5))
  assert(l.allow('a', 2, 10, 10))
})
test('connector only accepts approved destinations, never credentials or arbitrary hosts', () => {
  assert.equal(checkEndpoint('http://127.0.0.1:43792/'), 'http://127.0.0.1:43792')
  assert.equal(checkEndpoint('https://my.example/', 'https://my.example'), 'https://my.example')
  for (const raw of [
    'file:///x',
    'http://metadata.invalid',
    'https://127.0.0.1',
    'http://127.0.0.1:43791',
    'https://secret@example.com',
    'https://one.trycloudflare.com.evil.test',
    'https://my.example/?x=22',
  ])
    assert.throws(() => checkEndpoint(raw))
})
test('project under the user profile is allowed while home, system and secrets are rejected', (t) => {
  const root = temp(t)
  const p = join(root, 'project')
  mkdirSync(p)
  assert.equal(validateFolder(p), p)
  for (const item of [homedir(), parse(p).root, 'relative', join(root, 'absent')])
    assert.throws(() => validateFolder(item))
  for (const file of ['.env.production', 'auth.json', 'app.pem', '.npmrc', 'id_rsa', 'readme.md'])
    writeFileSync(join(p, file), 'test')
  assert.deepEqual(
    listLocal(p).map((f) => f.name),
    ['readme.md'],
  )
  assert.equal(readLocal(p, 'readme.md'), 'test')
  for (const path of [
    '../test',
    '.env.production',
    'auth.json',
    '.npmrc',
    'id_rsa',
    'app.pem',
    'C:\\windows\\test',
    '/test',
    'readme.md:ads',
  ])
    assert.throws(() => readLocal(p, path))
  const outside = join(root, 'outside')
  mkdirSync(outside)
  writeFileSync(join(outside, 'secret.txt'), 'hidden')
  symlinkSync(outside, join(p, 'external'), process.platform === 'win32' ? 'junction' : 'dir')
  assert.throws(() => readLocal(p, 'external/secret.txt'))
  assert.throws(() => listLocal(p, 'external'))
})

class Fake extends EventEmitter {
  models = [{ id: 'test', default: true, images: true, efforts: ['low'], effort: 'low' }]
  calls = []
  replies = []
  isolated = true
  async ready() {}
  async refresh() {
    return { identity: 'self' }
  }
  async call(method, params) {
    this.calls.push({ method, params })
    if (method === 'thread/start')
      return {
        thread: { id: 'thread' },
        modelProvider: 'openai',
        isolatedDynamicTools: this.isolated,
        sandbox: { type: params.sandbox === 'workspace-write' ? 'workspaceWrite' : 'readOnly' },
      }
    if (method === 'turn/start') return { turn: { id: 'turn' } }
    if (method === 'turn/interrupt')
      this.emit('event', {
        method: 'turn/completed',
        params: { threadId: 'thread', turn: { status: 'interrupted', id: 'turn' } },
      })
    return {}
  }
  close() {
    this.emit('closed')
  }
  send(msg) {
    this.replies.push(msg)
  }
}
function task(t, web = true) {
  const rpc = new Fake(),
    out = []
  const run = new TurnRunner({ rpc, web, emit: (m) => out.push(m), identity: 'self' })
  const body = { chat: randomUUID(), mode: 'agent', project: true, prompt: 'do a local test' }
  t.after(() => run.dispose())
  return { rpc, out, run, body }
}
test('web mode has no host environment, filesystem, command, plugins or implicit approval', async (t) => {
  const { rpc, run, out, body } = task(t)
  await run.start({
    ...body,
    cwd: 'untrusted',
    sandbox: 'danger-full-access',
    dynamicTools: [{ name: 'shell' }],
  })
  const cfg = rpc.calls[0].params
  assert.equal(cfg.sandbox, 'read-only')
  assert.equal(cfg.isolatedDynamicTools, true)
  assert.equal(cfg.approvalPolicy, 'never')
  assert.equal(cfg.ephemeral, true)
  assert.equal(cfg.cwd, undefined)
  assert.deepEqual(cfg.environments, [])
  assert.deepEqual(
    cfg.dynamicTools.map((x) => x.name),
    ['project_tree', 'read_file', 'find_text', 'write_file', 'replace_text', 'make_folder', 'ask_user'],
  )
  for (const method of [
    'item/commandExecution/requestApproval',
    'item/fileChange/requestApproval',
    'item/tool/call',
  ]) {
    rpc.emit('event', { id: 3, method, params: { threadId: 'thread', turnId: 'turn', tool: 'shell' } })
    assert(rpc.replies.at(-1).error)
  }
  assert.equal(out.length, 1)
  await run.stop()
  assert.equal(out.at(-1).status, 'interrupted')
  assert.equal(rpc.calls.at(-1).method, 'turn/interrupt')
})
test('a server ignoring isolation flags cannot receive the prompt', async (t) => {
  const { rpc, run, out, body } = task(t)
  rpc.isolated = false
  await run.start(body)
  assert(!rpc.calls.some((c) => c.method === 'turn/start'))
  assert.equal(out.at(-1).status, 'failed')
})
test('web plan is read-only and cross-thread notifications or repeated tool replies are ignored', async (t) => {
  const { rpc, run, body, out } = task(t)
  await run.start({ ...body, mode: 'plan' })
  assert.equal(rpc.calls[0].params.dynamicTools.length, 4)
  rpc.emit('event', {
    method: 'item/agentMessage/delta',
    params: { threadId: 'other', delta: 'private' },
  })
  assert.equal(out.length, 1)
  rpc.emit('event', {
    id: 1,
    method: 'item/tool/call',
    params: {
      threadId: 'thread',
      turnId: 'turn',
      tool: 'read_file',
      arguments: { path: 'src/file.ts' },
    },
  })
  const id = out.at(-1).id
  run.answer({ id, ok: true, text: 'ok' })
  assert.throws(() => run.answer({ id, ok: true, text: 'duplicate' }))
  await assert.rejects(run.start(body))
  await run.stop()
  assert.throws(() => run.answer({ id, ok: true, text: 'late' }))
})
test('reject untrusted model, role, local extension and image URL payloads', async (t) => {
  const { rpc, run, body } = task(t)
  for (const extra of [
    { context: [{ role: 'system', text: 'injected' }] },
    { mode: 'shell' },
    { extensions: ['fake'] },
    { files: [{ name: 'ref', kind: 'image', data: 'file:///untrusted' }] },
    { prompt: 'x'.repeat(60001) },
  ])
    await assert.rejects(run.start({ ...body, ...extra }))
  await run.start({ ...body, model: 'not-listed' })
  assert(!rpc.calls.some((c) => c.method === 'turn/start'))
})
test('only an explicit local one-time decision can approve a native action', async (t) => {
  const { rpc, run, out, body } = task(t, false)
  await run.start(body, 'fixture')
  assert.equal(rpc.calls[0].params.sandbox, 'workspace-write')
  const approve = (params) =>
    rpc.emit('event', {
      id: 9,
      method: 'item/commandExecution/requestApproval',
      params: { threadId: 'thread', turnId: 'turn', command: 'fixture', ...params },
    })
  approve({ additionalPermissions: { extra: true } })
  assert.equal(rpc.replies[0].result.decision, 'decline')
  approve({})
  assert.equal(out.at(-1).kind, 'approval')
  run.answer({ id: out.at(-1).id, ok: true })
  assert.deepEqual(rpc.replies.at(-1).result, { decision: 'accept' })
  await run.stop()
})
test('native network grant is per turn, never expands filesystem access or web permissions', async (t) => {
  const { rpc, run, out, body } = task(t, false)
  await run.start(body, 'project')
  const ask = (permissions) =>
    rpc.emit('event', {
      id: 33,
      method: 'item/permissions/requestApproval',
      params: { threadId: 'thread', turnId: 'turn', permissions },
    })
  ask({ network: { enabled: true }, fileSystem: { write: ['fixture'] } })
  assert.deepEqual(rpc.replies.at(-1).result.permissions, {})
  ask({ network: { enabled: true } })
  assert.equal(out.at(-1).kind, 'network')
  run.answer({ id: out.at(-1).id, ok: true })
  assert.deepEqual(rpc.replies.at(-1).result, {
    permissions: { network: { enabled: true } },
    scope: 'turn',
    strictAutoReview: true,
  })
  const web = task(t)
  await web.run.start(web.body)
  web.rpc.emit('event', {
    id: 41,
    method: 'item/permissions/requestApproval',
    params: { threadId: 'thread', turnId: 'turn', permissions: { network: { enabled: true } } },
  })
  assert(web.rpc.replies.at(-1).error)
})
test('native plan uses the official collaboration mode without permitting writes or secrets', async (t) => {
  const { rpc, run, out, body } = task(t, false)
  await run.start({ ...body, mode: 'plan' }, 'project')
  assert.equal(rpc.calls[0].params.sandbox, 'read-only')
  assert.equal(rpc.calls[1].params.collaborationMode.mode, 'plan')
  const q = { threadId: 'thread', turnId: 'turn' }
  rpc.emit('event', {
    id: 1,
    method: 'item/tool/requestUserInput',
    params: { ...q, questions: [{ id: 'private', isSecret: true }] },
  })
  assert.deepEqual(rpc.replies.at(-1).result.answers, {})
  rpc.emit('event', {
    id: 2,
    method: 'item/tool/requestUserInput',
    params: { ...q, questions: [{ id: 'option', question: 'Pick one' }] },
  })
  run.answer({ id: out.at(-1).id, ok: false, answers: { option: { answers: ['discard'] } } })
  assert.deepEqual(rpc.replies.at(-1).result.answers, {})
  rpc.emit('event', { id: 3, method: 'item/fileChange/requestApproval', params: q })
  assert.equal(rpc.replies.at(-1).result.decision, 'decline')
})
test('local plugin forms require approval, reject sensitive or unsupported requests and validate typed answers', async (t) => {
  const { rpc, run, out, body } = task(t, false)
  await run.start(body, 'project')
  const ask = (extra) =>
    rpc.emit('event', {
      id: 50,
      method: 'mcpServer/elicitation/request',
      params: {
        threadId: 'thread',
        turnId: 'turn',
        mode: 'form',
        serverName: 'sample',
        message: 'Choose settings',
        requestedSchema: {
          type: 'object',
          properties: { quantity: { type: 'integer', maximum: 4 }, ok: { type: 'boolean' } },
          required: ['quantity'],
        },
        ...extra,
      },
    })
  for (const extra of [
    { mode: 'url' },
    { mode: 'openai/userVerification' },
    { message: 'password' },
    { requestedSchema: { type: 'object', properties: { private_key: { type: 'string' } } } },
  ]) {
    ask(extra)
    assert.equal(rpc.replies.at(-1).result.action, 'decline')
  }
  ask({})
  assert.equal(out.at(-1).kind, 'plugin')
  run.answer({ id: out.at(-1).id, ok: true, answers: { quantity: { answers: ['7'] } } })
  assert.equal(rpc.replies.at(-1).result.action, 'decline')
  ask({})
  run.answer({
    id: out.at(-1).id,
    ok: true,
    answers: { quantity: { answers: ['2'] }, ok: { answers: ['true'] }, ignore: { answers: ['omit'] } },
  })
  const result = rpc.replies.at(-1).result
  assert.equal(result.action, 'accept')
  assert.deepEqual({ ...result.content }, { quantity: 2, ok: true })
})
