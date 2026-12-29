import { release } from '../shared/release.mjs'
import { imageOptions } from './image-job.mjs'
import { temporaryLogs } from './runtime-logs.mjs'
import { spawn, execFileSync, execFile } from 'node:child_process'
import { statSync } from 'node:fs'
import { delimiter, join, isAbsolute } from 'node:path'
import { platform, arch } from 'node:os'
import { createInterface } from 'node:readline'
import { EventEmitter } from 'node:events'
import { DeskError, guard, sha, secret } from './security.mjs'

import { psEnv, psBinary } from './environment.mjs'
export * from './environment.mjs'

function checkBinary(f) {
  if (!f || !isAbsolute(f)) return false
  try {
    return statSync(f).isFile()
  } catch {
    return false
  }
}
export function codexPath() {
  if (process.env.RELAYDESK_CODEX && checkBinary(process.env.RELAYDESK_CODEX))
    return process.env.RELAYDESK_CODEX
  const win = process.platform === 'win32'
  if (win) {
    try {
      const app = execFileSync(
        psBinary(),
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          '[Console]::OutputEncoding=[Text.Encoding]::UTF8; (Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1).InstallLocation',
        ],
        {
          env: psEnv(),
          encoding: 'utf8',
          windowsHide: true,
          timeout: 8000,
          stdio: ['ignore', 'pipe', 'ignore'],
        },
      ).trim()
      const binary = join(app, 'app', 'resources', 'codex.exe')
      if (app && checkBinary(binary)) return binary
    } catch {}
  }
  const binary = win ? 'codex.exe' : 'codex'
  const roots = (process.env.PATH || '').split(delimiter).filter((x) => isAbsolute(x))
  const candidates = [
    ...(platform() === 'darwin' ? ['/Applications/Codex.app/Contents/Resources/codex'] : []),
    ...roots.map((d) => join(d, binary)),
  ]
  if (win) {
    candidates.push(
      join(
        process.env.LOCALAPPDATA || '',
        'Relaydesk',
        'codex-0.180.0',
        'package',
        'vendor',
        'x86_64-pc-windows-msvc',
        'bin',
        'codex.exe',
      ),
    )
    const pkg = join(process.env.APPDATA || '', 'npm/node_modules/@openai/codex')
    const name = arch() === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc'
    for (const dir of [pkg, join(pkg, 'node_modules/@openai/codex-win32-' + arch())])
      for (const sub of ['codex', 'bin']) candidates.push(join(dir, 'vendor', name, sub, binary))
  }
  return candidates.find(checkBinary)
}

