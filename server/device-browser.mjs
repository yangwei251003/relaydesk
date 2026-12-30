// A single client-side, non-persistent, visible browser per conversation.
// No CDP port, profile attachment, selectors, commands or model-supplied JS.
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { request as fetchHttps } from 'node:https'
import { existsSync } from 'node:fs'
import { setTimeout as pause } from 'node:timers/promises'
import { guard, DeskError, secret } from './guards.mjs'
import { commandEnv, redactOutput } from './commands.mjs'
import { executable } from './local-web.mjs'

const sensitive =
  /password|passcode|sign.?in|log.?in|sign.?up|checkout|payment|subscribe|upload|download|delete|publish|send message|submit|账号|账户|登陆|登录|注册|验证码|密码|支付|购买|订阅|删除|发送|上传|下载|发布|投稿|关注|点赞|投币|收藏|退出|提交/i
export function publicPage(value) {
  let u
  try {
    u = new URL(value)
  } catch {}
  guard(
    typeof value === 'string' &&
      value.length <= 2400 &&
      u?.protocol === 'https:' &&
      !u.username &&
      !u.password &&
      !u.port &&
      /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(u.hostname) &&
      !isIP(u.hostname) &&
      !/\.(?:local|localhost|lan|home|internal|onion)$/i.test(u.hostname) &&
      !/(?:^|[?&])(?:token|password|signature|auth|access_token|api_key)=/i.test(u.search),
    '请提供公共 HTTPS 网页，不能使用内网地址、登录链接或凭据',
  )
  return u
}
export function publicV4(ip) {
  if (isIP(ip) !== 4) return false
  const [a, b, c] = ip.split('.').map(Number)
  return (
    a !== 0 &&
    a !== 10 &&
    a !== 127 &&
    a < 224 &&
    !(a === 100 && b >= 64 && b <= 127) &&
    !(a === 169 && b === 254) &&
    !(a === 172 && b >= 16 && b <= 31) &&
    !(a === 192 && (b === 168 || b === 0 || (b === 88 && c === 99))) &&
    !(a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) &&
    !(a === 203 && b === 0 && c === 113)
  )
}
// Recheck every hop and pin the approved DNS answer to the connection.
// The browser never follows an unvalidated redirect in its own network stack.
async function loadResource(req, u, signal) {
  const { address } = await lookup(u.hostname, { family: 4 })
  guard(publicV4(address), '该网页不是公共地址')
  signal.throwIfAborted()
  const headers = {}
  for (const [k, v] of Object.entries(await req.allHeaders()))
    if (['accept', 'accept-language', 'user-agent', 'origin', 'referer', 'range', 'cookie'].includes(k))
      headers[k] = v
  return new Promise((resolve, reject) => {
    const r = fetchHttps(
      u,
      {
        method: req.method(),
        signal,
        headers,
        family: 4,
        agent: false,
        lookup: (_host, _opts, cb) => cb(null, address, 4),
        timeout: 12000,
      },
      (res) => {
        const status = res.statusCode
        if (status >= 300 && status < 400 && res.headers.location) {
          try {
            u = publicPage(new URL(res.headers.location, u).href)
          } catch (e) {
            res.destroy()
            reject(e)
            return
          }
          res.destroy()
          if (req.redirectedFrom() || status === 305) return reject(new Error())
          resolve({
            status: 200,
            headers: { 'content-type': 'text/html; charset=utf-8' },
            body:
              '<!doctype html><meta http-equiv="refresh" content="0;url=' +
              u.href.replaceAll('&', '&amp;').replaceAll('"', '&quot;') +
              '">',
          })
          return
        }
        const chunks = []
        let bytes = 0
        if (/attachment/i.test(res.headers['content-disposition'] || '')) {
          res.destroy()
          reject(new Error())
          return
        }
        res.on('data', (x) => {
          bytes += x.length
          if (bytes > 8 * 1024 * 1024) res.destroy(new Error('size'))
          else chunks.push(x)
        })
        res.on('error', reject)
        res.on('end', () => {
          const out = {}
          for (const k of [
            'content-type',
            'content-language',
            'content-range',
            'accept-ranges',
            'access-control-allow-origin',
            'access-control-allow-credentials',
            'vary',
            'content-security-policy',
            'cross-origin-resource-policy',
            'cross-origin-opener-policy',
            'x-frame-options',
            'set-cookie',
          ])
            if (res.headers[k])
              out[k] = Array.isArray(res.headers[k]) ? res.headers[k].join('\n') : res.headers[k]
          resolve({ status, headers: out, body: Buffer.concat(chunks) })
        })
      },
    )
    r.on('timeout', () => r.destroy(new Error('timeout')))
    r.on('error', reject)
    r.end()
  })
}

