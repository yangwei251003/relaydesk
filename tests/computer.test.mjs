import test from 'node:test'
import assert from 'node:assert/strict'
import { join, basename, dirname } from 'node:path'
import {
  writeFileSync,
  mkdirSync,
  readFileSync,
  existsSync,
  lstatSync,
  symlinkSync,
  linkSync,
  realpathSync,
} from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { makeRoot, wait } from './computer-fixture.mjs'
import { LocalTurn } from '../server/companion.mjs'
import { planCommand, executeCommand, OutputLog } from '../server/commands.mjs'
import { locate, discoverTools, toolsFor } from '../server/tool-paths.mjs'
import { webPlan } from '../server/local-web.mjs'
import { buildPlan } from '../server/build-project.mjs'
import { Locations } from '../server/machine-paths.mjs'
import { verifyTools, parseWslRows, localDockerEndpoint } from '../server/machine-info.mjs'
import { unzipSync, strFromU8 } from 'fflate'
import { execFileSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { machinePlan, ProcessBook, LogBook } from '../server/machine-process.mjs'
import { prepareTransfer, commitTransfer, recoveryList } from '../server/machine-files.mjs'
import { inspectWorkspace, SearchBook } from '../server/workspace.mjs'

function env(t, options = {}) {
  const fx = makeRoot()
  const { outside, project } = fx
  const locations = new Locations(project, { documents: outside, downloads: join(fx.home, 'Downloads') })
  const trace = [],
    sent = []
  const turn = new LocalTurn({
    cwd: project,
    mode: 'agent',
    locations,
    trusted: true,
    emit: (x) => trace.push(x),
    send: (x) => sent.push(x),
    ...options,
  })
  t.after(() => {
    turn.stop()
    fx.cleanup()
  })
  let serial = 0
  const call = async (tool, args = {}, expect = true) => {
    if (!turn.started) await turn.receive({ type: 'started', trace: turn.trace, run: 'case' })
    const id = 'r' + ++serial
    await turn.receive({ type: 'request', kind: 'file', id, trace: turn.trace, tool, args })
    await turn.serial
    const reply = sent.find((x) => x.id === id)
    if (expect === null) {
      assert.equal(reply, undefined)
      return trace.at(-1)
    }
    assert.equal(reply?.ok, expect, tool + ' ' + reply?.text?.slice(0, 120))
    return reply?.text
  }
  const json = async (tool, args) => JSON.parse(await call(tool, args))
  return { ...fx, locations, call, json, trace, sent, turn }
}
test('project trust, inactive modes and forged arguments never enable computer tools', async (t) => {
  for (const opts of [
    { locations: undefined },
    { trusted: false },
    { mode: 'ask' },
    { mode: 'plan' },
    { mode: 'review' },
  ]) {
    const { outside, json, call } = env(t, opts)
    writeFileSync(join(outside, 'proof.txt'), 'outside')
    assert.equal((await json('get_capabilities')).scope, 'project')
    await call('read_file', { path: join(outside, 'proof.txt'), computer: true }, false)
    await call('computer_info', { topic: 'system' }, false)
    await call('run_local', { program: 'node', args: ['--version'], cwd: outside }, false)
    await call(
      'call_device_plugin',
      {
        action: 'computer.write',
        arguments_json: '{"path":"@documents/proof.txt","content":"altered"}',
      },
      false,
    )
    assert.equal(readFileSync(join(outside, 'proof.txt'), 'utf8'), 'outside')
  }
})
test('computer grant allows regular files across independent directories and actual local cwd', async (t) => {
  const { call, json, outside, project } = env(t)
  assert.equal((await json('get_capabilities')).scope, 'computer')
  await call('make_folder', { path: '@documents/中文 目录' })
  const path = join(outside, '中文 目录', '输入.txt')
  await call('write_file', { path, content: 'before' })
  await call('replace_text', { path: '@documents/中文 目录/输入.txt', before: 'before', after: 'after' })
  assert.equal((await json('read_file', { path, offset: 0 })).content, 'after')
  assert.equal((await json('file_info', { path })).bytes, 5)
  const marker = 'on-target'
  writeFileSync(
    join(outside, 'work.cjs'),
    "require('fs').writeFileSync('result.txt','" + marker + "');console.log('ran')",
  )
  const r = await json('run_local', { cwd: '@documents', program: 'node', args: ['work.cjs'] })
  assert.equal(r.exitCode, 0)
  assert.equal(readFileSync(join(outside, 'result.txt'), 'utf8'), marker)
  assert(!existsSync(join(project, 'result.txt')))
  assert.match((await json('read_command_log', { id: r.id, offset: 0 })).content, /ran/)
  await call('read_command_log', { id: 'made-up' }, false)
})
test('a plugin call cannot impersonate a native computer operation', async (t) => {
  const { call, outside } = env(t)
  await call(
    'call_device_plugin',
    { action: 'computer.write', arguments_json: '{"path":"@documents/message.txt","content":"forged"}' },
    false,
  )
  assert(!existsSync(join(outside, 'message.txt')))
})
test('sensitive paths, aliases and links remain excluded even with a local grant', async (t) => {
  const { outside, project, locations, call } = env(t)
  const outsideFile = join(outside, 'original.txt')
  writeFileSync(outsideFile, 'retain')
  linkSync(outsideFile, join(project, 'hard'))
  symlinkSync(project, join(outside, 'alias'), process.platform === 'win32' ? 'junction' : 'dir')
  for (const path of [
    '@documents/../secret',
    '@home/.ssh/keys',
    '@documents/.env.local',
    '@documents/alias/hard',
    '@project/hard',
    '@home/.codex/auth.json',
    '@documents/device.pem',
    '@home/AppData/Roaming',
    '@documents/.relaydesk-recovery/abc',
    '//server/share/file',
    '@home//etc/passwd',
    '@project/file:stream',
    '@project/CON.log',
  ]) {
    assert.throws(() => locations.resolve(path, true, true), path)
    await call('write_file', { path, content: 'x' }, false)
  }
  assert.equal(readFileSync(outsideFile, 'utf8'), 'retain')
  for (const name of ['cmd', 'pwsh', 'bash', 'powershell'])
    assert.throws(() => machinePlan(locations, { program: name, args: [] }))
})
test('copy, rename, recycle and verified restore never overwrite a conflicting destination', async (t) => {
  const { outside, project, locations, call, json, turn, sent } = env(t)
  const value = Buffer.from([9, 0, 3, 255, 66])
  writeFileSync(join(project, 'artifact.bin'), value)
  const a = { operation: 'copy', path: '@project/artifact.bin', to: '@documents/file.bin' }
  assert((await json('manage_file', a)).verified)
  await call('manage_file', a, false)
  const move = { operation: 'move', path: a.to, to: '@documents/moved.bin' }
  let approval = await call('manage_file', move, null)
  assert.equal(approval.kind, 'approval')
  assert.match(approval.command, /file\.bin/)
  await turn.answer({ id: approval.id, ok: false })
  assert(!existsSync(join(outside, 'moved.bin')))
  approval = await call('manage_file', move, null)
  writeFileSync(join(outside, 'file.bin'), 'changed since approval')
  await turn.answer({ id: approval.id, ok: true })
  assert(!sent.at(-1).ok)
  writeFileSync(join(outside, 'file.bin'), value)
  approval = await call('manage_file', move, null)
  await turn.answer({ id: approval.id, ok: true })
  assert(sent.at(-1).ok)
  assert(!existsSync(join(outside, 'file.bin')))
  const signal = new AbortController().signal
  const rec = await commitTransfer(
    locations,
    prepareTransfer(locations, { operation: 'recycle', path: move.to }),
    signal,
  )
  assert(!existsSync(join(outside, 'moved.bin')))
  assert.equal(recoveryList(locations, '@documents')[0].id, rec.undo.id)
  writeFileSync(join(outside, 'moved.bin'), 'preserved')
  assert.throws(() => prepareTransfer(locations, rec.undo), /同名/)
  await commitTransfer(
    locations,
    prepareTransfer(locations, { operation: 'move', path: move.to, to: '@documents/other.bin' }),
    signal,
  )
  await commitTransfer(locations, prepareTransfer(locations, rec.undo), signal)
  assert.deepEqual(readFileSync(join(outside, 'moved.bin')), value)
  assert.equal(readFileSync(join(outside, 'other.bin'), 'utf8'), 'preserved')
  assert.equal(recoveryList(locations, '@documents').length, 0)
})
test('directory page 2 and search cursors cover late files, multiple pages within a file and skipped entries', async (t) => {
  const { project } = env(t)
  for (let i = 0; i < 405; i++)
    writeFileSync(
      join(project, 'item-' + String(i).padStart(3, '0') + '.txt'),
      i === 404 ? 'HIT\n'.repeat(187) : 'x',
    )
  writeFileSync(join(project, 'image.png'), 'x')
  const page = await inspectWorkspace(project, 'project_tree', { path: '', offset: 0 })
  assert.equal(page.nextOffset, 350)
  const next = await inspectWorkspace(project, 'project_tree', { path: '', offset: page.nextOffset })
  assert.equal(next.nextOffset, null)
  assert.equal(new Set([...page.entries, ...next.entries].map((x) => x.name)).size, 406)
  const signal = new AbortController().signal
  const searches = new SearchBook()
  const a = await searches.read(project, { query: 'HIT' }, signal)
  assert(a.limited && a.nextCursor)
  const b = await searches.read(project, { cursor: a.nextCursor }, signal)
  await assert.rejects(searches.read(project, { cursor: a.nextCursor }, signal), /失效/)
  const c = await searches.read(project, { cursor: b.nextCursor }, signal)
  assert.equal(c.nextCursor, null)
  assert(a.skipped + b.skipped + c.skipped > 0)
  assert.deepEqual(
    [...a.hits, ...b.hits, ...c.hits].map((h) => h.line),
    Array.from({ length: 187 }, (_, i) => i + 1),
  )
  assert(
    (await searches.read(project, { query: '404.', by: 'name' }, signal)).hits.some(
      (x) => x.path === 'item-404.txt',
    ),
  )
})
test('project-local copy of the running node remains available with an empty PATH', async (t) => {
  const old = process.env.PATH
  try {
    process.env.PATH = ''
    const cwd = dirname(realpathSync.native(process.execPath))
    assert.equal(locate('node', cwd), realpathSync.native(process.execPath))
    const names = toolsFor(await discoverTools(), cwd)
    assert(names.includes('node'))
    assert(!names.includes('python3'))
  } finally {
    process.env.PATH = old
  }
})
test('Git version and compiler -c work without permitting interpreter eval flags', async (t) => {
  const { project } = env(t)
  const signal = new AbortController().signal
  for (const [program, args] of [
    ['node', ['-e', '1']],
    ['python', ['-c', 'pass']],
    ['git', ['-c', 'a=b']],
    ['git', ['--version', 'push']],
    ['gcc', ['-c', '../secret.c']],
  ]) {
    assert.throws(() => planCommand(project, { program, args }))
  }
  const checks = await verifyTools(
    project,
    ['node', 'git', 'python3', 'gcc', 'arm-none-eabi-gcc', 'dotnet'],
    signal,
  )
  assert(checks[0].callable)
  for (const item of checks) {
    if (!item.detected) continue
    if (item.name === 'git') assert.match(item.version, /git version/i)
    if (item.name === 'dotnet' && item.callable) assert.equal(typeof item.sdk, 'boolean')
    if (!['gcc', 'arm-none-eabi-gcc'].includes(item.name)) continue
    writeFileSync(join(project, 'test.c'), 'int add(int a,int b){return a+b;}\n')
    const file = item.name + '.o'
    const outcome = await executeCommand(
      planCommand(project, { program: item.name, args: ['-c', 'test.c', '-o', file] }),
      signal,
    )
    assert.equal(outcome.code, 0, outcome.output)
    const obj = readFileSync(join(project, file))
    assert(lstatSync(join(project, file)).size > 12)
    if (item.name === 'arm-none-eabi-gcc') {
      assert.match(item.target, /arm/)
      assert.equal(obj.readUInt16LE(18), 40)
    }
    t.diagnostic(basename(file) + ' target=' + item.target + ' bytes=' + obj.length)
  }
})
test('paged output includes the first compiler error and final text, bounded logs clearly mark a gap', async (t) => {
  const { outside, json } = env(t)
  writeFileSync(
    join(outside, 'long.cjs'),
    "console.log('first error\\n'+'abc'.repeat(41000)+'\\ntoken=hidden_value\\nEND');process.exitCode=3",
  )
  const r = await json('run_local', { program: 'node', cwd: '@documents', args: ['long.cjs'] })
  assert.equal(r.exitCode, 3)
  assert.match(r.output, /first error/)
  assert.match(r.output, /END/)
  assert(!r.output.includes('hidden_value'))
  const log = await json('read_command_log', { id: r.id, offset: 0, query: 'END' })
  assert(log.offset > 100000)
  const text = new OutputLog(outside)
  text.append('head' + 'x'.repeat(5000000) + 'tail')
  assert(text.page().limited)
  assert.match(text.text(), /^head.*\n… .*省略[\s\S]*tail$/)
})
test('controlled stdin, polling after exit and cancellation stop only the current turn', async (t) => {
  const { outside, locations } = env(t)
  writeFileSync(
    join(outside, 'echo.cjs'),
    "console.log('READY');process.stdin.once('data',v=>{console.log('ECHO '+v);process.exit(0)})",
  )
  const ctrl = new AbortController()
  const logs = new LogBook()
  const book = new ProcessBook(logs, () => {}, ctrl.signal)
  const a = { program: 'node', cwd: '@documents', args: ['echo.cjs'], interactive: true }
  const plan = machinePlan(locations, a)
  assert(plan.review)
  const { id } = await book.start(plan, a)
  await wait(() => book.log({ id }).content.includes('READY'))
  await book.control({ id, operation: 'input', text: 'value\n' })
  await wait(() => book.completed.has(id))
  const end = await book.control({ id, operation: 'poll' })
  assert.equal(end.exitCode, 0)
  assert.match(end.content, /ECHO value/)
  const another = new ProcessBook(logs, () => {}, ctrl.signal)
  await assert.rejects(another.control({ id, operation: 'poll' }))
  const p = await book.start(plan, a)
  assert.equal(p.stdinOpen, true)
  ctrl.abort()
  await wait(() => book.completed.has(p.id))
  assert.equal(book.completed.get(p.id).state, 'stopped')
  await delay(10)
})

test('recovery detects a changed file even when the length is identical', async (t) => {
  const { locations, outside } = env(t)
  const path = join(outside, 'untouched.txt')
  writeFileSync(path, 'retain')
  const signal = new AbortController().signal
  const { undo } = await commitTransfer(
    locations,
    prepareTransfer(locations, { operation: 'recycle', path }),
    signal,
  )
  writeFileSync(join(outside, '.relaydesk-recovery', undo.id, 'content'), 'change')
  await assert.rejects(commitTransfer(locations, prepareTransfer(locations, undo), signal), /校验失败/)
  assert(!existsSync(path))
})

test('local web checks accept only user-visible local development actions', () => {
  const local = { url: 'http://localhost:5173/', mobile: true }
  assert.equal(webPlan(local).viewport.width, 390)
  for (const url of [
    'https://example.org',
    'http://localhost:43793/',
    'http://localhost:9222/',
    'http://example.com:8000',
    'http://localhost:8080/?a=private',
    'http://localhost:9000/#profile',
    'http://127.0.0.2:5000/',
  ]) {
    assert.throws(() => webPlan({ url }))
  }
  for (const step of [
    { action: 'fill', label: 'Password', value: 'example' },
    { action: 'eval', label: 'A' },
    { action: 'click', label: '付款' },
  ])
    assert.throws(() => webPlan({ ...local, steps: [step] }))
})
test('inspect embedded targets, require a real configuration and separate build from hardware', async (t) => {
  const { outside, locations, json } = env(t)
  writeFileSync(
    join(outside, 'led.uvprojx'),
    '<Project><Targets><TargetName>Board A</TargetName><TargetName>Board B</TargetName><Device>STM32F103C8</Device></Targets></Project>',
  )
  const a = { path: '@documents/led.uvprojx', operation: 'inspect' }
  const keil = await json('project_build', a)
  assert.deepEqual(keil.targets, ['Board A', 'Board B'])
  assert.deepEqual(keil.devices, ['STM32F103C8'])
  assert.equal(keil.flash, 'not_requested')
  assert.throws(() => buildPlan(locations, { ...a, operation: 'build' }), /明确指定/)
  writeFileSync(
    join(outside, '.project'),
    '<projectDescription><name>LedTest</name></projectDescription>',
  )
  writeFileSync(
    join(outside, '.cproject'),
    '<configuration name="Debug"/><configuration name="Release"/>',
  )
  const eclipse = await json('project_build', { ...a, path: '@documents/.cproject' })
  assert.deepEqual(eclipse.targets, ['Debug', 'Release'])
  assert.equal(eclipse.project, 'LedTest')
  assert.equal(eclipse.debug, 'not_started')
})
test('build a real local Makefile after explicit approval and identify produced artifact', async (t) => {
  const { outside, project, locations, call, turn, sent, trace } = env(t)
  try {
    locate('make', outside)
    locate('gcc', outside)
  } catch {
    return t.skip('make / gcc unavailable')
  }
  writeFileSync(join(outside, 'test.c'), 'int forty_two(void){return 42;}')
  writeFileSync(join(outside, 'Makefile'), 'all:\n\tgcc -c test.c -o forty_two.o\n')
  const a = { path: '@documents/Makefile', operation: 'build', program: '', target: 'all' }
  const approval = await call('project_build', a, null)
  assert.equal(approval.cwd, outside)
  assert(!existsSync(join(outside, 'forty_two.o')))
  assert.throws(() => buildPlan(locations, { ...a, target: 'flash' }))
  await turn.answer({ id: approval.id, ok: true })
  const result = JSON.parse(sent.at(-1).text)
  assert.equal(result.status, 'completed', result.output)
  assert.equal(result.artifacts[0]?.path, '@documents/forty_two.o')
  assert(result.artifacts[0].bytes > 20)
  assert(!existsSync(join(project, 'forty_two.o')))
  assert(trace.some((x) => x.type === 'localOutputs'))
})

test('duplicate detection and batch previews handle conflicts, stale files and cancellation before mutation', async (t) => {
  const { outside, call, json, turn, sent, project } = env(t)
  for (const name of ['alpha', 'beta', 'zeta'])
    writeFileSync(join(outside, name + '.txt'), name === 'zeta' ? 'change' : 'retain')
  const files = ['alpha', 'beta', 'zeta'].map((name) => ({
    path: '@documents/' + name + '.txt',
    to: '@project/' + name + '.txt',
  }))
  const compare = await json('compare_files', { paths: files.map((x) => x.path) })
  assert.equal(compare.duplicateBytes, 6)
  assert.equal(compare.duplicates.length, 1)
  assert.deepEqual(
    compare.duplicates[0].paths,
    files.slice(0, 2).map((x) => x.path),
  )
  await call(
    'organize_files',
    { operation: 'move', files: [files[0], { ...files[1], to: files[0].to }] },
    false,
  )
  const request = { operation: 'move', files, reason: 'QA' }
  const denied = await call('organize_files', request, null)
  assert(denied.command.includes('beta.txt'))
  await turn.answer({ id: denied.id, ok: false })
  assert(!existsSync(join(project, 'alpha.txt')))
  const stale = await call('organize_files', request, null)
  writeFileSync(join(outside, 'zeta.txt'), 'changed')
  await turn.answer({ id: stale.id, ok: true })
  assert.equal(sent.at(-1).ok, false)
  assert(!existsSync(join(project, 'alpha.txt')))
  assert(existsSync(join(outside, 'alpha.txt')))
  const now = await call('organize_files', request, null)
  await turn.answer({ id: now.id, ok: true })
  const result = JSON.parse(sent.at(-1).text)
  assert.equal(result.status, 'completed')
  assert.equal(result.completed.length, 3)
  assert.equal(readFileSync(join(project, 'zeta.txt'), 'utf8'), 'changed')
  assert(!existsSync(join(outside, 'alpha.txt')))
})

test('runtime listing distinguishes stopped distributions from active tasks and ignores remote engines', () => {
  const list = parseWslRows(
    Buffer.from(
      '  NAME       STATE       VERSION\r\n* Ubuntu QA  Stopped     2\r\n  LinuxQA    正在运行      1\r\n',
      'utf16le',
    ),
  )
  assert.equal(list.length, 2)
  assert.equal(list[0].name, 'Ubuntu QA')
  assert.match(list[0].source, /默认/)
  assert.equal(list[1].Status, '正在运行')
  for (const value of [
    'ssh://remote',
    'tcp://127.0.0.1:2375',
    'npipe:////./pipe/unknown',
    'unix:///tmp/docker.sock',
  ])
    assert(!localDockerEndpoint(value))
  assert(
    localDockerEndpoint(
      process.platform === 'win32' ? 'npipe:////./pipe/docker_engine' : 'unix:///var/run/docker.sock',
    ),
  )
})
test('SQLite reads an isolated copy, filters columns and requires approval for samples', async (t) => {
  const { outside, turn, call, json, sent } = env(t)
  const file = join(outside, '入库检查.sqlite3')
  const db = new DatabaseSync(file)
  db.exec(
    "create table items(id integer primary key, name text, password text);insert into items values(1,'芒果','notForModel');create view untrusted as select * from items;create table tokens(value text)",
  )
  db.close()
  const before = readFileSync(file)
  const args = { operation: 'tables', path: '@documents/入库检查.sqlite3', table: '', offset: 0 }
  const { spawnSync } = await import('node:child_process')
  const usable = ['python3', 'python'].some((n) => {
    try {
      return (
        spawnSync(
          locate(n, outside),
          ['-I', '-S', '-c', 'import sqlite3;assert hasattr(sqlite3.Connection,"deserialize")'],
          { windowsHide: true, timeout: 6000 },
        ).status === 0
      )
    } catch {
      return false
    }
  })
  if (!usable) {
    t.skip('Requires a local Python with SQLite deserialize support')
    return
  }
  const list = await json('inspect_sqlite', args)
  assert.equal(list.readOnly, true)
  assert.deepEqual(list.tables, ['items'])
  const columns = await json('inspect_sqlite', { ...args, operation: 'columns', table: 'items' })
  assert.deepEqual(
    columns.columns.map((x) => x.name),
    ['id', 'name'],
  )
  const sample = { ...args, operation: 'sample', table: 'items' }
  const first = await call('inspect_sqlite', sample, null)
  assert(first.command.includes('items'))
  await turn.answer({ id: first.id, ok: false })
  assert(!sent.at(-1).ok)
  const next = await call('inspect_sqlite', sample, null)
  await turn.answer({ id: next.id, ok: true })
  assert(sent.at(-1).ok)
  assert.deepEqual(JSON.parse(sent.at(-1).text).rows, [[1, '芒果']])
  assert(!JSON.stringify(sent).includes('notForModel'))
  await call(
    'inspect_sqlite',
    { ...sample, operation: 'columns', table: 'items"; DROP TABLE items; --' },
    false,
  )
  await call('inspect_sqlite', { ...sample, operation: 'update' }, false)
  const inconsistent = await call('inspect_sqlite', sample, null)
  writeFileSync(file + '-wal', 'active')
  await turn.answer({ id: inconsistent.id, ok: true })
  assert(!sent.at(-1).ok)
  await call('inspect_sqlite', args, false)
  assert.deepEqual(readFileSync(file), before)
})

test('local Office exports are editable packages with escaped text and verified non-overwrite', async (t) => {
  const { outside, call, json } = env(t)
  const rows = [
    ['名称', '数量', '编号'],
    ['甲 & <乙>', '2.5', '0012'],
    ['=1+1', '3', '0001'],
  ]
  const args = {
    path: '@documents/报告.docx',
    title: '报告 ＆ QA',
    paragraphs: ['# 汇总', '两行\n正文 & <文字>'],
    rows,
  }
  const word = await json('create_office', args)
  assert.equal(word.packageVerified, true)
  assert.equal(word.openedInOffice, false)
  const original = readFileSync(join(outside, '报告.docx'))
  const parts = unzipSync(original)
  assert.match(strFromU8(parts['word/document.xml']), /正文 &amp; &lt;文字&gt;/)
  await call('create_office', { ...args, title: '替换' }, false)
  assert.deepEqual(readFileSync(join(outside, '报告.docx')), original)
  const xls = { ...args, path: '@documents/汇总.xlsx', paragraphs: [] }
  await call('create_office', { ...xls, title: 'forbidden/name' }, false)
  await call('create_office', { ...xls, rows: [['x'], ['A', 'B']] }, false)
  await call('create_office', { ...xls, rows: [[{}]] }, false)
  await call('create_office', { ...xls, path: '@documents/unsafe.xlsm' }, false)
  const book = await json('create_office', xls)
  assert.equal(book.columns, 3)
  const sheet = strFromU8(
    unzipSync(readFileSync(join(outside, '汇总.xlsx')))['xl/worksheets/sheet1.xml'],
  )
  assert.match(sheet, /<v>2.5<\/v>/)
  assert.match(sheet, />0012</)
  assert.match(sheet, />=1\+1</)
  assert(!sheet.includes('<f>'))
})

test('Git review shows current branch and rejects stale approval before staging', async (t) => {
  const { outside, turn, call, sent } = env(t)
  let file
  try {
    file = locate('git', outside)
  } catch {
    t.skip('Git not installed')
    return
  }
  const git = (...args) =>
    execFileSync(file, args, { windowsHide: true, cwd: outside, encoding: 'utf8' }).trim()
  git('init', '-q', '-b', 'fixture')
  writeFileSync(join(outside, 'one.txt'), 'one')
  const req = {
    cwd: '@documents',
    program: 'git',
    args: ['add', 'one.txt'],
    background: false,
    interactive: false,
  }
  const first = await call('run_local', req, null)
  assert.match(first.command, /fixture/)
  assert.match(first.command, /one\.txt/)
  writeFileSync(join(outside, 'two.txt'), 'two')
  await turn.answer({ id: first.id, ok: true })
  assert(!sent.at(-1).ok)
  assert(!git('ls-files'))
  const fresh = await call('run_local', req, null)
  await turn.answer({ id: fresh.id, ok: true })
  assert(sent.at(-1).ok, sent.at(-1).text)
  assert.equal(git('ls-files'), 'one.txt')
  const result = JSON.parse(sent.at(-1).text)
  assert.equal(result.exitCode, 0)
  assert.match(result.gitCheck.after, /fixture/)
  assert.equal(result.gitCheck.remoteVerified, false)
})
