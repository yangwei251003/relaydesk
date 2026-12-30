// Windows-only UI Automation regression. A non-activating, transparent test
// window provides all controls. No mouse/keyboard input, personal windows,
// real accounts, invitations or network services are needed outside loopback.
import { spawn, execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname, basename } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { startHost } from '../server/host.mjs'
import { WindowChoices, runWindowBridge } from '../server/desktop.mjs'
import { makeLink } from '../shared/relay.mjs'
import { FakeRpc, loopbackPorts } from './fixture.mjs'

assert.equal(process.platform, 'win32', 'Windows and .NET Framework 4.x required')
const root = mkdtempSync(join(tmpdir(), 'relaydesk-window-'))
const exe = join(root, 'RelaydeskWindowFixture.exe')
const app = 'relaydeskwindowfixture'
const title = 'Controls QA · 本机控件测试 ' + randomUUID().slice(0, 6)
const project = join(root, 'workspace')
const btn = (page, name) => page.getByRole('button', { name, exact: true })
async function wait(f, ms = 45000) {
  const until = Date.now() + ms
  do {
    if (await f()) return
    await delay(100)
  } while (Date.now() < until)
  throw Error('Timed out waiting for test state')
}
class Model extends FakeRpc {
  replies = []
  count = 0
  send(m) {
    this.replies.push(m)
  }
  ask(action, parameters = {}) {
    this.emit('event', {
      id: ++this.count,
      method: 'item/tool/call',
      params: {
        threadId: 'test',
        turnId: 'run',
        tool: 'call_device_plugin',
        arguments: { action: 'window.' + action, arguments_json: JSON.stringify(parameters) },
      },
    })
  }
  complete() {
    this.emit('event', {
      method: 'turn/completed',
      params: { threadId: 'test', turn: { id: 'run', status: 'completed' } },
    })
  }
}
let fixture, owner, device, browser
try {
  mkdirSync(project)
  execFileSync(
    join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),
    [
      '/nologo',
      '/target:winexe',
      '/out:' + exe,
      '/reference:System.Drawing.dll',
      '/reference:System.Windows.Forms.dll',
      resolve('tests/windows/WindowFixture.cs'),
    ],
    { windowsHide: true, timeout: 20000 },
  )
  const [port, gatewayPort, clientPort] = await loopbackPorts(3)
  const base = { dist: resolve('dist'), gatewayPort, clientPort }
  owner = await startHost({
    ...base,
    port,
    owner: true,
    admin: true,
    dir: join(root, 'owner'),
    newRpc: () => new Model(),
  })
  device = await startHost({
    ...base,
    port: clientPort,
    owner: false,
    dir: join(root, 'client'),
    newRpc: () => {
      throw Error('target must not launch Codex')
    },
  })
  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_PATH || undefined,
  })
  const page = async (url) => {
    const p = await browser.newPage({ viewport: { width: 1400, height: 890 }, locale: 'zh-CN' })
    p.setDefaultTimeout(45000)
    await p.goto(url)
    await p.locator('main').waitFor()
    return p
  }
  const admin = await page(owner.url)
  const client = await page(device.url)
  const { code } = owner.hub.db.issue(1)
  await client.getByPlaceholder(/在主机的/).fill(makeLink(owner.hub.endpoint, code))
  await client.getByLabel('设备名称').fill('Windows 测试')
  await btn(client.getByRole('dialog'), '连接主机').click()
  const check = await client.locator('.check-code').textContent()
  assert(check === (await admin.locator('.digits').textContent()))
  await btn(admin, '确认是我的设备').click()
  await client.locator('.check-code').waitFor({ state: 'hidden' })
  await btn(client, '打开本机项目').click()
  await client.getByPlaceholder(/粘贴已有项目/).fill(project)
  await btn(client, '打开目录').click()
  await client.getByRole('dialog').waitFor({ state: 'hidden' })
  const session = [...device.sessions][0]
  // Only the generated QA application is visible to the test connector.
  session.windows = new WindowChoices(
    async (request, signal) => {
      const start = Date.now()
      const result = await runWindowBridge(request, signal)
      if (request.op === 'list')
        console.log('Window enumeration', result.length, 'in', Date.now() - start, 'ms')
      return result
    },
    Date.now,
    [app],
  )
  const launching = Date.now()
  fixture = spawn(exe, [title], { stdio: 'ignore', windowsHide: true, cwd: root })
  await wait(() => {
    if (fixture.exitCode !== null) throw Error('Test window closed before ready: ' + fixture.exitCode)
    return existsSync(join(root, 'fixture-ready'))
  }, 60000)
  console.log('Fixture ready after', Date.now() - launching, 'ms')
  await btn(client, '添加附件或技能').click()
  assert(await btn(client, '打开项目终端').isVisible())
  assert(await btn(client, '在资源管理器中打开').isVisible())
  await btn(client, '操作本机窗口').click()
  const choice = client.getByRole('button', { name: /Controls QA/ })
  await choice
    .first()
    .waitFor()
    .catch(async (e) => {
      console.log(
        'Window enumeration not ready',
        await client.locator('.window-empty, .warning').allTextContents(),
      )
      throw e
    })
  const match = client.locator('.window-list button').filter({ hasText: title })
  assert.equal(await match.count(), 1)
  if (process.env.RELAYDESK_SHOTS) {
    mkdirSync(process.env.RELAYDESK_SHOTS, { recursive: true })
    await client
      .getByRole('dialog')
      .screenshot({ path: join(process.env.RELAYDESK_SHOTS, 'window-selector.png') })
  }
  await client.getByRole('button', { name: '预览窗口截图 ' + app }).click()
  await client.getByText(/所选窗口含密码控件/).waitFor()
  assert.equal(await client.locator('.window-preview img').count(), 0)
  await match.click()
  await btn(client, '移除本机窗口').waitFor()
  await client.getByLabel('任务描述').fill('使用测试应用核验计算结果')
  await btn(client, '发送任务').click()
  const peer = () => [...owner.hub.peers.values()][0]
  await wait(() => peer()?.runner?.rpc?.calls.some((x) => x.method === 'turn/start'))
  const rpc = peer().runner.rpc
  assert(!JSON.stringify(rpc.calls).includes(title))
  assert(!JSON.stringify(owner.hub.snapshot()).includes(title))
  assert(!JSON.stringify(rpc.calls).includes(project))
  const request = async (action, args, match, approve = true) => {
    const n = rpc.replies.length
    rpc.ask(action, args)
    await btn(client, '允许一次').waitFor()
    const preview = await client.locator('.approval .text-preview').textContent()
    assert(preview.includes(title) && preview.includes(match))
    assert.equal(rpc.replies.length, n)
    if (approve && action === 'act' && process.env.RELAYDESK_SHOTS && args.operation === 'invoke')
      await client
        .getByRole('dialog')
        .screenshot({ path: join(process.env.RELAYDESK_SHOTS, 'window-approval.png') })
    await btn(client, approve ? '允许一次' : '拒绝').click()
    await wait(() => rpc.replies.length > n)
    const reply = rpc.replies[n].result
    assert.equal(
      reply.success,
      approve,
      approve ? reply.contentItems[0].text.slice(0, 160) : 'must decline',
    )
    return reply.contentItems[0].text
  }
  const scan = async (expected, mayRefresh = true) => {
    const text = await request('inspect', {}, '读取当前可见控件')
    assert(!text.includes('Protected edit') && !text.includes('never emit') && !text.includes(title))
    const controls = JSON.parse(text).controls
    console.log('Readback', controls.map((x) => x.role + ' ' + x.label).join(' | '))
    if (expected && !controls.some((x) => x.label === expected) && mayRefresh) {
      await delay(240)
      return scan(expected, false)
    }
    return controls
  }
  const control = (rows, label) => rows.find((x) => x.label === label).control
  await request('inspect', {}, '读取当前可见控件', false)
  let rows = await scan()
  const click = { operation: 'invoke', control: control(rows, 'Add 17 and 25') }
  await request('act', click, 'Add 17 and 25', false)
  rows = await scan('Ready for test')
  assert(rows.some((x) => x.label === 'Ready for test'))
  await request('act', { ...click, control: control(rows, 'Add 17 and 25') }, 'Add 17 and 25')
  rows = await scan('Result = 42')
  assert(rows.some((x) => x.label === 'Result = 42'))
  console.log('PASS isolated UIA inspection, denial, explicit button approval and result 42')
  await request(
    'act',
    { control: control(rows, 'Test field'), operation: 'setValue', value: 'Local QA 42' },
    'Local QA 42',
  )
  rows = await scan('Input accepted')
  assert(rows.some((x) => x.label === 'Input accepted'))
  assert(!rows.find((x) => x.label === 'Test field').actions.includes('setValue'))
  await request('act', { control: control(rows, 'Show details'), operation: 'toggle' }, 'Show details')
  rows = await scan('Checked option')
  assert.equal(rows.find((x) => x.label === 'Show details')?.state, 'On')
  if (!rows.some((x) => x.label === 'Checked option'))
    console.log(
      'Unexpected fixture controls',
      rows.map((x) => [x.role, x.label]),
    )
  assert(rows.some((x) => x.label === 'Checked option'))
  assert(!JSON.stringify(owner.hub.snapshot()).includes('Checked option'))
  assert(!(await admin.locator('body').innerText()).includes(title))
  console.log('PASS fill empty input, block overwriting, toggle control and keep titles out of admin')
  rpc.complete()
  await btn(client, '停止任务').waitFor({ state: 'hidden' })
  assert.equal(await btn(client, '移除本机窗口').count(), 0)
  await btn(client, '添加附件或技能').click()
  await btn(client, '操作本机窗口').click()
  await client.getByRole('button', { name: '预览窗口截图 ' + app }).click()
  const shot = client.locator('.window-preview img')
  await shot.waitFor()
  assert(await shot.evaluate((img) => img.naturalWidth > 200 && img.naturalHeight > 120))
  if (process.env.RELAYDESK_SHOTS)
    await shot.screenshot({ path: join(process.env.RELAYDESK_SHOTS, 'preview.png') })
  assert(!JSON.stringify(rpc.calls).includes('data:image/jpeg'))
  await btn(client, '丢弃').click()
  await btn(client, '取消').click()
  console.log('PASS private control blocks capture, clean window has local-only preview')
  await client.getByLabel('任务描述').fill('普通任务，不授权窗口')
  await btn(client, '发送任务').click()
  await wait(() => peer()?.runner?.rpc?.calls.filter((x) => x.method === 'turn/start').length === 2)
  const next = peer()
    .runner.rpc.calls.filter((x) => x.method === 'thread/start')
    .at(-1)
  assert(!next.params.dynamicTools.some((t) => t.name === 'call_device_plugin'))
  await btn(admin, '停止').click()
  await btn(client, '停止任务').waitFor({ state: 'hidden' })
  console.log('PASS previous window grant absent on next turn, control remains with the local device')
  await btn(client, '添加附件或技能').click()
  await btn(client, '本机访问与工具检测').click()
  const automatic = client.getByRole('checkbox', { name: /按任务自动选择本机窗口/ })
  assert(await automatic.isChecked())
  await automatic.uncheck()
  await automatic.check()
  if (process.env.RELAYDESK_SHOTS)
    await client
      .getByRole('dialog')
      .screenshot({ path: join(process.env.RELAYDESK_SHOTS, 'auto-window.png') })
  await btn(client, '开启本机访问').click()
  await wait(() => session.locations)
  assert(session.automation.autoWindow)
  assert.equal(await btn(client, '移除本机窗口').count(), 0)
  await client.getByLabel('任务描述').fill('请读取“' + title + '”窗口的实际画面')
  await btn(client, '发送任务').click()
  await wait(() => peer()?.runner?.rpc?.calls.filter((x) => x.method === 'turn/start').length === 3)
  await client
    .getByText('自动选择窗口 · ' + app, { exact: true })
    .first()
    .waitFor({ state: 'attached' })
  const current = peer().runner.rpc
  assert(
    current.calls
      .filter((x) => x.method === 'thread/start')
      .at(-1)
      .params.dynamicTools.some((x) => x.name === 'window_view'),
  )
  const n = current.replies.length
  current.emit('event', {
    id: ++current.count,
    method: 'item/tool/call',
    params: {
      threadId: 'test',
      turnId: 'run',
      tool: 'window_view',
      arguments: { operation: 'view', frame: '', x: 0, y: 0 },
    },
  })
  await wait(() => current.replies.length > n)
  const frame = current.replies[n].result
  assert(frame.success, frame.contentItems[0].text)
  assert(JSON.parse(frame.contentItems[0].text).width > 200)
  assert(frame.contentItems[1].imageUrl.startsWith('data:image/jpeg;base64,/9j/'))
  assert(!JSON.stringify(owner.hub.snapshot()).includes('data:image/jpeg'))
  current.complete()
  await btn(client, '停止任务').waitFor({ state: 'hidden' })
  console.log(
    'PASS automatically selected WinForms client pixels returned to a vision-capable tool call, absent from management view',
  )
  // A short follow-up must re-enumerate locally. Stopping during
  // discovery must not leave a late turn on the relay.
  assert(session.previousWindow)
  let scanning = false
  session.windows = new WindowChoices(
    async (q, signal) => {
      assert.deepEqual(q.apps, [app])
      scanning = true
      await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
      return []
    },
    Date.now,
    [app],
  )
  await client.getByLabel('任务描述').fill('继续点击第二个按钮')
  await btn(client, '发送任务').click()
  await wait(() => scanning, 12000)
  await btn(client, '停止任务').click()
  await wait(() => !session.workstation && !session.previousWindow)
  await btn(client, '停止任务').waitFor({ state: 'hidden' })
  assert.equal(current.calls.filter((x) => x.method === 'turn/start').length, 3)
  assert(!session.queued)
  console.log('PASS stop during contextual re-selection cancels the scan and sends no task')
} finally {
  if (fixture && fixture.exitCode === null) {
    const ended = once(fixture, 'close')
    fixture.kill()
    await ended
  }
  await browser?.close()
  await device?.stop()
  await owner?.stop()
  if (dirname(root) === resolve(tmpdir()) && basename(root).startsWith('relaydesk-window-'))
    rmSync(root, { recursive: true, force: true, maxRetries: 4 })
}
