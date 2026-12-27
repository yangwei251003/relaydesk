import test from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { WindowChoices, openProjectApp } from '../server/desktop.mjs'
import { selectPlugins, pluginRequest, runPlugin } from '../server/device-plugins.mjs'
import { LocalTurn } from '../server/companion.mjs'

const root = resolve('tests')
const okSignal = new AbortController().signal
function fixture() {
  let now = 9000
  const actions = []
  const bridge = async (q) => {
    actions.push(q)
    if (q.op === 'list')
      return [
        { identity: 'id-a', app: 'notepad', title: 'Local QA project window' },
        { identity: 'id-b', app: 'notepad', title: '登录需要密码' },
        { identity: 'id-c', app: 'unlisted', title: 'Other program' },
      ]
    if (q.op === 'inspect')
      return [
        {
          identity: 'private-element-id',
          role: 'Button',
          label: 'Verify result',
          actions: ['invoke', 'other'],
          password: false,
          visible: true,
        },
        {
          identity: 'protected',
          role: 'Edit',
          label: 'Protected field',
          actions: ['setValue'],
          password: true,
          visible: true,
        },
        {
          identity: 'offscreen',
          role: 'Text',
          label: 'Private tab',
          actions: [],
          password: false,
          visible: false,
        },
        {
          identity: 'payment',
          role: 'Button',
          label: '付款',
          actions: ['invoke'],
          password: false,
          visible: true,
        },
        {
          identity: 'empty',
          role: 'Edit',
          label: 'Summary',
          actions: ['setValue'],
          password: false,
          visible: true,
        },
        {
          identity: 'text',
          role: 'Text',
          label: 'api_key=example-qa-only',
          actions: [],
          password: false,
          visible: true,
        },
      ]
    return []
  }
  const picker = new WindowChoices(bridge, () => now)
  return {
    picker,
    actions,
    advance: (n) => {
      now += n
    },
  }
}

async function withGrant() {
  const f = fixture()
  const [item] = await f.picker.list()
  const scope = f.picker.take(item.id, 'agent')
  const sel = selectPlugins([], new Map(), 'agent', scope)
  const proposal = (name, args = {}) =>
    pluginRequest({ action: 'window.' + name, arguments_json: JSON.stringify(args) }, sel.tools, root)
  const run = (job) => runPlugin(job, okSignal)
  return { ...f, ...sel, scope, proposal, run }
}

test('only visible supported windows can be selected and their titles remain local', async () => {
  const f = fixture()
  const list = await f.picker.list()
  assert.equal(list.length, 1)
  assert.equal(list[0].program, 'notepad')
  assert(!JSON.stringify(list).includes('id-a'))
  assert.throws(() => f.picker.take(list[0].id, 'ask'))
  const grant = f.picker.take(list[0].id, 'agent')
  assert.throws(() => f.picker.take(list[0].id, 'agent'))
  assert.throws(() => selectPlugins([], new Map(), 'review', grant))
  const selected = selectPlugins([], new Map(), 'agent', grant)
  assert(!selected.guidance.includes('Local QA project window'))
  assert(!selected.guidance.includes('id-a'))
  assert(selected.guidance.includes('window.inspect') && selected.guidance.includes('window.act'))
  assert.equal(selectPlugins([], new Map(), 'agent').tools.size, 0)
})

test('window access is one turn, bound to a fresh on-device choice and expires', async () => {
  const f = fixture()
  let [pick] = await f.picker.list()
  await f.picker.list()
  assert.throws(() => f.picker.take(pick.id, 'agent'))
  ;[pick] = await f.picker.list()
  f.advance(300001)
  assert.throws(() => f.picker.take(pick.id, 'agent'))
  ;[pick] = await f.picker.list()
  f.picker.clear()
  assert.throws(() => f.picker.take(pick.id, 'agent'))
  const { proposal, advance, run } = await withGrant()
  const pending = proposal('inspect')
  advance(900001)
  await assert.rejects(() => run(pending), /到期/)
})

