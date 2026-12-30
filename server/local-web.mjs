// Exercise a local development server in a fresh browser. No attachment to
// an existing session, no code from the model and no permanent profile.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { guard, DeskError } from './guards.mjs'
import { commandEnv, redactOutput } from './commands.mjs'
const sensitive =
  /password|passcode|authenticat|sign[- ]?(?:in|out)|log[- ]?in|credential|secret|api.?key|token|billing|payment|purchase|delete|submit|口令|密码|登录|注销|付款|购买|确认支付|密钥|验证码|删除|上传|发送|提交/i
const clean = (s) =>
  typeof s === 'string' &&
  s.length <= 260 &&
  !/[\0-\x1f\u202a-\u202e\u2066-\u2069]/.test(s) &&
  !sensitive.test(s)
const ports = new Set([2375, 2376, 3306, 5432, 6379, 9222, 9229, 27017, 43791, 43792, 43793])
export function webPlan(a) {
  guard(
    clean(a.url) && /^http:\/\/(?:127\.0\.0\.1|localhost):\d{4,5}(?:\/[^#?]*)?$/.test(a.url),
    '仅可验证本机开发页面。请提供不含参数的 http://localhost:端口/路径',
  )
  let url
  try {
    url = new URL(a.url)
  } catch {
    throw new DeskError('无效的本机网址')
  }
  guard(
    Number(url.port) >= 1024 &&
      !ports.has(Number(url.port)) &&
      !url.username &&
      !url.password &&
      !url.hash &&
      !url.search,
    '不允许访问此端口或带凭据的地址',
  )
  const steps = a.steps ?? []
  guard(Array.isArray(steps) && steps.length <= 8, '一次验证最多八个动作')
  const labels = { click: '点击按钮', fill: '填写文本框', expect: '检查可见文字' }
  const action = steps.map((s) => {
    guard(
      s &&
        Object.hasOwn(labels, s.action) &&
        clean(s.label) &&
        s.label.trim() &&
        clean(s.value ?? '') &&
        (s.action === 'fill' || !s.value),
      '仅支持普通文本框、按钮和可见文字，不支持敏感操作',
    )
    return { action: s.action, label: s.label, value: s.value || '' }
  })
  const viewport = a.mobile === true ? { width: 390, height: 820 } : { width: 1366, height: 820 }
  const screenshot = a.screenshot === true
  const display = [
    url.href,
    viewport.width + ' × ' + viewport.height,
    ...action.map(
      (s) =>
        labels[s.action] +
        ' ' +
        JSON.stringify(s.label) +
        (s.action === 'fill' ? ' ← ' + JSON.stringify(s.value) : ''),
    ),
    screenshot ? '返回页面文字、错误及一张可视区域截图' : '返回页面文字和错误（不截图）',
  ].join('\n')
  return { url: url.href, origin: url.origin, viewport, action, screenshot, display }
}
export function executable(chromium, choice = 'auto') {
  let paths = []
  if (process.platform === 'win32') {
    for (const dir of [
      process.env.ProgramFiles,
      process.env['ProgramFiles(x86)'],
      process.env.LOCALAPPDATA,
    ].filter(Boolean))
      for (const rel of [
        'Microsoft/Edge/Application/msedge.exe',
        'Google/Chrome/Application/chrome.exe',
      ])
        paths.push(join(dir, rel))
  } else if (process.platform === 'darwin')
    paths = [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    ]
  else
    paths = [
      '/usr/bin/chromium',
      '/usr/bin/google-chrome',
      '/usr/bin/chromium-browser',
      '/usr/bin/microsoft-edge',
    ]
  if (choice !== 'auto') {
    const file = paths.find((p) => existsSync(p) && (choice === 'edge' ? /edge/i : /chrome/i).test(p))
    guard(file, '未找到指定浏览器，请在本机安装该浏览器或改用自动选择')
    return file
  }
  return paths.find((p) => existsSync(p)) || chromium.executablePath()
}
export async function checkWeb(plan, signal) {
  signal.throwIfAborted()
  const { chromium } = await import('playwright-core')
  const file = executable(chromium)
  guard(existsSync(file), '未找到本机 Edge、Chrome 或 Chromium。请先安装可用浏览器。')
  signal.throwIfAborted()
  let browser
  const stop = () => {
    void browser?.close().catch(() => {})
  }
  signal.addEventListener('abort', stop, { once: true })
  let expired = false,
    redirected = false
  const timer = setTimeout(() => {
    expired = true
    stop()
  }, 45000)
  try {
    browser = await chromium.launch({
      headless: true,
      chromiumSandbox: true,
      executablePath: file,
      env: commandEnv(),
      timeout: 14000,
    })
    signal.throwIfAborted()
    const ctx = await browser.newContext({
      viewport: plan.viewport,
      acceptDownloads: false,
      serviceWorkers: 'block',
      permissions: [],
    })
    let blocked = 0
    const diagnostics = [],
      steps = []
    const record = (type, text) => {
      if (diagnostics.length < 15) diagnostics.push({ type, text: redactOutput(text.slice(0, 360)) })
    }
    // Browser redirects can skip route handlers. Fetch one hop only and
    // reject redirects here, before Chromium can follow an unreviewed URL.
    await ctx.route('**/*', async (route) => {
      const r = route.request()
      let response
      try {
        const u = new URL(r.url())
        if (
          !signal.aborted &&
          u.origin === plan.origin &&
          !u.username &&
          !u.password &&
          ['GET', 'HEAD'].includes(r.method()) &&
          !sensitive.test(decodeURIComponent(u.pathname)) &&
          !['eventsource', 'websocket'].includes(r.resourceType())
        ) {
          response = await route.fetch({ maxRedirects: 0, timeout: 12000 })
          if (![301, 302, 303, 307, 308].includes(response.status())) {
            await route.fulfill({ response })
            return
          }
          if (r.isNavigationRequest()) redirected = true
          record('redirect', '页面重定向已拦截，请提供最终的本机页面地址')
        }
      } catch {
        if (!signal.aborted) record('request', '本机资源加载失败，或地址不符合要求')
      } finally {
        await response?.dispose().catch(() => {})
      }
      blocked++
      await route.abort('blockedbyclient').catch(() => {})
    })
    await ctx.routeWebSocket('**/*', (ws) => {
      blocked++
      void ws.close().catch(() => {})
    })
    const page = await ctx.newPage()
    ctx.on('page', (extra) => {
      if (extra !== page) void extra.close().catch(() => {})
    })
    page.setDefaultTimeout(3500)
    page.on('pageerror', (e) => record('error', e.message))
    page.on('console', (m) => {
      if (['warning', 'error'].includes(m.type())) record(m.type(), m.text())
    })
    page.on('response', (r) => {
      if (r.status() >= 400) record('http', r.status() + ' ' + new URL(r.url()).pathname)
    })
    page.on('dialog', (d) => void d.dismiss().catch(() => {}))
    const assertPage = async () => {
      signal.throwIfAborted()
      guard(new URL(page.url()).origin === plan.origin, '验证页离开了已确认的本机站点')
      guard(
        !(await page
          .locator(
            'input[type="password"],input[autocomplete="one-time-code"],input[autocomplete^="cc-"]',
          )
          .count()),
        '页面有密码或付款字段，已终止验证',
      )
    }
    const response = await page.goto(plan.url, { waitUntil: 'domcontentloaded', timeout: 12000 })
    await assertPage()
    for (const step of plan.action) {
      try {
        await assertPage()
        if (step.action === 'expect')
          await page.getByText(step.label, { exact: true }).first().waitFor({ state: 'visible' })
        else if (step.action === 'click')
          await page.getByRole('button', { name: step.label, exact: true }).click()
        else {
          const field = page.getByRole('textbox', { name: step.label, exact: true })
          const type = await field.getAttribute('type')
          guard(!type || ['text', 'search'].includes(type.toLowerCase()), '请选择普通输入框')
          await field.fill(step.value)
        }
        steps.push({ action: step.action, label: step.label, passed: true })
      } catch (e) {
        if (e instanceof DeskError) throw e
        steps.push({
          action: step.action,
          label: step.label,
          passed: false,
          note: '页面未提供唯一可用的控件，或没有显示预期文字。未重复执行。',
        })
        break
      }
    }
    await assertPage()
    const image = plan.screenshot
      ? await page.screenshot({ type: 'jpeg', quality: 80, timeout: 5500, animations: 'disabled' })
      : null
    const title = await page.title()
    const body = await page.locator('body').innerText()
    await assertPage()
    guard(!image || image.length <= 2000000, '本地页面截图过大，请切换为手机尺寸')
    return {
      report: {
        status: response?.status(),
        title: redactOutput(title.slice(0, 180)),
        viewport: plan.viewport,
        steps,
        diagnostics,
        blocked,
        content: redactOutput(body.slice(0, 12000)),
        truncated: body.length > 12000,
        checkedAt: new Date().toISOString(),
      },
      image: image ? 'data:image/jpeg;base64,' + image.toString('base64') : undefined,
    }
  } catch (e) {
    signal.throwIfAborted()
    if (e instanceof DeskError) throw e
    if (redirected) throw new DeskError('页面重定向已拦截，请直接使用最后的本机页面地址')
    throw new DeskError(
      expired
        ? '本机页面验证超时，浏览器已关闭'
        : browser
          ? '无法验证本机页面，请核对网址、开发服务和浏览器状态'
          : '本机独立浏览器启动失败。请检查 Edge、Chrome 或 Chromium 与系统沙箱支持。',
    )
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', stop)
    await browser?.close().catch(() => {})
  }
}
