import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { ImageRpc, samplePng } from './image-fixture.mjs'
import { TurnRunner } from '../server/tasks.mjs'
import { imageOptions } from '../server/image-job.mjs'
import { ImageWriter } from '../server/device-image.mjs'
import { imageIntent } from '../shared/image-intent.mjs'

const task = {
  chat: 'art',
  prompt: '请生成一张图片',
  image: true,
  mode: 'agent',
  skill: 'PRIVATE_GUIDE',
  memory: 'PRIVATE_MEMORY',
  project: true,
}
function create(t, ack = true) {
  const root = new ImageRpc()
  const events = []
  const job = new TurnRunner({
    rpc: root,
    web: true,
    identity: root.account.identity,
    emit: (m) => {
      events.push(m)
      if (m.type === 'imageChunk' && ack) job.run.image.acknowledge({ id: m.id, run: m.run, ok: true })
    },
  })
  t.after(() => job.dispose())
  return { job, root, events, up: root.renderer }
}
async function until(f) {
  for (let i = 0; i < 200; i++) {
    if (f()) return
    await delay(10)
  }
  throw Error('timed out waiting for test event')
}

test('ImageGen router distinguishes direct drawing requests from tooling and ordinary programming', () => {
  for (const s of [
    '请你用imagegen生成一张图片给我',
    '生成图片',
    '随便快速生成一张给我',
    '用 ImageGen 画一只猫',
    '生成一张科技风海报',
    '/image 画花',
    'Create an image of a boat',
  ])
    assert(imageIntent(s), s)
  for (const s of [
    '请帮忙写一个图片生成器',
    '不需要接入 imagegen API',
    '用 python 写个脚本生成图片',
    '为什么没有 ImageGen',
    'SVG 画一张图片',
    '画一张表格',
    '写网页，生成图片预览',
    '如何生成一张照片',
  ])
    assert(!imageIntent(s), s)
})
test('ImageGen admits only a dedicated empty environment and returns byte-identical PNG frames, no host details', async (t) => {
  const { job, root, up, events } = create(t)
  const done = job.start(task)
  await until(() => up.input)
  const init = up.calls.find((x) => x.method === 'thread/start').params
  assert.deepEqual(init.environments, [])
  assert.deepEqual(init.runtimeWorkspaceRoots, [])
  assert.equal(init.approvalPolicy, 'never')
  assert.equal(init.sandbox, 'read-only')
  assert(init.ephemeral)
  assert.equal(init.useSearchMcp, false)
  assert.equal(root.calls.length, 0)
  assert(!JSON.stringify(up.input).includes('PRIVATE'))
  const picture = samplePng()
  up.paint(picture)
  await done
  const frames = events.filter((e) => e.type === 'imageChunk')
  assert(frames.length >= 2)
  assert(frames.every((v, i) => v.total === frames.length && v.part === i && v.data.length <= 1048576))
  assert.equal(new Set(frames.map((x) => x.id)).size, frames.length)
  assert(Buffer.from(frames.map((x) => x.data).join(''), 'base64').equals(picture))
  assert(!/PRIVATE|UNSHARED/.test(JSON.stringify(events)))
  assert.equal(events.at(-1).tokens, 256)
  assert.equal(events.at(-1).status, 'completed')
  assert.equal(up.listenerCount('event'), 0)
})
test('ImageGen rejects missing capabilities, a changed account or active environment before the prompt leaves', async (t) => {
  assert(imageOptions({ mcp_servers: { sample: {} } }).includes('mcp_servers.sample.enabled=false'))
  assert.throws(() => imageOptions({ mcp_servers: { 'not.a.key': {} } }))
  for (const change of [
    ({ root }) => {
      root.models[0].imageGeneration = false
    },
    ({ up }) => {
      up.account.identity = 'other'
    },
    ({ up }) => {
      up.config.features.shell_tool = true
    },
    ({ up }) => {
      up.config.web_search = 'live'
    },
    ({ up }) => {
      up.config.mcp_servers = { other: { enabled: true } }
    },
    ({ up }) => {
      up.servers = [{ tools: { shell: {} } }]
    },
  ]) {
    const ctx = create(t)
    change(ctx)
    await ctx.job.start(task)
    assert(!ctx.up.input)
    assert.equal(ctx.events.at(-1).status, 'failed')
  }
})
test('ImageGen never substitutes text, an SVG or an arbitrary tool request for a real PNG', async (t) => {
  for (const mode of ['invalid', 'tool', 'none']) {
    const { job, up, events } = create(t)
    const done = job.start(task)
    await until(() => up.input)
    if (mode === 'invalid') up.paint(Buffer.from('<svg>'))
    if (mode === 'none') up.event('turn/completed', { turn: { id: 'image', status: 'completed' } })
    if (mode === 'tool') up.event('item/tool/call', { tool: 'read_file' }, 52)
    await done
    assert.equal(events.at(-1).status, 'failed')
    assert(!events.some((m) => ['request', 'message', 'imageChunk'].includes(m.type)))
  }
})
test('ImageGen checks the live run and random chunk id, pauses on lost acknowledgement and honours cancellation', async (t) => {
  const { job, up, events } = create(t, false)
  const done = job.start(task)
  await until(() => up.input)
  up.paint()
  await until(() => events.at(-1).type === 'imageChunk')
  const first = events.at(-1)
  job.run.image.acknowledge({ ...first, run: 'wrong', ok: true })
  job.run.image.acknowledge({ ...first, id: 'wrong', ok: true })
  await delay(20)
  assert.equal(events.at(-1), first)
  job.run.image.acknowledge({ ...first, ok: true })
  await until(() => events.at(-1).part === 1)
  job.run.image.acknowledge({ ...first, ok: true })
  await job.stop()
  await done
  assert.equal(events.at(-1).status, 'interrupted')
  assert.equal(events.filter((e) => e.type === 'done').length, 1)
  const b = create(t)
  const running = b.job.start(task)
  await until(() => b.up.input)
  await b.job.stop()
  await running
  assert(b.up.cancelled)
  assert.equal(b.events.at(-1).status, 'interrupted')
})
test('ImageGen only accepts two independent inactive checks for a missing final notification', async (t) => {
  for (const withPicture of [false, true]) {
    const { job, up, events } = create(t)
    const done = job.start(task)
    await until(() => up.input)
    if (withPicture) up.paint(undefined, false)
    const image = job.run.image
    image.changed = Date.now() - 40000
    up.state = 'idle'
    await job.progress(job.run.id)
    assert(image.inactive)
    image.checked -= 9000
    image.inactive -= 9000
    await job.progress(job.run.id)
    await done
    assert.equal(events.at(-1).status, withPicture ? 'completed' : 'failed')
  }
})
test('Desktop image saves require the exact grant, reject traversals and do not overwrite existing files', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rd-picture-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const events = []
  const s = {
    alive: true,
    linked: true,
    queued: { image: true, active: true },
    cwd: dir,
    trusted: dir,
    emit: (m) => events.push(m),
  }
  const writer = new ImageWriter(s)
  const png = samplePng()
  const data = png.toString('base64')
  const name = 'ImageGen-2026-12-27-12345678-a.png'
  const frame = {
    id: randomUUID(),
    part: 0,
    total: 2,
    auto: true,
    scope: dir,
    name,
    data: data.slice(0, 1048576),
  }
  const last = { ...frame, part: 1, data: data.slice(1048576) }
  for (const patch of [
    { scope: tmpdir() },
    { name: '../escape.png' },
    { name: 'cmd.exe' },
    { part: 1 },
    { total: 50 },
  ]) {
    await writer.part({ ...frame, ...patch })
    assert(events.at(-1).error)
  }
  await writer.part(frame)
  s.trusted = undefined
  await writer.part(last)
  assert(events.at(-1).error)
  assert.equal(readdirSync(dir).length, 0)
  s.trusted = dir
  await writer.part(frame)
  await writer.part(last)
  assert(!events.at(-1).error)
  assert(readFileSync(join(dir, name)).equals(png))
  await writer.part(frame)
  await writer.part(last)
  assert.match(events.at(-1).error, /未覆盖/)
})
