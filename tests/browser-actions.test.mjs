import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { chromium } from 'playwright-core'
import { executable } from '../server/local-web.mjs'
import { publicV4, publicPage, DeviceBrowser } from '../server/device-browser.mjs'
test('public navigation refuses local hosts, private addresses and credentials', () => {
  for (const value of [
    'http://example.org',
    'https://localhost/',
    'https://127.1',
    'https://2130706433/',
    'https://[::1]/',
    'file:///report',
    'https://me:x@test.example/',
    'https://host.local/',
    'https://public.example/?token=t',
  ])
    assert.throws(() => publicPage(value))
  for (const ip of [
    '127.0.0.1',
    '10.0.0.1',
    '169.254.169.254',
    '192.168.1.2',
    '172.16.0.1',
    '::1',
    '100.64.1.1',
    '0.0.0.0',
  ])
    assert.equal(publicV4(ip), false)
  assert.equal(publicV4('8.8.8.8'), true)
})
test(
  'actual Chromium engine: search, ordered readback, fresh target, popup, image, expiry, close',
  { skip: !existsSync(executable(chromium)), timeout: 65000 },
  async () => {
    const seen = []
    const browser = new DeviceBrowser('example', {
      headless: true,
      resource: async (req, u) => {
        seen.push(u.href)
        const html =
          u.pathname === '/'
            ? '<title>查找</title><form action="/result"><input type=search placeholder="搜索" name=q></form><img alt="" src="https://127.0.0.1/no"><button>购买</button>'
            : u.pathname === '/result'
              ? '<title>结果</title><a href="/first" target="_blank">第一条 · 示例</a><br><a href="/second">第二条</a>'
              : u.pathname === '/login'
                ? '<input type=password>'
                : "<title>详情</title><h1>已打开第一条</h1><button onclick=\"document.querySelector('h1').innerText='操作完成'\">开始</button>"
        return {
          status: u.pathname === '/first' ? 201 : 200,
          contentType: 'text/html; charset=utf-8',
          body: '<!doctype html>' + html,
        }
      },
    })
    const signal = new AbortController().signal
    const run = (operation, params = {}) => browser.perform({ operation, ...params }, signal)
    try {
      const { report: a } = await run('open', { url: 'https://fixture.test/' })
      assert.equal(a.title, '查找')
      assert.equal(a.targets.length, 1)
      assert.equal(a.targets[0].role, 'search')
      assert(a.blocked > 0)
      const { report: b } = await run('search', { target: a.targets[0].id, text: '自动化' })
      assert.equal(b.targets[0].label, '第一条 · 示例')
      assert.equal(new URL(seen[1]).searchParams.get('q'), '自动化')
      await assert.rejects(run('click', { target: a.targets[0].id }), /过期/)
      const { report: c, image } = await run('click', { target: b.targets[0].id, screenshot: true })
      assert.equal(c.title, '详情')
      assert.equal(c.status, 201)
      assert(c.verifiedContent)
      assert.equal(c.url, 'https://fixture.test/first')
      assert.match(image, /^data:image\/jpeg;base64,\/9j/)
      const { report: d } = await run('click', { target: c.targets[0].id })
      assert.match(d.visibleText, /操作完成/)
      await assert.rejects(run('open', { url: 'https://fixture.test/login', screenshot: true }), /敏感/)
      assert.equal(
        seen.some((x) => x.includes('127.0.0.1')),
        false,
      )
      await run('close')
      assert.equal(browser.active, false)
      await assert.rejects(run('read'), /还没有/)
      console.log(
        'Verified ' + d.browser + ' ' + d.status + ' ' + d.title + ' ' + d.visibleText.slice(0, 4),
      )
    } finally {
      browser.dispose()
    }
  },
)
