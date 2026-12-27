import { chromium } from 'playwright-core'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { unzipSync, zipSync, strToU8 } from 'fflate'
import assert from 'node:assert/strict'
import { FakeRpc, loopbackPorts } from './fixture.mjs'
import { startHost } from '../server/host.mjs'

// Uses two independent profiles, loopback sockets, isolated OPFS and a scripted
// app-server. No account, real Codex, live network or home directory required.
const dir = mkdtempSync(join(tmpdir(), 'relaydesk-ui-'))
const dist = resolve('dist')
const [port, gatewayPort] = await loopbackPorts()
const rpc = []
class BrowserRpc extends FakeRpc {
  account = { identity: 'test-only', plan: 'Personal' }
  models = [
    {
      id: 'test',
      label: '测试模型',
      default: true,
      effort: 'medium',
      efforts: ['low', 'medium'],
      images: true,
    },
  ]
  responses = []
  send(m) {
    this.responses.push(m)
  }
  event(method, params, id) {
    this.emit('event', { id, method, params: { threadId: 'test', turnId: 'run', ...params } })
  }
  propose(id, path, content) {
    this.event('item/tool/call', { tool: 'write_file', arguments: { path, content } }, id)
  }
  done() {
    this.event('item/completed', { item: { id: 'final', type: 'agentMessage', text: '已完成。' } })
    this.event('turn/completed', { turn: { status: 'completed', id: 'run' } })
  }
}
const host = await startHost({
  port,
  gatewayPort,
  dir,
  dist,
  owner: true,
  network: false,
  newRpc: () => {
    const p = new BrowserRpc()
    rpc.push(p)
    return p
  },
})
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || undefined,
  headless: true,
})
const failures = []
const btn = (p, name) => p.getByRole('button', { name, exact: true })
const see = async (p, name) => btn(p, name).waitFor()
const click = async (p, name) => btn(p, name).click()
const shot = async (p, file) => {
  if (!process.env.RELAYDESK_SHOTS) return
  mkdirSync(process.env.RELAYDESK_SHOTS, { recursive: true })
  await p.screenshot({ path: join(process.env.RELAYDESK_SHOTS, file + '.png'), animations: 'disabled' })
}
const open = async (url, width = 1440, height = 900, colorScheme = 'light') => {
  const p = await browser.newPage({
    viewport: { width, height },
    locale: 'zh-CN',
    colorScheme,
    acceptDownloads: true,
  })
  p.setDefaultTimeout(6500)
  p.on('pageerror', (e) => failures.push(e.message))
  p.on('console', (e) => {
    if (e.type() === 'error') failures.push(e.text().slice(0, 120))
  })
  await p.goto(url)
  await p.locator('main').waitFor()
  return p
}
const wait = async (condition) => {
  for (let i = 0; i < 200; i++) {
    if (condition()) return
    await new Promise((r) => setTimeout(r, 20))
  }
  throw Error('Browser protocol condition timed out')
}
let p, a
try {
  const base = 'http://127.0.0.1:' + gatewayPort + '/'
  const mobile = await open(base, 390, 844, 'dark')
  assert(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await shot(mobile, 'mobile')
  await click(mobile, '连接主机')
  await mobile.getByLabel('设备名称').waitFor()
  assert(await mobile.evaluate(() => document.body.scrollWidth <= innerWidth))
  await mobile.close()
  const landing = await open(base)
  await shot(landing, 'desktop')
  await click(landing, '打开本机项目')
  const files = join(dir, 'sample')
  mkdirSync(join(files, 'lib'), { recursive: true })
  writeFileSync(join(files, 'lib', 'readme.txt'), 'local copy')
  writeFileSync(join(files, '.env.local'), 'filtered fixture')
  writeFileSync(join(files, '图标.dat'), new Uint8Array([0, 1, 2]))
  await landing.locator('input[webkitdirectory]').setInputFiles(files)
  await landing.getByRole('dialog').waitFor({ state: 'hidden' })
  await click(landing, '项目文件')
  await see(landing, 'lib')
  const exported = landing.waitForEvent('download')
  await click(landing, '导出 ZIP')
  const copy = unzipSync(readFileSync(await (await exported).path()))
  assert.deepEqual(Object.keys(copy).sort(), ['lib/readme.txt', '图标.dat'])
  assert.equal(new TextDecoder().decode(copy['lib/readme.txt']), 'local copy')
  assert.deepEqual([...copy['图标.dat']], [0, 1, 2])
  await landing.close()
  console.log('PASS mobile layout and independent folder import/export without sensitive files')
  a = await open(host.url, 1380, 850)
  await click(a, '设备管理')
  await click(a, '配对设备')
  await click(a, '生成授权码')
  const code = await a.locator('.code code').innerText()
  p = await open(base + '#direct=1&code=' + code)
  assert.equal(p.url(), base)
  await p.getByLabel('设备名称').fill('书房笔记本')
  await click(p.getByRole('dialog'), '连接主机')
  const check = await p.locator('.check-code').textContent()
  assert.equal(await a.locator('.digits').textContent(), check)
  await click(a, '确认是我的设备')
  await p.locator('.check-code').waitFor({ state: 'hidden' })
  console.log('PASS paired with the owner in an independent browser profile')
  await click(p, '打开本机项目')
  await p.getByRole('button', { name: /新建项目/ }).click()
  await p.getByPlaceholder('my-project').fill('周末计划')
  await click(p, '保存在浏览器')
  await p.getByRole('dialog').waitFor({ state: 'hidden' })
  await click(p, '项目文件')
  const create = async (path, body) => {
    await click(p, '新建文件或文件夹')
    await p.getByPlaceholder('src/index.ts').fill(path)
    await p.getByPlaceholder('可以留空').fill(body)
    await click(p, '创建')
  }
  await create('notes/todo.txt', 'sample value')
  await click(p, 'notes')
  await click(p, 'todo.txt')
  await p.locator('.text-preview').filter({ hasText: 'sample value' }).waitFor()
  assert.equal(await p.locator('.text-preview').textContent(), 'sample value')
  await click(p, '关闭')
  await create('../outside.txt', 'nothing')
  await p
    .locator('.inline-toast')
    .getByText(/相对路径/)
    .waitFor()
  await click(p, '取消')
  console.log('PASS OPFS folder, nested creation, readback and invalid relative path')
  const doc = await browser.newPage()
  await doc.setContent('<p>local pdf test</p>')
  const pdf = await doc.pdf()
  const image = await doc.screenshot({ type: 'png' })
  await doc.close()
  const office = (name, files) => ({
    name,
    mimeType: 'application/octet-stream',
    buffer: Buffer.from(
      zipSync(Object.fromEntries(Object.entries(files).map(([key, text]) => [key, strToU8(text)]))),
    ),
  })
  const word = office('brief.docx', {
    'word/document.xml':
      '<w:document xmlns:w="urn:word"><w:p><w:r><w:t>本地草稿</w:t></w:r></w:p></w:document>',
    'word/embeddings/data.txt': 'DO-NOT-SEND',
  })
  await p.locator('.composer input[type=file]').setInputFiles([
    { name: 'input.pdf', mimeType: 'application/pdf', buffer: pdf },
    { name: 'view.png', mimeType: 'image/png', buffer: image },
    { name: 'code.js', mimeType: 'text/javascript', buffer: Buffer.from('console.log(42)') },
    word,
    office('data.xlsx', {
      'xl/sharedStrings.xml': '<sst><si><t>排产表</t></si></sst>',
      'xl/worksheets/sheet1.xml':
        '<sheetData><row><c t="s" r="A1"><v>0</v></c><c r="B1"><v>1357</v></c></row></sheetData>',
    }),
    office('demo.pptx', {
      'ppt/slides/slide2.xml':
        '<p:sld xmlns:p="urn:p" xmlns:a="urn:a"><a:p><a:r><a:t>第二张幻灯片</a:t></a:r></a:p></p:sld>',
    }),
  ])
  await p.locator('.attachments').getByText('input.pdf').waitFor()
  const start = async (prompt) => {
    await p.getByLabel('任务描述').fill(prompt)
    await click(p, '发送任务')
    await see(p, '停止任务')
  }
  await start('核对附件与项目')
  await wait(() => rpc.some((x) => x.calls.some((c) => c.method === 'turn/start')))
  const service = rpc.find((x) => x.calls.some((c) => c.method === 'turn/start'))
  const input = service.calls.find((c) => c.method === 'turn/start').params.input
  assert(input.some((x) => x.type === 'image' && x.url.startsWith('data:image/png;base64,')))
  assert(input.some((x) => x.type === 'text' && x.text.includes('local pdf test')))
  assert(input.some((x) => x.type === 'text' && x.text.includes('console.log(42)')))
  for (const part of ['本地草稿', 'A1 排产表', 'B1 1357', '第二张幻灯片'])
    assert(input.some((x) => x.type === 'text' && x.text.includes(part)))
  assert(!JSON.stringify(input).includes('DO-NOT-SEND'))
  assert(!JSON.stringify(host.hub.snapshot()).includes('input.pdf'))
  console.log('PASS local PDF / DOCX / XLSX / PPTX extraction, PNG and source attachment transport')
  if (!(await a.locator('.code').count()) && !(await a.locator('.digits').count()))
    await shot(a, 'control')
  service.propose(21, '.env', 'forbidden')
  service.propose(22, 'notes/rejected.txt', 'rejected')
  service.propose(23, 'notes/ok.txt', 'approved')
  await click(p, '拒绝')
  await click(p, '应用更改')
  await wait(() => service.responses.length === 3)
  assert.deepEqual(
    service.responses.map((x) => [x.id, x.result.success]),
    [
      [21, false],
      [22, false],
      [23, true],
    ],
  )
  service.done()
  await see(p, '发送任务')
  await click(p, '刷新项目')
  await see(p, 'ok.txt')
  assert.equal(await btn(p, 'rejected.txt').count(), 0)
  const download = p.waitForEvent('download')
  await click(p, '导出 ZIP')
  const archive = unzipSync(readFileSync(await (await download).path()))
  assert.deepEqual(Object.keys(archive).sort(), ['notes/ok.txt', 'notes/todo.txt'])
  assert.equal(new TextDecoder().decode(archive['notes/ok.txt']), 'approved')
  console.log('PASS queued denied, rejected and approved edits, ZIP download and readback')
  await start('等待确认')
  await wait(() => service.calls.filter((c) => c.method === 'turn/start').length === 2)
  service.propose(24, 'deferred.txt', 'never')
  await see(p, '应用更改')
  await click(a, '停止')
  await see(p, '发送任务')
  assert.equal(await btn(p, '应用更改').count(), 0)
  await p
    .getByRole('button', { name: /新建对话/ })
    .first()
    .click()
  for (let i = 0; i < 4; i++) {
    const title = '浏览器验证 ' + (i + 1)
    await p.locator('.chatrow').first().hover()
    await click(p, '对话选项')
    await click(p, '重命名')
    await p.getByLabel('对话名称').fill(title)
    await click(p, '保存')
    await p.getByText(title, { exact: true }).waitFor()
    await p.reload()
    await p.getByText('已连接 · 网页模式').waitFor()
    await p.getByText(title, { exact: true }).waitFor()
  }
  console.log('PASS 4 immediate reloads after renaming an inactive chat')
  await p.getByText('浏览器验证 4', { exact: true }).click()
  await p.locator('button[title="查看本地附件"]').filter({ hasText: 'brief.docx' }).click()
  await p.getByRole('dialog').locator('.text-preview').filter({ hasText: '本地草稿' }).waitFor()
  assert.equal(await p.getByRole('dialog').locator('.text-preview').textContent(), '本地草稿')
  const original = p.waitForEvent('download')
  await click(p, '下载原件')
  assert.deepEqual(readFileSync(await (await original).path()), word.buffer)
  await click(p, '再次添加')
  await p.locator('.composer .attachments').getByText('brief.docx').waitFor()
  await p.locator('button[title="移除 brief.docx"]').click()
  console.log('PASS original file retained, recovered byte-for-byte and re-attached after reload')
  await click(a, '暂停')
  await p
    .getByText(/设备已暂停/)
    .first()
    .waitFor()
  await click(a, '恢复')
  await click(p.getByRole('dialog'), '连接主机')
  await p.getByText('已连接 · 网页模式').waitFor()
  await click(a, '撤销')
  await click(a, '确认撤销')
  await p
    .getByText(/主机已撤销/)
    .first()
    .waitFor()
  await p.reload()
  await p
    .getByText(/主机已撤销/)
    .first()
    .waitFor()
  console.log('PASS stop while awaiting approval, history after reload, pause, resume and revoke')
  assert.deepEqual(failures, [])
  console.log('PASS browser suite')
} catch (e) {
  process.exitCode = 1
  console.error(e.message.replace(/#(?:code|local|relay)=[^\s]+/g, '#redacted').slice(0, 450), failures)
  if (p)
    console.error(
      (await p.locator('body').innerText()).slice(-320).replace(/[A-Z2-9-]{20,}/g, '[redacted]'),
    )
} finally {
  await browser.close()
  await host.stop()
  if (dirname(dir) === resolve(tmpdir()) && basename(dir).startsWith('relaydesk-ui-'))
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
}
