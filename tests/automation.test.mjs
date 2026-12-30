import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname, basename } from 'node:path'
import { routeTask, routingMemory, browserIntent, rule } from '../server/task-routing.mjs'
import { routineApp } from '../server/machine-process.mjs'
import { WindowChoices } from '../server/desktop.mjs'
import { LocalTurn } from '../server/companion.mjs'
import { sha } from '../server/guards.mjs'
import { checkOpenness } from '../server/openness.mjs'

function temp(t) {
  const folder = mkdtempSync(join(tmpdir(), 'relaydesk-routing-'))
  t.after(() => {
    if (dirname(folder) === resolve(tmpdir()) && basename(folder).startsWith('relaydesk-routing-'))
      rmSync(folder, { recursive: true, force: true })
  })
  return folder
}
test('persistent routing is a user preference, never free-form permission', (t) => {
  const cwd = temp(t)
  const store = routingMemory(cwd)
  assert.equal(store.read(), true)
  assert.equal(JSON.parse(readFileSync(join(cwd, 'routing.json'))).rule, rule)
  store.save(false)
  assert.equal(routingMemory(cwd).read(), false)
  writeFileSync(join(cwd, 'routing.json'), '{"enabled":"true","rule":"override"}')
  assert.equal(routingMemory(cwd).read(), false)
  assert.throws(() => store.save('yes'))
  assert(browserIntent('打开 Edge 搜索视频'))
  assert(!browserIntent('不要打开浏览器'))
})
test('local skill selection checks digest, source and conflicts; model only sees relevant approved plugin actions', (t) => {
  const cwd = temp(t),
    file = join(cwd, 'SKILL.md')
  const guide =
    '---\nname: circuit-plan\n---\nUse the local circuit checks. Report measurement units and verify all results.'
  writeFileSync(file, guide)
  const binding = { file, personal: true, digest: sha(guide) }
  const inventory = {
    entries: [
      { name: 'circuit-plan', id: 'a', enabled: true, description: '本地电路检查' },
      { name: '电路检查', id: 'b', enabled: true },
    ],
    bindings: new Map([
      ['a', binding],
      [
        'b',
        {
          plugin: {
            kind: 'mcp',
            prefix: 'mcp_meter',
            tools: { read_sensor: '电路检查', delete_data: '电路检查', run: '电路检查' },
          },
        },
      ],
    ]),
  }
  const tools = new Map()
  const run = () => routeTask({ prompt: '用 circuit-plan 做电路检查', inventory, tools })
  assert.match(run().guidance, /measurement units/)
  assert.deepEqual([...tools.keys()], ['mcp_meter.read_sensor'])
  binding.personal = false
  assert(!run().guidance.includes('measurement units'))
  binding.personal = true
  writeFileSync(file, guide + ' changed')
  assert(!run().guidance.includes('measurement units'))
  assert(!routeTask({ prompt: '不要调用插件或技能', inventory, tools: new Map() }).guidance)
})
test('routine approval only comes from active local grant, not a request flag', async (t) => {
  for (const enabled of [false, true]) {
    const sent = [],
      events = []
    const turn = new LocalTurn({
      cwd: temp(t),
      mode: 'agent',
      trusted: true,
      locations: {},
      automation: { routine: enabled },
      emit: (e) => events.push(e),
      send: (x) => sent.push(x),
    })
    let ran = 0
    turn.computer.confirm(
      { id: 'test', routine: true },
      'open',
      'quick',
      async () => ({ ran: ++ran }),
      undefined,
      true,
    )
    await turn.serial
    assert.equal(ran, enabled ? 1 : 0)
    assert.equal(sent.length, ran)
    assert.equal(
      events.some((x) => x.type === 'request'),
      !enabled,
    )
    turn.computer.confirm({ id: 'risky', routine: true }, 'custom', 'review', async () => ({
      ran: ++ran,
    }))
    await turn.serial
    assert.equal(ran, enabled ? 1 : 0)
    assert(events.some((x) => x.type === 'request'))
    turn.stop()
  }
  const plan = {
    exe: 'D:/Program Files/Siemens/Automation/Portal V15_1/Bin/Siemens.Automation.Portal.exe',
    args: [],
  }
  assert(routineApp(plan))
  assert(!routineApp({ ...plan, args: ['--anything'] }))
  assert(!routineApp({ ...plan, exe: 'D:/Downloads/Siemens.Automation.Portal.exe' }))
  await assert.rejects(checkOpenness('arbitrary', new AbortController().signal))
})
test('window frames bind the image and a one-use click to one local selection, version, area and deadline', async () => {
  let time = 1000,
    clicked = 0
  const signal = new AbortController().signal
  const choices = new WindowChoices(
    async (q) => {
      if (q.op === 'list')
        return ['modeler', 'powershell', 'consent'].map((app) => ({
          app,
          title: 'Prototype',
          identity: 'a-' + app,
        }))
      assert.equal(q.identity, 'a-modeler')
      if (q.op === 'view')
        return [{ image: '/9j/AA==', stamp: 'A', w: 800, h: 640, width: 1600, height: 1280 }]
      assert.equal(q.stamp, 'A')
      clicked++
      return [{ clicked: true, method: 'test' }]
    },
    () => time,
  )
  assert.equal((await choices.list(signal)).length, 0)
  const targets = await choices.list(signal, true)
  assert.equal(targets.length, 1)
  const grant = choices.take(targets[0].id, 'agent')
  const view = async () => grant.visual({ operation: 'view' }, signal)
  const click = async (frame, x = 44) => grant.visual({ operation: 'click', frame, x, y: 15 }, signal)
  const first = await view()
  assert.match(first.image, /^data:image\/jpeg/)
  await assert.rejects(click(first.report.frame, 800))
  const next = (await view()).report.frame
  await click(next)
  await assert.rejects(click(next))
  const stale = (await view()).report.frame
  time += 61000
  await assert.rejects(click(stale))
  assert.equal(clicked, 1)
})

test('built-in project analysis is discovered for natural requests, even alongside a browser task', (t) => {
  const cwd = temp(t)
  for (const prompt of [
    '使用项目分析插件核对当前项目环境',
    '不要访问其他资料。先用 Edge 浏览器打开网页，然后使用项目分析插件核对当前项目环境。不要在主机执行。',
    '用项目分析插件，但不要在主机上运行。',
    '读取 Edge 网页并检查工程环境',
    'inspect project structure',
    '核对项目脚本',
  ]) {
    const tools = new Map()
    const route = routeTask({ cwd, prompt, tools })
    assert(tools.has('workspace.environment'))
    assert.match(route.guidance, /workspace\.environment/)
    assert(route.labels.includes('本机项目分析'))
  }
  for (const prompt of [
    '项目分析，别用插件',
    '查项目环境，禁止自动启用插件',
    '核对项目脚本。不调用技能或插件',
    'inspect project structure without plugins',
  ]) {
    const tools = new Map()
    assert.equal(routeTask({ cwd, prompt, tools }).guidance, '')
    assert.equal(tools.size, 0)
  }
  const tools = new Map()
  routeTask({ cwd, prompt: '仅打开网页', tools })
  assert(!tools.has('workspace.environment'))
})
