// Run with the built web UI. The simulated model has no access to the device
// except via the same protocol used in production. No external relay or login.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { join, resolve } from 'node:path'
import { existsSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs'
import { chromium } from 'playwright-core'
import { strToU8, zipSync } from 'fflate'
import { browserFixture, wait } from './computer-fixture.mjs'

const shots = process.env.RELAYDESK_SHOTS
if (shots) mkdirSync(shots, { recursive: true })
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_PATH || undefined,
})
let fx, page
const btn = (name, root = page) => root.getByRole('button', { name, exact: true })
const shot = async (name, target = page) =>
  shots && target.screenshot({ path: resolve(shots, name + '.png') })
try {
  fx = await browserFixture()
  const errors = []
  page = await browser.newPage({ viewport: { width: 1440, height: 890 }, locale: 'zh-CN' })
  page.setDefaultTimeout(35000)
  page.on('pageerror', (err) => errors.push(String(err)))
  await page.goto(fx.device.url)
  const dialog = page.getByRole('dialog')
  const input = page.getByLabel('任务描述')
  await btn('使用这台电脑').waitFor()
  await shot('entry')
  const draft = '读取文档目录里的报告，运行本机测试并核对结果。'
  await input.fill(draft)
  await btn('使用这台电脑').click()
  await btn('开启本机访问', dialog).waitFor()
  await shot('grant', dialog)
  await page.setViewportSize({ width: 390, height: 770 })
  await shot('grant-mobile', dialog)
  assert(
    await dialog.evaluate(
      (el) =>
        el.getBoundingClientRect().width <= window.innerWidth && el.scrollWidth <= el.clientWidth + 1,
    ),
  )
  await page.setViewportSize({ width: 1440, height: 890 })
  await btn('开启本机访问', dialog).click()
  await dialog.waitFor({ state: 'hidden' })
  await wait(() => fx.session()?.locations)
  assert.equal(await input.inputValue(), draft)
  if (process.platform === 'win32') {
    const dir = join(fx.home, 'AppData', 'Local', 'Programs', 'Studio Fixture')
    mkdirSync(dir, { recursive: true })
    const exe = join(dir, 'editor.exe')
    writeFileSync(exe, 'fixture only')
    const loc = fx.session().locations
    assert.equal(loc.program('@home/AppData/Local/Programs/Studio Fixture/editor.exe'), exe)
    assert.throws(() => loc.resolve(exe))
    assert.throws(() => loc.program(join(dir, 'file.txt')))
    assert.throws(() => loc.program(join(fx.home, 'AppData', 'Local', 'Other', 'editor.exe')))
  }
  const initialGrant = fx.session().computerId
  const project = fx.session().cwd
  assert(project.startsWith(fx.home) && project !== fx.outside)
  assert.equal(fx.session().locations.resolve('@documents'), fx.outside)
  console.log('PASS independent local grant without existing project and draft retained')
  const path = (name) => join(fx.outside, name)
  writeFileSync(path('测试资料.txt'), 'OUTSIDE-FILE')
  writeFileSync(
    path('test.cjs'),
    "require('fs').writeFileSync('receipt.txt','ON-DEVICE'); console.log('BEGIN-PROOF'+'x'.repeat(42000)+'END-PROOF')",
  )
  writeFileSync(
    path('memo.docx'),
    zipSync({
      'word/document.xml': strToU8(
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>DOCX-READBACK</w:t></w:r></w:p></w:body></w:document>',
      ),
    }),
  )
  const doc = await browser.newPage({ viewport: { width: 600, height: 360 } })
  await doc.setContent(
    '<!DOCTYPE html><body><h1>PDF-READBACK</h1><p>Data for a local document test.</p>',
  )
  await doc.pdf({ path: path('report.pdf') })
  await doc.screenshot({ path: path('receipt.png') })
  await doc.close()
  const openPanel = async () => {
    await btn('添加附件或技能').click()
    await btn('本机访问与工具检测').click()
    await btn('浏览本机文件', dialog).waitFor()
  }
  await openPanel()
  if (process.platform === 'win32') {
    await btn('软件', dialog).click()
    await dialog.locator('.machine-rows').waitFor({ timeout: 35000 })
    await dialog.getByLabel('筛选本机信息').fill('node')
    await btn('查询', dialog).click()
    await dialog
      .locator('.machine-rows strong')
      .filter({ hasText: /^node$/ })
      .first()
      .waitFor()
    assert.equal(fx.peer()?.runner?.run || null, null)
    await btn('环境', dialog).click()
    await dialog
      .locator('.machine-rows strong')
      .filter({ hasText: /Docker/ })
      .first()
      .waitFor()
    assert.equal(fx.peer()?.runner?.run || null, null)
    console.log('PASS local app and runtime inventory before model invocation')
  }
  await btn('检测本机工具', dialog).click()
  await dialog.locator('.tool-list').waitFor({ timeout: 75000 })
  assert((await dialog.locator('.tool-list').innerText()).includes('可调用'))
  await shot('tools', dialog)
  await btn('浏览本机文件', dialog).click()
  await page.getByLabel('浏览本机位置').selectOption('@documents')
  await page.getByText('测试资料.txt', { exact: true }).first().waitFor()
  await shot('file-panel')
  const address = page.getByLabel('本机文件或目录路径')
  mkdirSync(path('中文目录'))
  writeFileSync(path('中文目录/跨目录.txt'), 'OK')
  await address.fill(path('中文目录'))
  await address.press('Enter')
  await page.getByText('跨目录.txt', { exact: true }).first().waitFor()
  await btn('上一级').first().click()
  await page.getByText('测试资料.txt', { exact: true }).first().waitFor()
  await address.fill(path('测试资料.txt'))
  await address.press('Enter')
  await page.getByText('OUTSIDE-FILE', { exact: false }).first().waitFor()
  await shot('outside')
  await page.keyboard.press('Escape')
  await btn('发送任务').click()
  const getRpc = () => fx.peer()?.runner?.rpc
  await wait(() => getRpc()?.calls.some((x) => x.method === 'turn/start'))
  const rpc = getRpc()
  const tools = rpc.calls.find((x) => x.method === 'thread/start').params.dynamicTools.map((x) => x.name)
  for (const name of [
    'get_capabilities',
    'read_command_log',
    'run_local',
    'manage_file',
    'read_document',
    'create_office',
    'inspect_sqlite',
    'search_local',
  ])
    assert(tools.includes(name), name)
  assert(!tools.includes('call_device_plugin'))
  const invoke = async (tool, args = {}, ok = true) => {
    const r = await rpc.invoke(tool, args)
    assert.equal(r.success, ok, tool + ' ' + r.contentItems?.[0]?.text?.slice(0, 200))
    return r.contentItems
  }
  const json = async (...args) => JSON.parse((await invoke(...args))[0].text)
  assert.equal((await json('get_capabilities')).scope, 'computer')
  assert.equal(
    (await json('read_file', { path: '@documents/测试资料.txt', offset: 0 })).content,
    'OUTSIDE-FILE',
  )
  for (const ext of ['docx', 'xlsx']) {
    const report = await json('create_office', {
      path: '@documents/output.' + ext,
      title: '测试',
      paragraphs: ext === 'docx' ? ['# 核对段落'] : [],
      rows: [
        ['列一', '数量'],
        ['读回完成', 42 + ''],
      ],
    })
    assert(report.packageVerified)
    const body = await json('read_document', { path: '@documents/output.' + ext, offset: 0, page: 0 })
    assert(body.content.includes('读回完成') && body.content.includes('42'))
  }
  console.log('PASS newly written Word and Excel files read back via the device UI')
  for (const [file, proof] of [
    ['memo.docx', 'DOCX-READBACK'],
    ['report.pdf', 'PDF-READBACK'],
  ]) {
    const text = await json('read_document', { path: '@documents/' + file, offset: 0, page: 0 })
    assert(text.content.includes(proof), file)
  }
  for (const [file, n] of [
    ['receipt.png', 0],
    ['report.pdf', 1],
  ]) {
    const response = await invoke('read_document', { path: '@documents/' + file, offset: 0, page: n })
    assert.equal(response[1]?.type, 'inputImage')
    assert.match(response[1]?.imageUrl, /^data:image\/(?:png|jpeg|webp);base64,/)
  }
  console.log(
    'PASS external text, DOCX, PDF, page rendering and image delivered through the native protocol',
  )
  const job = await json('run_local', {
    program: 'node',
    args: ['test.cjs'],
    cwd: '@documents',
    background: false,
    interactive: false,
  })
  assert.equal(job.exitCode, 0)
  assert.equal(readFileSync(path('receipt.txt'), 'utf8'), 'ON-DEVICE')
  assert(!existsSync(join(project, 'receipt.txt')))
  await page.locator('.local-results').filter({ hasText: 'receipt.txt' }).first().waitFor()
  await page.locator('.run-command summary').first().click()
  await btn('分段查看日志').first().click()
  await dialog
    .getByText(/BEGIN-PROOF/)
    .first()
    .waitFor()
  await btn('后一页', dialog).click()
  await dialog
    .getByText(/END-PROOF/)
    .first()
    .waitFor()
  await dialog.getByLabel('日志关键词').fill('BEGIN-PROOF')
  await btn('查找', dialog).click()
  await dialog
    .getByText(/BEGIN-PROOF/)
    .first()
    .waitFor()
  await page.keyboard.press('Escape')
  let redirected = 0,
    redirectAttempts = 0
  const forbidden = createServer((req, res) => {
    redirected++
    res.end('unexpected')
  })
  forbidden.listen(0, '127.0.0.1')
  await once(forbidden, 'listening')
  const http = createServer((req, res) => {
    if (req.url === '/bounce') {
      redirectAttempts++
      res.writeHead(302, { Location: 'http://127.0.0.1:' + forbidden.address().port + '/other' })
      return res.end()
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.end(
      `<!doctype html><title>Fixture</title><label>Quantity<input type="text"></label><button onclick="document.querySelector(\'output\').textContent=Number(document.querySelector(\'input\').value)*2">Double</button><output></output><img alt="probe" src="/bounce"><script>console.warn("QA ALERT");fetch("/write",{method:"POST"}).catch(()=>{});</script>`,
    )
  })
  let mutations = 0
  http.on('request', (req) => {
    if (req.method === 'POST') mutations++
  })
  http.listen(0, '127.0.0.1')
  await once(http, 'listening')
  try {
    const pageResult = invoke('test_local_page', {
      url: 'http://127.0.0.1:' + http.address().port + '/',
      steps: [
        { action: 'fill', label: 'Quantity', value: '21' },
        { action: 'click', label: 'Double', value: '' },
        { action: 'expect', label: '42', value: '' },
      ],
      mobile: true,
      screenshot: true,
    })
    await btn('允许一次', dialog).click()
    const check = await pageResult
    const report = JSON.parse(check[0].text)
    assert.equal(report.steps.filter((x) => x.passed).length, 3, JSON.stringify(report))
    assert.equal(report.viewport.width, 390)
    assert.equal(report.status, 200)
    assert(report.diagnostics.some((x) => x.text.includes('QA ALERT')))
    assert.equal(redirectAttempts, 1)
    assert.equal(redirected, 0)
    assert(report.blocked >= 2)
    assert(report.diagnostics.some((x) => x.type === 'redirect'))
    assert.equal(mutations, 0)
    assert.equal(check[1].type, 'inputImage')
    console.log(
      'PASS local site, entry, click, DOM assertion, console, mobile screenshot and mutation block',
    )
  } finally {
    http.close()
    forbidden.close()
  }
  const decline = invoke(
    'open_local',
    { operation: 'app', program: 'node', cwd: '@documents', args: ['--version'], path: '' },
    false,
  )
  await btn('拒绝', dialog).click()
  await decline
  const recycle = json('manage_file', {
    operation: 'recycle',
    path: '@documents/receipt.txt',
    to: '',
    id: '',
    reason: 'QA',
  })
  await btn('允许一次', dialog).click()
  assert((await recycle).verified)
  assert(!existsSync(path('receipt.txt')))
  assert(!JSON.stringify(fx.owner.hub.snapshot()).includes('OUTSIDE-FILE'))
  assert(!JSON.stringify(fx.owner.hub.snapshot()).includes(fx.outside))
  rpc.complete()
  await btn('停止任务').waitFor({ state: 'hidden' })
  await btn('恢复文件').click()
  await btn('恢复', dialog).click()
  await wait(() => existsSync(path('receipt.txt')) && !fx.session()?.workstation)
  assert.equal(readFileSync(path('receipt.txt'), 'utf8'), 'ON-DEVICE')
  console.log(
    'PASS actual working directory, log pages, decline, recycle, restore and owner status isolation',
  )
  await btn('收回本机访问').first().click()
  await wait(() => !fx.session().locations && !fx.session().trusted)
  await page.getByLabel('浏览本机位置').waitFor({ state: 'detached' })
  await input.fill('普通任务')
  await btn('发送任务').click()
  await wait(() => getRpc()?.calls.filter((x) => x.method === 'turn/start').length >= 2)
  const next = getRpc()
    .calls.filter((x) => x.method === 'thread/start')
    .at(-1).params.dynamicTools
  assert(!next.some((x) => x.name === 'run_local'))
  getRpc().complete()
  await btn('停止任务').waitFor({ state: 'hidden' })
  await assert.rejects(
    fx.session().receive({ type: 'computerAccess', scope: project, id: initialGrant, enable: true }),
    /授权已更换/,
  )
  const client = fx.session()
  client.advanced = false
  await assert.rejects(
    client.receive({ type: 'computerAccess', scope: project, id: client.computerId, enable: true }),
    /升级/,
  )
  assert(!client.locations)
  client.advanced = true
  await btn('添加附件或技能').click()
  await btn('本机访问与工具检测').click()
  await btn('开启本机访问', dialog).click()
  await wait(() => fx.session().locations)
  await input.fill('测试收回时停止进程')
  await btn('发送任务').click()
  await wait(() => getRpc()?.calls.filter((x) => x.method === 'turn/start').length >= 3)
  const current = fx.session().queued
  writeFileSync(path('stay.cjs'), "console.log('alive'); setInterval(()=>{},10000)")
  const live = await getRpc().invoke('run_local', {
    cwd: '@documents',
    program: 'node',
    args: ['stay.cjs'],
    background: true,
    interactive: false,
  })
  assert(live.success)
  const id = JSON.parse(live.contentItems[0].text).id
  await btn('收回本机访问').first().click()
  await wait(() => !fx.session().locations && !current.active)
  await wait(() => current.processes.completed.has(id))
  assert.equal(current.processes.completed.get(id).state, 'stopped')
  assert.equal(fx.session().logs.logs.size, 0)
  console.log(
    'PASS stale grants and legacy host blocked, live revoke stops process and clears local logs',
  )
  assert.deepEqual(errors, [])
  console.log('PASS revoke clears external browsing, trust and dynamic tools')
} catch (err) {
  if (page) await shot('failure').catch(() => {})
  throw err
} finally {
  await browser.close()
  await fx?.close()
}
