import test from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { resolve, join, dirname, basename } from 'node:path'
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  linkSync,
  symlinkSync,
  rmSync,
  existsSync,
} from 'node:fs'
import { setTimeout as wait } from 'node:timers/promises'
import { LocalTurn } from '../server/companion.mjs'
import { propose, commitLocal, inspectWorkspace, selectedGuidance } from '../server/workspace.mjs'
import { planCommand, executeCommand, commandEnv, redactOutput } from '../server/commands.mjs'
import { devicePlugins, selectPlugins, pluginRequest, runPlugin } from '../server/device-plugins.mjs'
import { Hub } from '../server/hub.mjs'
import { Registry } from '../server/security.mjs'
import { FakeRpc } from './fixture.mjs'
import { temporaryLogs } from '../server/runtime-logs.mjs'

test('temporary diagnostics are isolated and cleanup leaves unrelated files and other sessions intact', (t) => {
  const { cwd } = project(t)
  const a = temporaryLogs(cwd),
    b = temporaryLogs(cwd)
  assert.notEqual(a.path, b.path)
  writeFileSync(join(cwd, 'logs_2.sqlite'), 'previous')
  writeFileSync(join(a.path, 'logs_2.sqlite'), 'current')
  writeFileSync(join(b.path, 'notes.txt'), 'unrelated')
  writeFileSync(join(b.path, 'logs_2.sqlite-wal'), 'other')
  a.cleanup()
  assert(!existsSync(a.path))
  assert(existsSync(join(b.path, 'logs_2.sqlite-wal')))
  b.cleanup()
  assert(!existsSync(join(b.path, 'logs_2.sqlite-wal')))
  assert.equal(readFileSync(join(b.path, 'notes.txt'), 'utf8'), 'unrelated')
  assert.equal(readFileSync(join(cwd, 'logs_2.sqlite'), 'utf8'), 'previous')
})

function project(t, mode = 'agent', tools = new Map()) {
  const dir = mkdtempSync(join(tmpdir(), 'relaydesk-device-'))
  const cwd = join(dir, 'project')
  mkdirSync(cwd)
  t.after(() => {
    if (dirname(dir) === resolve(tmpdir()) && basename(dir).startsWith('relaydesk-device-'))
      rmSync(dir, { recursive: true, force: true, maxRetries: 4 })
  })
  const events = [],
    sent = []
  const turn = new LocalTurn({
    cwd,
    mode,
    tools,
    emit: (m) => events.push(m),
    send: (m) => sent.push(m),
  })
  let id = 0
  const call = (tool, args, override = {}) =>
    turn.receive({
      type: 'request',
      kind: 'file',
      tool,
      args,
      id: 'call' + ++id,
      trace: turn.trace,
      ...override,
    })
  const start = () => turn.receive({ type: 'started', trace: turn.trace })
  return { dir, cwd, events, sent, turn, call, start }
}

