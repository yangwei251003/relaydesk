import { test } from 'node:test'
import assert from 'node:assert/strict'
import { WindowChoices } from '../server/desktop.mjs'
import { windowRequest } from '../server/window-match.mjs'

const note = { app: 'notepad', title: 'sample.txt - 记事本', identity: 'two' }
const signal = new AbortController().signal

test('a local window request needs an action, not just an app mention', () => {
  for (const prompt of [
    '写一个计算器',
    '看看这份 Excel 报告',
    '不要点击计算器',
    '请翻译「点击记事本窗口」',
    '请读取网页的以下内容\n点击计算器',
    '我想知道怎么操作博途界面',
    '检查密码窗口',
    '看看管理员窗口',
    '阅读文档中的“点击计算器”',
    'read https://example.org/window in Word',
    '打开 Edge 搜索视频',
    '请先查看 D:\\docs\\Word\\窗口.docx',
    '点击“按钮”',
    '点一下刚才的窗口',
  ])
    assert.equal(windowRequest(prompt), undefined, prompt)
  for (const [prompt, app] of [
    ['点击计算器上的 7', 'calculatorapp'],
    ['用计算器算一下 17+25', 'calculatorapp'],
    ['查看博途窗口', 'siemens.automation.portal'],
    ['请读取 VS Code 的当前界面', 'code'],
    ['inspect the Excel window', 'excel'],
    ['读取 Notepad++ 窗口', 'notepad++'],
  ])
    assert(windowRequest(prompt)?.apps.includes(app), prompt)
  assert(windowRequest('操作 Word 和 Excel 两个窗口').reason)
})

test('local titles disambiguate, changed identities and ties never default to the first row', async () => {
  let rows = [note, { ...note, identity: 'three', title: 'other.txt - 记事本' }]
  const choices = new WindowChoices(async (q) => {
    assert.equal(q.op, 'list')
    assert.equal(q.broad, undefined)
    return rows
  })
  const match = (text, previous) => choices.automatic(windowRequest(text, previous), signal)
  const last = { app: 'notepad', identity: 'two' }
  assert(!(await match('查看记事本窗口')).grant)
  assert(!(await match('查看“ample.txt”窗口')).grant)
  assert.equal((await match('查看“sample.txt”窗口')).grant.item.identity, 'two')
  assert.equal((await match('查看记事本里的“other.txt”窗口')).grant.item.identity, 'three')
  assert.equal((await match('继续点击第二个按钮', last)).grant.item.identity, 'two')
  rows = [{ ...note, identity: 'four' }]
  assert(!(await match('继续点击第二个按钮', last)).grant)
  rows = [note, { ...note, identity: 'another' }]
  assert(!(await match('查看“sample.txt”窗口')).grant)
  rows = [
    { ...note, title: '密码管理 - 记事本' },
    { ...note, title: '管理员控制台' },
    { ...note, app: 'powershell' },
    { ...note, app: 'msedge' },
  ]
  assert(!(await match('查看记事本窗口')).grant)
  assert(!(await match('查看“sample.txt”窗口')).grant)
  rows = Array(32).fill(note)
  await assert.rejects(match('查看记事本窗口'), /过多/)
})

test('cancelled or superseded window scans cannot return grants', async () => {
  for (const abort of [true, false]) {
    const job = new AbortController()
    let finish
    const choices = new WindowChoices(
      () =>
        new Promise((done) => {
          finish = done
        }),
    )
    const result = choices.automatic(windowRequest('查看记事本窗口'), job.signal)
    if (abort) job.abort()
    else choices.clear()
    finish([note])
    await assert.rejects(result)
  }
})