const selector =
  'a[href], button, [role="button"], [role="link"], input[type=search], input[type=text], input:not([type]), [role=searchbox]'
function describe(el) {
  const box = el.getBoundingClientRect(),
    style = getComputedStyle(el)
  if (
    !el.isConnected ||
    box.width < 4 ||
    box.height < 4 ||
    box.bottom < 1 ||
    box.right < 1 ||
    box.left >= innerWidth ||
    box.top >= innerHeight ||
    style.visibility !== 'visible' ||
    style.opacity === '0' ||
    el.disabled ||
    el.closest('[aria-hidden=true],[inert]')
  )
    return null
  const label =
    [
      el.getAttribute('aria-label'),
      el.innerText,
      el.getAttribute('title'),
      el.querySelector('img')?.alt,
      el.placeholder,
    ]
      .find((x) => x?.trim())
      ?.replace(/\s+/g, ' ')
      .slice(0, 160) || ''
  let role = el.matches('a[href],[role=link]') ? 'link' : 'button'
  if (el.matches('input,[role=searchbox]')) {
    if (
      !el.matches('input[type=search],[role=searchbox]') &&
      !/search|查询|搜索|搜一搜/i.test(
        [label, el.name, el.id, el.className, el.parentElement?.className].join(' '),
      )
    )
      return null
    role = 'search'
  }
  return {
    label,
    role,
    href: el.closest('a[href]')?.href || '',
    x: Math.round(box.left),
    y: Math.round(box.top),
  }
}

