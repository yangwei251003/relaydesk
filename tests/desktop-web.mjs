// Local-only production builds with a scripted provider. Never pair to a live device.
import { chromium } from 'playwright-core'
import { tmpdir } from 'node:os'
import { join, resolve, dirname, basename } from 'node:path'
import { mkdtempSync, mkdirSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { loopbackPorts } from './fixture.mjs'
import { ImageRpc, samplePng } from './image-fixture.mjs'
import { startHost } from '../server/host.mjs'
import { makeLink } from '../shared/relay.mjs'

const root = mkdtempSync(join(tmpdir(), 'relaydesk-local-ui-'))
const work = join(root, '测试项目')
mkdirSync(work)
mkdirSync(join(work, '案例一'))
mkdirSync(join(work, '案例二'))
const dir = join(root, 'owner')
const dist = resolve('dist')
const [port, clientPort, gatewayPort] = await loopbackPorts(3)
const btn = (p, name) => p.getByRole('button', { name, exact: true })
const click = (p, name) => btn(p, name).click()
const wait = async (f, reason = 'test condition') => {
  const until = Date.now() + 25000
  do {
    if (await f()) return
    await delay(100)
  } while (Date.now() < until)
  throw Error('Timed out: ' + reason)
}
const shot = async (p, name) => {
  const path = process.env.RELAYDESK_SHOTS
  if (!path) return
  mkdirSync(path, { recursive: true })
  await p.screenshot({
    path: join(path, name + '.png'),
    animations: 'disabled',
    mask: [
      p.locator(
        '.browse-address input, .browse-tools [title], .browse-places, .qr, .digits, .full-invite, .code code',
      ),
    ],
  })
}
class Model extends ImageRpc {
  replies = []
  counter = 0
  send(frame) {
    this.replies.push(frame)
  }
  async tool(tool, args, success = true) {
    const id = ++this.counter
    this.emit('event', {
      id,
      method: 'item/tool/call',
      params: { threadId: 'test', turnId: 'run', tool, arguments: args },
    })
    const result = () => this.replies.find((r) => r.id === id)?.result
    await wait(() => result(), tool)
    assert.equal(result().success, success, result().contentItems?.[0]?.text?.slice(0, 130))
    return result().contentItems[0].text
  }
  complete() {
    this.emit('event', {
      method: 'turn/completed',
      params: { threadId: 'test', turn: { id: 'run', status: 'completed' } },
    })
  }
}
const errors = []
const png = samplePng()
let host, device, browser
try {
  host = await startHost({
    owner: true,
    port,
    clientPort,
    gatewayPort,
    dist,
    dir,
    newRpc: () => new Model(),
    useCloud: false,
  })
  device = await startHost({
    owner: false,
    port: clientPort,
    gatewayPort,
    dist,
    dir: join(root, 'client'),
  })
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
    headless: true,
  })
  const open = async (url, width = 1320, height = 880) => {
    const p = await browser.newPage({
      viewport: { width, height },
      locale: 'zh-CN',
      colorScheme: 'dark',
    })
    p.setDefaultTimeout(18000)
    p.on('pageerror', (e) => errors.push(e.message))
    await p.goto(url)
    await p.locator('main').waitFor()
    return p
  }
  const admin = await open(host.url)
  await btn(admin, '设备管理').waitFor()
  await click(admin, '打开本机项目')
  const chooser = admin.getByRole('button', { name: /选择本机文件夹/ })
  const times = []
  for (let i = 0; i < 3; i++) {
    const now = Date.now()
    await chooser.click()
    await admin.getByLabel('筛选文件夹').waitFor()
    times.push(Date.now() - now)
    if (i < 2) await click(admin, '取消')
  }
  const go = async (p, path) => {
    await p.getByLabel('目录路径').fill(path)
    await p.getByLabel('目录路径').press('Enter')
  }
  await go(admin, join(work, '不在此处'))
  await admin.locator('.folder-browser [role=alert]').waitFor()
  await go(admin, work)
  await admin.locator('.browse-entry').filter({ hasText: '案例二' }).waitFor()
  await shot(admin, 'folder-select')
  await admin.getByLabel('筛选文件夹').fill('案例二')
  assert.equal(await admin.locator('.browse-entry').count(), 1)
  await admin.locator('.browse-entry').first().click()
  await admin.getByText('没有可显示的子文件夹').waitFor()
  await click(admin, '打开当前文件夹')
  await admin.getByRole('dialog').waitFor({ state: 'hidden' })
  const hostSession = [...host.sessions][0]
  assert.equal(hostSession.cwd, join(work, '案例二'))
  console.log('PASS host folder browse, cancellation, error recovery, filter and selection, ms', times)
  await click(admin, '添加项目')
  await admin.getByRole('button', { name: /新建本机项目/ }).click()
  await admin.getByLabel('新项目名称').fill('项目生成')
  await click(admin, '选择其他位置并创建')
  await admin.getByLabel('筛选文件夹').waitFor()
  await go(admin, work)
  await admin.locator('.browse-entry').filter({ hasText: '案例二' }).waitFor()
  await click(admin, '在此创建并打开')
  await admin.getByRole('dialog').waitFor({ state: 'hidden' })
  assert.equal(hostSession.cwd, join(work, '项目生成'))
  await click(admin, '设备管理')
  console.log('PASS host creates a project in the chosen directory')
  for (const native of [false, true]) {
    const kind = native ? 'native' : 'web'
    const { code } = host.hub.db.issue(1)
    const p = await open(
      native ? device.url + '&admin=1' : host.hub.endpoint + '/#direct=1&admin=1&code=' + code,
    )
    if (native) await p.getByPlaceholder(/在主机的/).fill(makeLink(host.hub.endpoint, code))
    await p.getByLabel('设备名称').fill(native ? '副机桌面测试' : '副机网页测试')
    await click(p.getByRole('dialog'), '连接主机')
    const digits = await p.locator('.check-code').textContent()
    assert.equal(await admin.locator('.digits').textContent(), digits)
    await click(admin, '确认是我的设备')
    await p.locator('.check-code').waitFor({ state: 'hidden' })
    assert.equal(await btn(p, '设备管理').count(), 0)
    assert.equal(await p.locator('.admin-body').count(), 0)
    const peer = () => [...host.hub.peers.values()].find((x) => x.kind === kind)
    await wait(() => peer(), 'paired')
    const local = () => [...device.sessions][0]
    await click(p, '打开本机项目')
    if (native) {
      await p.getByPlaceholder(/粘贴已有项目/).fill(join(work, '案例一'))
      await click(p, '打开目录')
    } else {
      await p.getByRole('button', { name: /新建项目/ }).click()
      await p.getByPlaceholder('my-project').fill('网页工作区')
      await click(p, '保存在浏览器')
    }
    await p.getByRole('dialog').waitFor({ state: 'hidden' })
    const send = async (text) => {
      await p.getByLabel('任务描述').fill(text)
      await click(p, '发送任务')
      await btn(p, '停止任务').waitFor()
      await wait(() => !!peer()?.runner?.run?.turnId || peer()?.runner?.run?.image?.turn, 'live task')
      return peer().runner.rpc
    }
    const end = () => btn(p, '停止任务').waitFor({ state: 'hidden' })
    const m = await send('创建一些简单文件')
    const first = m.tool('write_file', { path: '初始.txt', content: 'A' })
    await btn(p, '允许并开启完全访问').waitFor()
    await click(p, '允许并开启完全访问')
    await first
    await btn(p, '收回完全访问').waitFor()
    await m.tool('write_file', { path: '第二份.txt', content: 'B' })
    await m.tool('write_file', { path: '第三份.txt', content: 'C' })
    await m.tool('write_file', { path: '.env', content: 'not allowed' }, false)
    assert.equal(await p.getByRole('dialog').count(), 0)
    if (native) assert.equal(readFileSync(join(work, '案例一', '第三份.txt'), 'utf8'), 'C')
    m.complete()
    await end()
    console.log(
      'PASS',
      kind,
      'first write switches to session trust, automatic writes, blocked sensitive file',
    )
    const again = await send('读取刚才创建的文件并增加另一个文件')
    assert.match(await again.tool('read_file', { path: '第二份.txt' }), /B/)
    await again.tool('write_file', { path: '后续.txt', content: 'D' })
    again.complete()
    await end()
    const renderer = await send('请你用imagegen生成一张图片给我')
    await wait(() => renderer.renderer.input, 'image generation start')
    renderer.renderer.paint(png)
    await end()
    await p.locator('.image-preview img').evaluate((el) => el.decode())
    await p.locator('.generated').filter({ hasText: '已保存到本机项目' }).waitFor()
    assert.equal(await p.locator('.generated').count(), 1)
    const name = (await p.locator('.generated small').innerText()).split(' · ').at(-1)
    if (native) {
      assert(readFileSync(join(work, '案例一', name)).equals(png))
      await btn(p, '打开所在文件夹').last().waitFor()
    }
    const download = p.waitForEvent('download')
    await click(p, '下载原图')
    assert(readFileSync(await (await download).path()).equals(png))
    await click(p, '查看 ImageGen 原图')
    await p.getByRole('dialog').waitFor()
    await p.keyboard.press('Escape')
    await p.getByRole('dialog').waitFor({ state: 'hidden' })
    await shot(p, 'output-' + kind)
    assert(!JSON.stringify(host.hub.snapshot()).includes('第二份.txt'))
    assert(!JSON.stringify(host.hub.snapshot()).includes(name))
    await click(p, '收回完全访问')
    await btn(p, '设置完全访问').waitFor()
    const after = await send('准备新的修改')
    const request = after.tool('write_file', { path: '不应该创建.txt', content: 'E' }, false)
    await click(p, '拒绝')
    await request
    after.complete()
    await end()
    if (native) assert(!existsSync(join(work, '案例一', '不应该创建.txt')))
    console.log('PASS', kind, 'verified PNG preview, download, project, stop trust and deny next action')
    await click(p, '设置完全访问')
    await click(p, '开启完全访问')
    await btn(p, '收回完全访问').waitFor()
    const session = local()
    await p.reload()
    if (native) await wait(() => !session.alive && !session.trusted, 'drop trust on reload')
    await wait(() => !peer() || !peer().busy)
    await p.locator('main').waitFor()
    assert.equal(await btn(p, '收回完全访问').count(), 0)
    await p.close()
  }
  assert.deepEqual(errors, [])
} finally {
  await browser?.close()
  await device?.stop()
  await host?.stop()
  if (dirname(root) === resolve(tmpdir()) && basename(root).startsWith('relaydesk-local-ui-'))
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 })
}
