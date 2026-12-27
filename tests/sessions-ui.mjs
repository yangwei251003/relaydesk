// Real loopback browser sessions + fake model. Only the generated fixture project is writable.
import { randomUUID } from 'node:crypto'
import { writeFileSync, mkdirSync, mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname, basename } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { PortableSkills } from '../server/portable-skills.mjs'
import { sha } from '../server/security.mjs'
import { startHost } from '../server/host.mjs'
import { makeLink } from '../shared/relay.mjs'
import { FakeRpc, loopbackPorts } from './fixture.mjs'

const root = mkdtempSync(join(tmpdir(), 'relaydesk-sessions-'))
const issues = []
const project = join(root, 'workspace')
const btn = (page, name) => page.getByRole('button', { name, exact: true })
async function wait(f, ms = 18000) {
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

  async use(tool, args) {
    const id = ++this.count
    this.emit('event', {
      id,
      method: 'item/tool/call',
      params: { threadId: 'test', turnId: 'run', tool, arguments: args },
    })
    const reply = () => this.replies.find((x) => x.id === id)?.result
    await wait(() => !!reply())
    assert(reply().success, reply().contentItems[0].text.slice(0, 120))
    return reply().contentItems[0].text
  }
  complete() {
    this.emit('event', {
      method: 'turn/completed',
      params: { threadId: 'test', turn: { id: 'run', status: 'completed' } },
    })
  }
}
let owner, device, browser, client
try {
  mkdirSync(project)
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
  const manual = join(root, 'SKILL.md')
  const skillBody =
    'When working on this test project, validate output using a separate second calculation. ' +
    randomUUID()
  writeFileSync(manual, skillBody)
  owner.hub.portable = new PortableSkills(owner.hub.db, () => ({
    entries: [{ id: 'one', name: '校验计算', enabled: true }],
    bindings: new Map([['one', { file: manual, digest: sha(skillBody) }]]),
  }))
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
    p.setDefaultTimeout(16000)
    await p.goto(url)
    await p.locator('main').waitFor()
    return p
  }
  const admin = await page(owner.url)
  client = await page(device.url)
  client.on('pageerror', (e) => issues.push(e.name))
  const { code } = owner.hub.db.issue(1)
  await client.getByPlaceholder(/在主机的/).fill(makeLink(owner.hub.endpoint, code))
  await client.getByLabel('设备名称').fill('副机测试')
  await btn(client.getByRole('dialog'), '连接主机').click()
  const check = await client.locator('.check-code').textContent()
  assert(check === (await admin.locator('.digits').textContent()))
  await btn(admin, '确认是我的设备').click()
  await client.locator('.check-code').waitFor({ state: 'hidden' })
  await btn(client, '打开本机项目').click()
  await client.getByPlaceholder(/粘贴已有项目/).fill(project)
  await client.getByRole('button', { name: /新建本机项目/ }).click()
  await client.getByLabel('新项目名称').fill('小行星')
  const t = Date.now()
  await btn(client, '在上述目录中创建并打开').click()
  await client.getByRole('dialog').waitFor({ state: 'hidden' })
  const folder = join(project, '小行星')
  assert(existsSync(folder))
  console.log('PASS project creation and visible workspace', Date.now() - t, 'ms')
  assert(!(await btn(client, '管理设备').count()))
  const s = [...device.sessions][0]
  const id = owner.hub.snapshot().devices[0].id
  const peers = () => owner.hub.sessionsFor(id)
  const connected = () => owner.hub.snapshot().devices[0]
  const fill = async (value) => client.getByLabel('任务描述').fill(value)
  const send = async (text) => {
    await fill(text)
    await btn(client, '发送任务').click()
  }
  const shot = async (name) => {
    if (!process.env.RELAYDESK_SHOTS) return
    mkdirSync(process.env.RELAYDESK_SHOTS, { recursive: true })
    await client.screenshot({ path: join(process.env.RELAYDESK_SHOTS, name + '.png') })
  }
  await btn(client, '设置完全访问').click()
  await btn(client, '开启完全访问').click()
  await wait(() => s.trusted === folder)
  await btn(admin, '副机技能').click()
  await admin.getByRole('button', { name: /校验计算/ }).click()
  await admin.getByText(skillBody).waitFor()
  await btn(admin, '允许副机选用').click()
  await admin.getByText('已启用', { exact: true }).first().waitFor()
  await btn(admin, '我的设备').click()
  await btn(client, '技能与插件').first().click()
  await client.getByRole('button', { name: /校验计算/ }).click()
  assert(!(await client.getByRole('dialog').innerText()).includes(skillBody))
  await btn(client, '完成').click()
  const marker = 'end-' + randomUUID().slice(0, 12)
  const bytes = Buffer.from('中'.repeat(5 * 1024 * 1024) + marker)
  await client
    .locator('.composer input[type=file]')
    .setInputFiles({ name: 'long-report.txt', mimeType: 'text/plain', buffer: bytes })
  await btn(client, '发送任务').waitFor()
  await fill('找出报告末尾的标记并写入文件')
  await btn(client, '发送任务').click()
  await wait(() => peers()[0].runner?.run?.turnId)
  const first = peers()[0].runner.rpc
  await btn(client, '检查进度').click()
  await client.locator('.progress-hint').filter({ hasText: '仍在运行' }).waitFor()
  const popupResult = client.waitForEvent('popup')
  await btn(client, '在新窗口打开').click()
  const second = await popupResult
  await wait(() => peers().length === 2)
  await btn(second, '设置完全访问').waitFor({ timeout: 12000 })
  assert.equal(connected().windows, 2)
  assert.equal(connected().running, 1)
  assert.equal(await second.evaluate(() => window.opener === null), true)
  assert.equal([...device.sessions][1].trusted, undefined)
  await second.close()
  await wait(() => peers().length === 1)
  assert(peers()[0].busy)
  console.log('PASS run inspection by metadata, real popup, original job retained, no inherited trust')
  assert(JSON.stringify(first.calls).includes(skillBody))
  assert(!JSON.stringify(first.calls).includes(manual))
  const until = connected().until
  await btn(admin, '延长授权').click()
  await btn(admin, '确认延至 90 天').click()
  await wait(() => connected().until > until)
  assert.equal(connected().running, 1)
  assert.equal(connected().turns, 1)
  console.log(
    'PASS only enabled owner skill applied without exposing a path, and owner extended live grant',
  )
  assert(!JSON.stringify(first.calls).includes(marker))
  assert(JSON.stringify(first.calls).length < 100000)
  const answer = await first.use('read_attachment', { key: 'file-1', query: 'end-', offset: 0 })
  assert(answer.includes(marker))
  console.log('PASS 15 MiB local text with on-demand query, marker absent from initial request')
  await first.use('make_folder', { path: 'results' })
  await client.locator('.folder-output').getByRole('button', { name: '打开文件夹' }).waitFor()
  assert(existsSync(join(folder, 'results')))
  await first.use('write_file', { path: 'result.txt', content: marker })
  assert.equal(readFileSync(join(folder, 'result.txt'), 'utf8'), marker)
  await first.use('write_file', {
    path: 'demo.mjs',
    content:
      'import {writeFileSync} from "node:fs"; writeFileSync("report.txt","17 + 25 = 42");console.log("done")',
  })
  await first.use('run_command', { program: 'node', args: ['demo.mjs'] })
  assert.equal(readFileSync(join(folder, 'report.txt'), 'utf8'), '17 + 25 = 42')
  assert(!(await client.locator('.approval').count()))
  const generated = client.locator('.local-result').filter({ hasText: 'report.txt' }).first()
  await btn(generated, '预览').click()
  assert((await client.getByRole('dialog').innerText()).includes('17 + 25 = 42'))
  assert(await btn(client.getByRole('dialog'), '打开文件').isVisible())
  await btn(client.getByRole('dialog'), '关闭').click()
  console.log('PASS trusted local editing, command execution, auto-discovered output and inline preview')
  await fill('也请核对总数')
  await btn(client, '立即补充').click()
  await client.locator('.steer-note').waitFor()
  assert.equal(first.calls.filter((x) => x.method === 'turn/steer').length, 1)
  await fill('下一步生成测试报告')
  await client.getByLabel('任务描述').press('Enter')
  await fill('最后汇总注意事项')
  await btn(client, '排队发送').click()
  await wait(async () => (await btn(client, '移除排队消息').count()) === 2)
  await btn(client, '上移消息').click()
  await btn(client, '移除排队消息').first().click()
  assert.equal(connected().turns, 1)
  const statusInView = async () =>
    client.locator('.activity.thinking').evaluate((node) => {
      const area = node.closest('.conversation').getBoundingClientRect()
      const line = node.getBoundingClientRect()
      return line.top >= area.top && line.bottom <= area.bottom + 1
    })
  await wait(statusInView)
  await client.locator('.conversation').evaluate((el) => {
    el.scrollTop = 0
  })
  await btn(client, '查看当前进度').waitFor({ timeout: 4000 })
  await fill('多行文本\n'.repeat(5))
  assert(await btn(client, '查看当前进度').isVisible())
  await btn(client, '查看当前进度').click()
  await wait(statusInView)
  await fill('')
  await client.locator('.toast').waitFor({ state: 'hidden' })
  await wait(statusInView)
  console.log('PASS progress remains in view when queue and composer resize, scroll back on request')
  await shot('queue')
  await client
    .getByRole('button', { name: /新建对话/ })
    .first()
    .click()
  await wait(() => peers().length === 2)
  await btn(client, '设置完全访问').waitFor()
  assert.equal(connected().windows, 2)
  assert.equal([...device.sessions][1].trusted, undefined)
  await send('独立检查另一个问题')
  await wait(() => peers()[1]?.runner?.run?.turnId)
  assert.equal(connected().running, 2)
  assert.equal(connected().turns, 2)
  assert(!JSON.stringify(owner.hub.snapshot()).includes(marker))
  assert.equal(owner.hub.snapshot().devices.length, 1)
  await shot('two')
  if (process.env.RELAYDESK_SHOTS) {
    assert.equal(await admin.locator('canvas, .check-code, .digits, .invite-code').count(), 0)
    await admin.locator('.toast').waitFor({ state: 'hidden' })
    await admin.screenshot({ path: join(process.env.RELAYDESK_SHOTS, 'owner.png') })
  }
  await btn(client, '停止任务').click()
  await wait(() => connected().running === 1)
  assert(peers()[0].busy)
  await client.locator('.thread-tabs > div').first().locator('button').first().click()
  assert(await client.locator('.upcoming').isVisible())
  first.complete()
  await wait(() => first.calls.filter((x) => x.method === 'turn/start').length === 2)
  assert(
    JSON.stringify(first.calls.filter((x) => x.method === 'turn/start').at(-1)).includes(
      '下一步生成测试报告',
    ),
  )
  console.log(
    'PASS same-device concurrent tabs, isolated stops, in-flight steering and automatic follow-up',
  )
  await fill('不得在主机停止后自动续发')
  await btn(client, '排队发送').click()
  await client.locator('.thread-tabs > div').nth(1).locator('button').first().click()
  await send('并行运行')
  await wait(() => connected().running === 2)
  await btn(admin, '停止').click()
  await wait(() => !connected().running)
  await client.locator('.thread-tabs > div').first().locator('button').first().click()
  await btn(client, '继续发送').waitFor()
  await delay(500)
  assert.equal(connected().turns, 4)
  await btn(client, '移除排队消息').click()
  await btn(client, '收回完全访问').click()
  await wait(() => !s.trusted)
  const openExtra = async () => {
    const popup = client.waitForEvent('popup')
    await btn(client, '在新窗口打开').click()
    const p = await popup
    await btn(p, '设置完全访问').waitFor({ timeout: 12000 })
    return p
  }
  const streaming = await openExtra()
  await streaming.getByLabel('任务描述').fill('正在输出的测试任务')
  await btn(streaming, '发送任务').click()
  await wait(() => peers()[2]?.runner?.run?.turnId)
  const running = peers()[2].runner.rpc
  for (let n = 0; n < 27; n++) {
    running.emit('event', {
      method: 'item/agentMessage/delta',
      params: {
        threadId: 'test',
        turnId: 'run',
        itemId: 'text',
        delta: '片段' + n + ' ',
      },
    })
    await delay(90)
  }
  // Discard immediately, before a trailing debounce could save the text.
  await streaming.close({ runBeforeUnload: false })
  await wait(() => peers().length === 2 && !connected().running)
  const reopened = await openExtra()
  await reopened.locator('.side-button[title="正在输出的测试任务"]').first().click()
  await reopened.locator('.incomplete-turn').waitFor({ timeout: 6000 })
  assert((await reopened.locator('.thread').innerText()).includes('片段7'))
  assert.equal(connected().turns, 5)
  await reopened.close()
  await wait(() => peers().length === 2)
  console.log('PASS streaming checkpoint after forced window close, missing receipt visible, no replay')
  await send('检查授权状态')
  await wait(() => peers()[0].runner.run?.turnId)
  first.emit('event', {
    id: ++first.count,
    method: 'item/tool/call',
    params: {
      threadId: 'test',
      turnId: 'run',
      tool: 'write_file',
      arguments: { path: 'no.txt', content: 'never' },
    },
  })
  await btn(client, '应用更改').waitFor()
  assert(!existsSync(join(folder, 'no.txt')))
  await btn(admin, '暂停').click()
  await wait(() => !peers().length)
  assert(!existsSync(join(folder, 'no.txt')))
  assert.equal(connected().windows, 0)
  assert.equal(connected().status, 'paused')
  assert.deepEqual(issues, [])
  console.log(
    'PASS owner stopped all windows of the same device, queue paused, trust revoked and stale edit blocked',
  )
} finally {
  await browser?.close()
  await device?.stop()
  await owner?.stop()
  if (dirname(root) === resolve(tmpdir()) && basename(root).startsWith('relaydesk-sessions-'))
    rmSync(root, { recursive: true, force: true, maxRetries: 4 })
}