function modelEnv() {
  const env = { ...process.env }
  for (const k of Object.keys(env))
    if (
      /^(OPENAI_API_KEY|OPENAI_BASE_URL|CODEX_API_KEY|CODEX_ACCESS_TOKEN|RELAYDESK_.+|VERCEL_ACCESS_TOKEN|GH_TOKEN|GITHUB_TOKEN|SUPABASE_ACCESS_TOKEN|CODEX_GITHUB_MCP_TOKEN|NODE_OPTIONS)$/i.test(
        k,
      )
    )
      delete env[k]
  return env
}
export class CodexProcess extends EventEmitter {
  #proc
  #pending = new Map()
  #seq = 0
  #init
  account = null
  models = []
  constructor({ exe, cwd, logDir, imageArgs }) {
    super()
    this.imageArgs = imageArgs
    this.exe = exe
    this.cwd = cwd
    this.logDir = logDir
  }
  async imageProcess() {
    guard(!this.imageArgs, '生图任务不可嵌套')
    const { config } = await this.call('config/read', { includeLayers: false, excludeOrigins: true })
    guard(config.features?.image_generation !== false, '主机的官方图片生成功能已关闭')
    return new CodexProcess({
      exe: this.exe,
      cwd: this.cwd,
      logDir: this.logDir,
      imageArgs: imageOptions(config),
    })
  }
  get running() {
    return !!this.#proc
  }
  async ready() {
    if (!this.#init)
      this.#init = this.#start().catch((e) => {
        this.close()
        throw e
      })
    return this.#init
  }
  async #start() {
    if (this.exe && !checkBinary(this.exe)) this.exe = codexPath()
    guard(this.exe, '未找到官方 Codex。请安装或更新 Codex 桌面版或 CLI')
    const env = modelEnv()
    const args = ['app-server', '--listen', 'stdio://', '--forced-login-method', 'chatgpt']
    const logs = this.logDir ? temporaryLogs(this.logDir) : null
    if (logs) args.push('--log-dir', logs.path)
    if (this.imageArgs) args.push(...this.imageArgs)
    const p = (this.#proc = spawn(this.exe, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env,
      cwd: this.cwd,
      windowsHide: true,
      shell: false,
    }))
    if (logs) p.once('close', logs.cleanup)
    p.stderr.resume()
    const onExit = () => {
      if (this.#proc === p) this.close()
    }
    p.once('error', onExit)
    p.once('close', onExit)
    p.stdin.on('error', onExit)
    const lines = createInterface({ input: p.stdout, crlfDelay: Infinity })
    lines.on('line', (line) => {
      if (this.#proc !== p) return
      let m
      try {
        m = JSON.parse(line)
      } catch {
        return
      }
      if (m.id !== undefined && !m.method) {
        const task = this.#pending.get(m.id)
        if (!task) return
        this.#pending.delete(m.id)
        clearTimeout(task.timer)
        if (m.error) {
          const e = new DeskError(task.method + ' 未完成，请检查 Codex 版本、权限或网络')
          e.rpcCode = m.error.code
          // Never forward raw upstream errors, paths, instructions or tokens.
          if (/usage limit|quota|rate.limit/i.test(m.error.message))
            e.message = '已达到订阅用量限制，请稍后再试'
          if (/sandbox|permissions/i.test(m.error.message))
            e.message = '本机 Codex 沙箱未就绪，请先在官方客户端完成环境设置'
          if (/unauthorized|authenticat|not logged|sign in/i.test(m.error.message))
            e.message = '请在本机官方 Codex 中重新登录 ChatGPT'
          task.reject(e)
        } else task.resolve(m.result)
      } else if (m.method) this.emit('event', m)
    })
    await this.call('initialize', {
      clientInfo: { name: 'relaydesk', title: 'Relaydesk', version: release },
      capabilities: { experimentalApi: true, requestAttestation: false },
    })
    this.send({ method: 'initialized', params: {} })
    await this.refresh()
    return this
  }
  async refresh() {
    const { account, userId } = await this.call('account/read', { refreshToken: false })
    guard(account?.type === 'chatgpt', '请先在本机官方 Codex 中用 ChatGPT 登录个人账号')
    const ident = (account.email || userId || '').trim().toLowerCase()
    guard(ident, '无法核实当前登录账号')
    const identity = sha('relaydesk:account:' + ident)
    guard(!this.account || this.account.identity === identity, '登录账号已变更，请重启工作台并重新配对')
    this.account = { identity, plan: account.planType || 'ChatGPT' }
    if (!this.models.length) {
      const [res, capabilities] = await Promise.all([
        this.call('model/list', { limit: 100, includeHidden: false }),
        this.call('modelProvider/capabilities/read', {}, 4500).catch(() => ({})),
      ])
      this.models = res.data
        .filter((x) => !x.hidden && (x.inputModalities || ['text']).includes('text'))
        .map((x) => ({
          id: x.model,
          label: x.displayName || x.model,
          efforts: x.supportedReasoningEfforts
            .map((i) => i.reasoningEffort)
            .filter((i) => !['persistent'].includes(i)),
          effort: x.defaultReasoningEffort,
          images: x.inputModalities?.includes('image') ?? true,
          imageGeneration: capabilities.imageGeneration === true,
          default: x.isDefault,
        }))
      guard(this.models.length, '未能取得可用模型')
    }
    return this.account
  }
  // Independent official CLI status sees a logout even if an existing
  // app-server is still holding a previously valid session in memory.
  async checkLogin() {
    const check = () =>
      new Promise((done) => {
        execFile(
          this.exe,
          ['login', 'status'],
          {
            cwd: this.cwd,
            env: modelEnv(),
            timeout: 8000,
            encoding: 'utf8',
            windowsHide: true,
            maxBuffer: 16384,
          },
          (err, out, diag) => {
            if (err?.killed || ['EAGAIN', 'ETIMEDOUT', 'EBUSY'].includes(err?.code)) return done(null)
            done(!err && /chatgpt/i.test(out + diag))
          },
        )
      })
    // Retry a transient process/timeout failure once. A confirmed logout or
    // changed identity always fails closed, without a retry grace period.
    let signedIn = await check()
    if (signedIn === null) signedIn = await check()
    guard(signedIn !== null, '主机暂时无法核实 Codex 登录状态')
    guard(signedIn, '请在主机的官方 Codex 重新登录 ChatGPT')
    return this.refresh()
  }
  async usage() {
    const res = await this.call('account/rateLimits/read', {}, 10000)
    const limits = res.rateLimitsByLimitId?.codex || res.rateLimits
    return [limits?.primary, limits?.secondary]
      .filter(Boolean)
      .map((r) => ({ used: r.usedPercent, mins: r.windowDurationMins, reset: r.resetsAt }))
  }
  call(method, params = {}, timeout = 30000) {
    return new Promise((resolve, reject) => {
      guard(this.#proc, 'Codex 服务已断开，请重新连接')
      const id = ++this.#seq
      const timer = setTimeout(() => {
        this.#pending.delete(id)
        reject(new DeskError(method + ' 响应超时'))
      }, timeout)
      this.#pending.set(id, { method, resolve, reject, timer })
      this.send({ id, method, params })
    })
  }
  send(data) {
    if (this.#proc?.stdin.writable) this.#proc.stdin.write(JSON.stringify(data) + '\n')
  }
  close() {
    const p = this.#proc
    this.#proc = null
    this.#init = null
    this.models = []
    for (const { reject, timer } of this.#pending.values()) {
      clearTimeout(timer)
      reject(new DeskError('本机 Codex 已断开，请核对版本与登录状态'))
    }
    this.#pending.clear()
    if (p) {
      try {
        p.stdin.end()
        p.stdout.destroy()
        p.stderr.destroy()
        const timer = setTimeout(() => {
          if (p.exitCode === null) p.kill()
        }, 2100)
        timer.unref()
        p.once('exit', () => clearTimeout(timer))
      } catch {}
      this.emit('closed')
    }
  }
}

export async function loadExtensions(rpc, cwd) {
  const [s, p] = await Promise.allSettled([
    rpc.call('skills/list', { cwds: [cwd] }, 30000),
    rpc.call('plugin/list', { cwds: [cwd], forceRefetch: false }, 30000),
  ])
  const data = s.status === 'fulfilled' ? s.value.data : []
  const plugins = p.status === 'fulfilled' ? p.value.marketplaces.flatMap((m) => m.plugins) : []
  const bindings = new Map()
  const entries = []
  for (const skill of data.flatMap((t) => t.skills || [])) {
    if (!skill.enabled || !skill.path) continue
    const id = secret(12)
    bindings.set(id, { type: 'skill', name: skill.name, path: skill.path })
    entries.push({
      id,
      name: skill.name,
      kind: 'skill',
      description: (skill.shortDescription || skill.description || '').slice(0, 160),
      enabled: true,
    })
  }
  const seen = new Set()
  for (const plugin of plugins) {
    if (!plugin.installed || seen.has(plugin.id)) continue
    seen.add(plugin.id)
    const id = secret(12)
    if (plugin.enabled)
      bindings.set(id, { type: 'mention', name: plugin.name, path: 'plugin://' + plugin.id })
    entries.push({
      id,
      name: plugin.interface?.displayName || plugin.name,
      kind: 'plugin',
      description: (plugin.interface?.shortDescription || '').slice(0, 160),
      enabled: plugin.enabled,
    })
  }
  return {
    bindings,
    entries,
    warnings: [
      ...(s.status === 'rejected' ? ['技能清单读取失败'] : []),
      ...(p.status === 'rejected' ? ['插件清单读取失败'] : []),
    ],
  }
}