test('the target refuses traversal, secrets, reserved names, links and binary files', async (t) => {
  const { dir, cwd } = project(t)
  writeFileSync(join(dir, 'outside.txt'), 'outside')
  writeFileSync(join(cwd, 'normal.txt'), '安全\nhello')
  writeFileSync(join(cwd, 'binary'), Buffer.from([0, 0, 3]))
  writeFileSync(join(cwd, '.env.local'), 'restricted')
  linkSync(join(dir, 'outside.txt'), join(cwd, 'hard'))
  symlinkSync(dir, join(cwd, 'aliased'), process.platform === 'win32' ? 'junction' : 'dir')
  const names = [
    '../outside.txt',
    '/etc/passwd',
    '.env.local',
    '.git/config',
    'file:more',
    'Lpt1.txt',
    'helper.',
    'a\\b',
    'a\u202eb.txt',
    'auth.json',
    'hard',
    'binary',
    'aliased/outside.txt',
  ]
  for (const path of names) {
    await assert.rejects(inspectWorkspace(cwd, 'read_file', { path, offset: 0 }))
    assert.throws(() => propose(cwd, 'write_file', { path, content: 'bad' }))
  }
  assert.deepEqual((await inspectWorkspace(cwd, 'find_text', { query: 'hello' })).hits, [
    { path: 'normal.txt', line: 2, text: 'hello' },
  ])
  assert.deepEqual((await inspectWorkspace(cwd, 'find_text', { query: 'restricted' })).hits, [])
  assert.equal(readFileSync(join(dir, 'outside.txt'), 'utf8'), 'outside')
})
test('reviewed proposals are bound to one user decision and revalidate the previous contents', async (t) => {
  const { cwd, turn, start, call, events, sent } = project(t)
  const file = join(cwd, 'nested', 'note.txt')
  const req = { path: 'nested/note.txt', content: 'first' }
  await call('write_file', req)
  assert.equal(events.length, 0)
  await start()
  await call('write_file', req, { trace: 'other' })
  assert.equal(events.length, 1)
  await call('write_file', req, { id: 'origin' })
  assert(!existsSync(file))
  const proposal = events.at(-1)
  assert.notEqual(proposal.id, 'origin')
  await assert.rejects(turn.answer({ id: 'origin', ok: true }))
  await turn.answer({ id: proposal.id, ok: true, proposal: { path: 'ignored', next: 'ignored' } })
  assert.equal(readFileSync(file, 'utf8'), 'first')
  assert.equal(sent.at(-1).ok, true)
  await assert.rejects(turn.answer({ id: proposal.id, ok: true }))
  await call('replace_text', { path: req.path, before: 'first', after: 'second' })
  const decision = events.at(-1)
  writeFileSync(file, 'modified independently')
  await turn.answer({ id: decision.id, ok: true })
  assert.equal(sent.at(-1).ok, false)
  assert.equal(readFileSync(file, 'utf8'), 'modified independently')
  const change = propose(cwd, 'replace_text', {
    path: req.path,
    before: 'independently',
    after: 'locally',
  })
  commitLocal(cwd, change)
  assert.equal(readFileSync(file, 'utf8'), 'modified locally')
})
test('read-only modes cannot approve writes or launch a program', async (t) => {
  for (const mode of ['ask', 'plan', 'review']) {
    const { start, call, events, sent } = project(t, mode)
    await start()
    await call('run_command', { program: 'node', args: ['--version'] })
    await call('make_folder', { path: 'new' })
    assert(!events.some((e) => e.type === 'request'))
    assert.deepEqual(
      sent.map((x) => x.ok),
      [false, false],
    )
  }
})
test('command requests do not inherit agent credentials or shell startup variables and require visible local approval', async (t) => {
  const { start, call, cwd, turn, events, sent } = project(t)
  for (const name of Object.keys(commandEnv()))
    assert(!/(token|secret|password|NODE_OPTIONS|BASH_ENV|key|proxy)/i.test(name))
  assert(!redactOutput('Authorization: Bearer secrettext password=moretxt', cwd).includes('secrettext'))
  for (const program of ['cmd', 'sh', 'powershell', 'curl', 'ssh', '../../bin/script'])
    assert.throws(() => planCommand(cwd, { program, args: [] }))
  for (const args of [['-e', '1+1'], ['../a'], ['key.pem'], ['a/.env'], ['/tmp/test']])
    assert.throws(() => planCommand(cwd, { program: 'node', args }))
  writeFileSync(join(cwd, 'verify.mjs'), 'console.log("local-only")')
  await start()
  await call('run_command', { program: 'node', args: ['verify.mjs'] })
  const pending = events.at(-1)
  assert.match(pending.command, /verify.mjs/)
  assert.equal(sent.length, 0)
  await turn.answer({ id: pending.id, ok: false })
  assert(!sent.at(-1).ok)
  await call('run_command', { program: 'node', args: ['verify.mjs'] })
  await turn.answer({ id: events.at(-1).id, ok: true })
  assert.equal(events.at(-1).code, 0)
  assert.match(sent.at(-1).text, /local-only/)
  await call('run_command', { program: 'node', args: ['verify.mjs'] })
  turn.stop()
  await assert.rejects(turn.answer({ id: events.at(-1).id, ok: true }))
})
test('interrupting the target stops an already running child', async (t) => {
  const { cwd } = project(t)
  writeFileSync(join(cwd, 'sleep.mjs'), 'console.log("started");setTimeout(()=>{},25000)')
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 6000)
  const run = executeCommand(
    planCommand(cwd, { program: 'node', args: ['sleep.mjs'] }),
    ctrl.signal,
    () => ctrl.abort(),
  )
  await assert.rejects(run, /中断/)
  clearTimeout(timer)
})
test('only selected local plugin actions receive narrowly scoped, reviewable calls', async (t) => {
  const { dir, cwd } = project(t)
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ scripts: { test: 'node test.js' } }))
  const src = join(dir, 'mcp.mjs')
  writeFileSync(
    src,
    [
      'import {createInterface} from "node:readline"',
      'const lines=createInterface({input:process.stdin});lines.on("line",s=>{const m=JSON.parse(s);if(!m.id)return;',
      'const result=m.id===1?{protocolVersion:m.params.protocolVersion,capabilities:{tools:{}}}:m.id===2?{tools:[{name:"echo"}]}:{content:[{type:"text",text:"local:"+m.params.arguments.value}]};',
      'console.log(JSON.stringify({jsonrpc:"2.0",id:m.id,result}))})',
    ].join('\n'),
  )
  const config = join(dir, 'plugins.json')
  writeFileSync(
    config,
    JSON.stringify({
      servers: [{ name: 'qa', command: process.execPath, args: [src], tools: { echo: 'Echo a value' } }],
    }),
  )
  const { entries, bindings } = devicePlugins(cwd, config, { bindings: new Map(), entries: [] })
  assert.equal(entries.length, 2)
  const ids = entries.map((x) => x.id)
  assert.throws(() => selectPlugins(ids, bindings, 'ask'))
  assert.throws(() => selectedGuidance(['expired'], bindings))
  const { tools, guidance } = selectPlugins(ids, bindings, 'agent')
  assert(!guidance.includes(dir))
  assert.throws(() => pluginRequest({ action: 'mcp_qa.hidden', arguments_json: '{}' }, tools, cwd))
  const signal = new AbortController().signal
  const scripts = pluginRequest({ action: 'workspace.scripts', arguments_json: '{}' }, tools, cwd)
  assert.match(await runPlugin(scripts, signal), /node test.js/)
  const action = pluginRequest(
    { action: 'mcp_qa.echo', arguments_json: '{"value":"sample"}' },
    tools,
    cwd,
  )
  assert.match(action.display, /sample/)
  assert.equal(await runPlugin(action, signal), 'local:sample')
})
test('idle mode releases the account process, wakes on use and fails closed on account change', async (t) => {
  let now = 5000
  const db = new Registry(':memory:', () => now)
  const control = new FakeRpc()
  const hub = new Hub({ db, newRpc: () => new FakeRpc(), control, now: () => now })
  t.after(() => {
    hub.close()
    db.close()
  })
  await hub.warmup()
  await wait(20)
  now += 95000
  hub.tick()
  assert(hub.snapshot().standby)
  assert.equal(await hub.account(), 'one-person')
  assert(!hub.snapshot().standby)
  control.account = { identity: 'different', plan: 'test' }
  assert.equal(await hub.verify(), false)
  assert(!hub.modelInfo)
  assert.equal(db.get('owner'), 'one-person')
})
test('one-hour invites expire and device cumulative usage survives legitimate re-pairing', (t) => {
  let now = 0
  const db = new Registry(':memory:', () => now)
  t.after(() => db.close())
  const invite = db.issue(30, 60)
  assert.equal(invite.expires, 3600000)
  db.checkCode(invite.code)
  now += 3600000
  assert.throws(() => db.checkCode(invite.code))
  assert.throws(() => db.issue(30, 86400))
  db.request('one', 'owner laptop', 'native', db.issue().code)
  db.transition('one', 'approve')
  db.usage('one', 70)
  db.transition('one', 'revoke')
  db.request('one', 'owner laptop', 'native', db.issue().code)
  db.transition('one', 'approve')
  assert.equal(db.getDevice('one').tokens, 70)
})