test('UI control inspection excludes passwords, invisible elements, restricted actions and local identifiers', async () => {
  const { proposal, run, actions } = await withGrant()
  assert.throws(() => proposal('inspect', { window: 'other' }))
  assert.throws(() => proposal('act', { control: 'made-up', operation: 'invoke' }))
  assert.throws(() => proposal('terminal', { command: 'anything' }))
  assert.equal(actions.length, 1)
  const result = await run(proposal('inspect'))
  assert(
    !/private-element-id|Protected field|Private tab|付款|example-qa-only|Local QA project window/.test(
      result,
    ),
  )
  const view = JSON.parse(result)
  assert.equal(view.controls.length, 3)
  assert.deepEqual(view.controls[0].actions, ['invoke'])
  assert.equal(actions.length, 2)
})

test('a control may be approved once and must still belong to the current view', async () => {
  const { proposal, run, actions, advance } = await withGrant()
  const inspect = async () => JSON.parse(await run(proposal('inspect'))).controls
  const [button, field] = await inspect()
  assert.throws(() => proposal('act', { control: button.control, operation: 'toggle' }))
  assert.throws(() =>
    proposal('act', { control: button.control, operation: 'invoke', window: 'outside' }),
  )
  assert.throws(() =>
    proposal('act', { control: field.control, operation: 'setValue', value: 'test\nextra' }),
  )
  const click = proposal('act', { control: button.control, operation: 'invoke' })
  const write = proposal('act', { control: field.control, operation: 'setValue', value: 'Local QA' })
  assert(click.display.includes('Verify result') && write.display.includes('Local QA'))
  await run(click)
  assert.equal(actions.at(-1).control, 'private-element-id')
  await assert.rejects(() => run(write))
  await assert.rejects(() => run(click))
  const fresh = await inspect()
  const late = proposal('act', { control: fresh[0].control, operation: 'invoke' })
  advance(120001)
  await assert.rejects(() => run(late))
  assert.equal(actions.filter((q) => q.op === 'act').length, 1)
})

test('a remote tool request cannot invoke a local window without explicit approval, or after stop', async () => {
  const { tools, actions } = await withGrant()
  const sent = [],
    events = []
  const turn = new LocalTurn({
    cwd: root,
    mode: 'agent',
    tools,
    emit: (x) => events.push(x),
    send: (x) => sent.push(x),
  })
  await turn.receive({ type: 'started', trace: turn.trace })
  const call = (id) =>
    turn.receive({
      type: 'request',
      id,
      trace: turn.trace,
      kind: 'file',
      tool: 'call_device_plugin',
      args: { action: 'window.inspect', arguments_json: '{}' },
    })
  await call('first')
  assert.equal(actions.length, 1)
  assert.equal(events.at(-1).kind, 'approval')
  await assert.rejects(() => turn.answer({ id: 'first', ok: true }))
  await turn.answer({ id: events.at(-1).id, ok: false })
  assert.equal(actions.length, 1)
  assert.equal(sent.at(-1).ok, false)
  await call('second')
  const allow = events.at(-1).id
  await turn.answer({ id: allow, ok: true })
  assert.equal(actions.length, 2)
  assert.equal(sent.at(-1).ok, true)
  assert(!JSON.stringify(events).includes('Verify result'))
  await assert.rejects(() => turn.answer({ id: allow, ok: true }))
  await call('third')
  const late = events.at(-1).id
  turn.stop()
  await assert.rejects(() => turn.answer({ id: late, ok: true }))
  assert.equal(actions.length, 2)
})

test('only predefined local launch buttons are accepted, with no caller-supplied shell or arguments', () => {
  assert.throws(() => openProjectApp(root, 'cmd'))
  assert.throws(() => openProjectApp(root, { app: 'terminal', args: ['unrequested'] }))
  assert.throws(() => openProjectApp(root, 'notepad.exe'))
})