export class DeviceBrowser {
  #session
  #refs = new Map()
  #disposed = false
  #busy = false
  #timer
  constructor(chat, options = {}) {
    this.chat = chat
    // Options are injected in local tests only. Never constructed from RPC data.
    this.options = options
  }
  get active() {
    return !!this.#session?.browser.isConnected() && !this.#session.page?.isClosed()
  }
  dispose() {
    this.#disposed = true
    this.close()
  }
  close() {
    clearTimeout(this.#timer)
    const session = this.#session
    this.#session = undefined
    session?.stop.abort()
    void session?.browser.close().catch(() => {})
    this.#refs.clear()
  }
  async start(choice, signal) {
    this.close()
    const { chromium } = await import('playwright-core')
    const file = executable(chromium, choice)
    guard(existsSync(file), '这台电脑没有找到可用的 Edge 或 Chrome')
    signal.throwIfAborted()
    const browser = await chromium.launch({
      executablePath: file,
      chromiumSandbox: true,
      headless: this.options.headless === true,
      timeout: 18000,
      env: commandEnv(),
    })
    if (this.#disposed || signal.aborted) {
      await browser.close()
      throw new DeskError('浏览器操作已停止')
    }
    const session = (this.#session = {
      browser,
      stop: new AbortController(),
      choice: /edge/i.test(file) ? 'edge' : /chrome/i.test(file) ? 'chrome' : 'chromium',
      blocked: 0,
      documents: new Map(),
    })
    const ctx = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      acceptDownloads: false,
      serviceWorkers: 'block',
      permissions: [],
      locale: 'zh-CN',
    })
    ctx.setDefaultTimeout(5000)
    ctx.setDefaultNavigationTimeout(22000)
    await ctx.routeWebSocket('**/*', (socket) => socket.close())
    await ctx.route('**/*', async (route) => {
      try {
        const req = route.request(),
          u = publicPage(req.url())
        guard(['GET', 'HEAD'].includes(req.method()) && !session.stop.signal.aborted)
        const response = await (this.options.resource || loadResource)(req, u, session.stop.signal)
        if (req.resourceType() === 'document') {
          session.documents.set(u.href.split('#')[0], response.status)
          if (session.documents.size > 32)
            session.documents.delete(session.documents.keys().next().value)
        }
        return await route.fulfill(response)
      } catch {
        session.blocked++
        await route.abort().catch(() => {})
      }
    })
    ctx.on('page', (p) => {
      p.on('dialog', (dialog) => dialog.dismiss().catch(() => {}))
      p.on('download', (d) => d.cancel().catch(() => {}))
      if (!session.page || session.popup) {
        session.page = p
        session.popup = false
      } else void p.close().catch(() => {})
    })
    session.page = await ctx.newPage()
    return session
  }
  async read(session, screenshot, signal) {
    const page = session.page
    await page.waitForLoadState('domcontentloaded', { timeout: 10000 })
    if (!(await page.title()).trim())
      await page
        .waitForFunction(() => document.title.trim().length > 0, undefined, { timeout: 2300 })
        .catch(() => {})
    const url = publicPage(page.url())
    guard(
      !sensitive.test(url.pathname.split('/').filter(Boolean).slice(0, 1).join('')) &&
        !(await page
          .locator('input[type=password]:visible,input[autocomplete=one-time-code]:visible')
          .count()),
      '页面需要登录或包含敏感输入，已停止读取',
    )
    const visible = await page.evaluate(() => {
      const rows = [],
        walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
      for (let n = 0; n < 5500 && rows.length < 400; n++) {
        const node = walker.nextNode()
        if (!node) break
        const label = node.data.trim(),
          el = node.parentElement
        if (!label || !el || el.closest('script,style,noscript,textarea,[contenteditable=true]'))
          continue
        const box = el.getBoundingClientRect()
        if (
          box.width > 0 &&
          box.height > 0 &&
          box.bottom > 0 &&
          box.top < innerHeight &&
          box.left < innerWidth &&
          box.right > 0 &&
          getComputedStyle(el).visibility === 'visible'
        )
          rows.push(label.slice(0, 240))
      }
      return rows.join('\n').slice(0, 6500)
    })
    const handles = await page.locator(selector).elementHandles()
    const rows = []
    for (let i = 0; i < Math.min(handles.length, 600); i += 40) {
      const part = await Promise.all(
        handles.slice(i, i + 40).map(async (el) => {
          const d = await el.evaluate(describe).catch(() => null)
          if (!d || sensitive.test(d.label) || (!d.label && d.role === 'button')) return
          if (d.href)
            try {
              publicPage(d.href)
            } catch {
              return
            }
          return { d, el }
        }),
      )
      rows.push(...part.filter(Boolean))
      if (rows.length >= 100) break
    }
    const targets = []
    this.#refs.clear()
    const kept = new Set()
    for (const { el, d } of rows.sort((a, b) => a.d.y - b.d.y || a.d.x - b.d.x).slice(0, 80)) {
      const id = secret(9)
      this.#refs.set(id, { el, d, url: page.url(), expires: Date.now() + 120000 })
      kept.add(el)
      targets.push({
        id,
        role: d.role,
        label: redactOutput(d.label),
        ...(d.href
          ? { destination: new URL(d.href).origin + new URL(d.href).pathname.slice(0, 180) }
          : {}),
      })
    }
    await Promise.all(handles.filter((el) => !kept.has(el)).map((el) => el.dispose().catch(() => {})))
    const report = {
      browser: session.choice,
      url: redactOutput(url.href.slice(0, 800)),
      title: redactOutput((await page.title()).slice(0, 250)),
      status: session.documents.get(url.href.split('#')[0]) ?? null,
      verifiedContent: !!(visible.trim() && (await page.title()).trim()),
      blocked: session.blocked,
      visibleText: redactOutput(visible),
      targets,
    }
    const image = screenshot
      ? 'data:image/jpeg;base64,' +
        (await page.screenshot({ type: 'jpeg', quality: 72, timeout: 5000 })).toString('base64')
      : undefined
    signal.throwIfAborted()
    guard(page.url() === url.href && this.#session === session, '页面已变化，请重新读取')
    return { report, image }
  }
  async perform(a, signal) {
    guard(!this.#disposed && !this.#busy, '请等待本机浏览器空闲或重新授权')
    signal.throwIfAborted()
    this.#busy = true
    clearTimeout(this.#timer)
    const stop = () => this.close()
    signal.addEventListener('abort', stop, { once: true })
    try {
      const op = a.operation,
        browser = a.browser || 'auto'
      guard(['auto', 'chrome', 'edge'].includes(browser))
      if (op === 'close') {
        this.close()
        return { report: { status: '已关闭' } }
      }
      let session = this.#session
      if (op === 'open') {
        const u = publicPage(a.url)
        if (!this.active || (browser !== 'auto' && browser !== session.choice))
          session = await this.start(browser, signal)
        session.documents.delete(u.href.split('#')[0])
        await session.page.goto(u.href, { waitUntil: 'domcontentloaded' })
      } else {
        guard(this.active, '还没有可控网页。请先用 open 打开用户指定的公共地址')
        const page = session.page
        if (op === 'scroll') {
          guard(Number.isInteger(a.pixels) && Math.abs(a.pixels) <= 1600)
          await page.mouse.move(640, 460)
          await page.mouse.wheel(0, a.pixels)
        } else if (op === 'back') await page.goBack({ waitUntil: 'domcontentloaded' })
        else if (op === 'wait') await pause(1200, undefined, { signal })
        else if (op === 'click' || op === 'search') {
          const ref = this.#refs.get(a.target)
          guard(ref && ref.url === page.url() && ref.expires > Date.now(), '目标已过期，请重新读取页面')
          const current = await ref.el.evaluate(describe).catch(() => null)
          guard(
            current &&
              current.label === ref.d.label &&
              current.href === ref.d.href &&
              current.role === ref.d.role &&
              !sensitive.test(current.label),
            '目标已改变，请重新读取页面',
          )
          if (current.href) publicPage(current.href)
          signal.throwIfAborted()
          const before = page.url()
          const newPage = op === 'search' || current.href
          const arrived = newPage
            ? Promise.race([
                page.waitForEvent('popup', { timeout: 8500 }),
                page.waitForURL((url) => url.href !== before, { waitUntil: 'commit', timeout: 8500 }),
              ]).catch(() => {})
            : undefined
          session.popup = true
          try {
            if (op === 'search') {
              guard(
                current.role === 'search' &&
                  typeof a.text === 'string' &&
                  a.text.trim() &&
                  a.text.length <= 180 &&
                  !/[\x00-\x1f]|password|验证码|口令|密码/i.test(a.text),
                '请在搜索框输入普通关键词',
              )
              await page.waitForLoadState('load', { timeout: 2400 }).catch(() => {})
              await ref.el.fill(a.text)
              await ref.el.press('Enter')
            } else {
              guard(current.role !== 'search', '搜索框请使用 search')
              await ref.el.click({ timeout: 4500 })
            }
            if (arrived) await arrived
            if (session.page !== page)
              await session.page.waitForLoadState('domcontentloaded', { timeout: 11000 }).catch(() => {})
            await pause(450, undefined, { signal })
          } finally {
            session.popup = false
          }
        } else guard(op === 'read', '不支持的浏览器操作')
      }
      await Promise.all([...this.#refs.values()].map((x) => x.el.dispose().catch(() => {})))
      this.#refs.clear()
      await pause(320, undefined, { signal })
      const result = await this.read(session, a.screenshot === true, signal)
      if (!result.report.verifiedContent || (result.report.status ?? 0) >= 400)
        result.report.notice =
          'Content is not verified. Check the observed status and retry read or wait before reporting completion.'
      if (op === 'click' || op === 'search') {
        result.report.navigationObserved = result.report.url !== session.lastURL
        if (!result.report.navigationObserved)
          result.report.verify =
            'No navigation observed. Check visible content before reporting success. Do not assume a search was applied.'
      }
      session.lastURL = result.report.url
      return result
    } catch (e) {
      if (e instanceof DeskError) throw e
      throw new DeskError(
        signal.aborted
          ? '本机浏览器已停止'
          : '页面或目标暂时不可用。请用 read 核对当前页面，检查网络、浏览器和站点限制，不要重复点击。',
      )
    } finally {
      signal.removeEventListener('abort', stop)
      if (!this.#disposed) this.#timer = setTimeout(() => this.close(), 15 * 60000).unref()
      this.#busy = false
    }
  }
}
