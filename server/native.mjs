import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join, basename } from 'node:path'
import { generateKeyPairSync, createPrivateKey, createPublicKey, sign } from 'node:crypto'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { commandEnv } from './commands.mjs'
import { invalidName } from '../shared/paths.mjs'
import { promisify } from 'node:util'
import { WebSocket } from 'ws'
import {
  psEnv,
  psBinary,
  validateFolder,
  loadExtensions,
  localEnvironment,
  scanTools,
  listLocal,
} from './codex.mjs'
import { guard, DeskError, same, safeMessage, secret, cleanName } from './security.mjs'
import { LocalTurn } from './companion.mjs'
import { createPeer } from './rtc.mjs'
import { devicePlugins, selectPlugins } from './device-plugins.mjs'
import { localSkills, selectedGuidance, previewText as readLocal } from './workspace.mjs'
import { TurnRunner } from './tasks.mjs'
import { send, errorFrame, listen } from './hub.mjs'
import { createEntry, describeProject } from './project.mjs'
import { status, gitDiff } from './git.mjs'
import { connectRelay, parseLink } from '../shared/relay.mjs'
import { RelaySocket } from './relay-socket.mjs'

export function readDeviceKey(dir) {
  const path = join(dir, 'device.pem')
  if (!existsSync(path)) {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    writeFileSync(path, privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600, flag: 'wx' })
  }
  return createPrivateKey(readFileSync(path))
}
export function deviceAuth(key, nonce, info) {
  const pub = createPublicKey(key).export({ format: 'der', type: 'spki' }).toString('base64url')
  return {
    type: 'auth',
    kind: 'native',
    pub,
    sig: sign('sha256', Buffer.from('relaydesk/1/' + nonce + '/' + pub), {
      key,
      dsaEncoding: 'ieee-p1363',
    }).toString('base64url'),
    protocol: 2,
    name: info.name,
    code: info.code || '',
  }
}
const exec = promisify(execFile)
async function chooseFolder() {
  const opts = { windowsHide: true, encoding: 'utf8', timeout: 120000, maxBuffer: 4096 }
  try {
    if (process.platform === 'win32') {
      const script =
        "[Console]::OutputEncoding=[Text.Encoding]::UTF8; Add-Type -AssemblyName System.Windows.Forms; $f=[System.Windows.Forms.FolderBrowserDialog]::new(); $f.Description='Relaydesk · 选择本机项目目录'; $f.ShowNewFolderButton=$true; $owner=[System.Windows.Forms.Form]::new(); $owner.TopMost=$true; if($f.ShowDialog($owner) -eq 'OK'){Write-Output $f.SelectedPath};$owner.Dispose();$f.Dispose()"
      return (
        await exec(
          psBinary(),
          [
            '-NoProfile',
            '-STA',
            '-NonInteractive',
            '-EncodedCommand',
            Buffer.from(script, 'utf16le').toString('base64'),
          ],
          { ...opts, env: psEnv() },
        )
      ).stdout.trim()
    }
    if (process.platform === 'darwin')
      return (
        await exec('osascript', ['-e', 'POSIX path of (choose folder with prompt "Relaydesk")'], opts)
      ).stdout.trim()
    return (
      await exec('zenity', ['--file-selection', '--directory', '--title=Relaydesk'], opts)
    ).stdout.trim()
  } catch {
    throw new DeskError('文件夹选择已取消或不可用，也可以粘贴绝对路径')
  }
}
export function checkEndpoint(raw, custom = '', gatewayPort = 43792) {
  let url
  try {
    url = new URL(raw)
  } catch {
    throw new DeskError('请粘贴主机生成的完整配对链接')
  }
  guard(
    !url.username && !url.password && !url.search && url.pathname === '/' && url.origin !== 'null',
    '配对链接格式不正确',
  )
  const local = url.origin === 'http://127.0.0.1:' + gatewayPort
  const quick = /^https:\/\/[a-z0-9-]{5,100}\.trycloudflare\.com$/.test(url.origin)
  guard(
    local || quick || (custom && url.protocol === 'https:' && url.origin === custom),
    '请使用自己的主机地址。自定义域名需在连接器中显式配置',
  )
  return url.origin
}
export { readLocal }

// The hub never speaks the authenticated local UI protocol. A model request
// can reach only the bounded LocalTurn created for this device's active task.
export class NativeSession {
  constructor(ws, opts) {
    this.ws = ws
    this.opts = opts
    this.owner = !!opts.hub
    this.rpc = null
    this.models = []
    this.bindings = new Map()
    this.retries = 0
    this.scope = secret(15)
    this.expires = setTimeout(() => ws.close(1008), 10000)
    this.alive = true
    ws.once('close', () => this.dispose())
    listen(ws, (m) => this.receive(m))
    send(ws, { type: 'local', role: this.owner ? 'owner' : 'client' })
  }
  emit(m) {
    if (this.alive) send(this.ws, m)
  }
  refreshTools() {
    if (this.scanning) return
    this.scanning = true
    void scanTools()
      .then((info) => {
        if (this.alive && this.auth)
          this.emit({ type: 'deviceInfo', info: this.cwd ? describeProject(this.cwd) : info })
      })
      .catch(() => this.emit({ type: 'deviceInfo', info: { ...localEnvironment(), scanning: false } }))
      .finally(() => {
        this.scanning = false
      })
  }
  async init() {
    if (this.owner) {
      await this.opts.hub.account()
      this.models = this.opts.hub.modelInfo.models
    }
    this.emit({
      type: 'environment',
      info: this.cwd ? describeProject(this.cwd) : localEnvironment(),
      models: this.models,
      ready: this.owner || !!this.linked,
    })
    this.refreshTools()
  }
  async ownerEngine() {
    guard(this.owner)
    if (!this.rpc) this.rpc = this.opts.newRpc()
    await this.rpc.ready()
    const owner = await this.opts.hub.account()
    guard(this.alive && owner === this.rpc.account.identity, '主机登录状态已更改')
    if (!this.runner)
      this.runner = new TurnRunner({
        rpc: this.rpc,
        web: false,
        identity: owner,
        canRun: () => this.alive && !!this.opts.hub.modelInfo,
        emit: (m) => this.emit(m),
      })
  }
  async receive(m) {
    if (!this.auth) {
      if (m.type !== 'localAuth' || !same(m.secret, this.opts.secret)) {
        this.ws.close(1008, 'Local sign-in required')
        return
      }
      clearTimeout(this.expires)
      this.auth = true
      if (this.owner && m.adminUI === true && this.opts.hub.takeInviteIntent())
        this.emit({ type: 'showInvite' })
      if (this.owner) this.opts.hub.registerAdmin(this.ws)
      this.emit({
        type: 'localReady',
        role: this.owner ? 'owner' : 'client',
        saved: this.opts.saved?.() || null,
      })
      await this.init()
      return
    }
    if (m.type === 'shutdown' && !this.owner) {
      this.opts.shutdown()
      return
    }
    if (m.type === 'admin') {
      guard(this.owner, '仅限主机管理员')
      if (m.action === 'tunnel') {
        await this.opts.tunnel.toggle(m.enable === true)
        return
      }
      if (m.action === 'shutdown') {
        this.opts.shutdown()
        return
      }
      return this.opts.hub.adminAction(this.ws, m)
    }
    if (m.type === 'retry') {
      await this.init()
      return
    }
    if (m.type === 'connect') {
      guard(!this.owner && !this.remote, '已在连接主机')
      this.cancelRetry()
      this.connect(m)
      return
    }
    if (m.type === 'disconnect' && !this.owner) {
      this.unlink(true)
      return
    }
    if (m.type === 'stop') {
      if (this.queued) {
        if (!this.queued.started) {
          this.unlink(false, '上传已取消', true)
          return
        }
        this.queued.stop()
        if (this.remote && this.linked) send(this.remote, { type: 'stop' })
        this.stopTimeout = setTimeout(() => {
          if (this.queued) this.unlink(false, '停止等待超时，已断开', true)
        }, 10000)
      }
      if (this.runner) await this.runner.stop()
      return
    }
    guard(this.owner || this.linked, '请先与主机配对')
    if (m.type === 'folder') {
      guard(!this.runner?.run && !this.queued && !this.choosing, '请先完成当前操作')
      this.choosing = true
      let raw
      try {
        raw = m.path || (await chooseFolder())
      } finally {
        this.choosing = false
      }
      if (!raw) {
        this.emit({ type: 'cancelFolder' })
        return
      }
      let cwd = validateFolder(raw)
      guard(!this.runner?.run && !this.queued, '请先停止当前任务')
      guard(this.alive && (this.owner || this.linked), '设备已断开')
      if (m.newName !== undefined) {
        guard(
          typeof m.newName === 'string' &&
            m.newName.trim() &&
            !invalidName.test(m.newName) &&
            !m.newName.includes('/'),
          '项目名应为单个文件夹名',
        )
        createEntry(cwd, { path: m.newName, folder: true })
        cwd = validateFolder(join(cwd, m.newName))
      }
      this.cwd = cwd
      this.scope = secret(15)
      this.emit({ type: 'folder', path: cwd, name: basename(cwd), entries: listLocal(cwd) })
      if (this.runner) this.runner.bindings.clear()
      await this.extensions()
      return
    }
    if (m.type === 'extensions') {
      await this.extensions()
      return
    }
    if (m.type === 'selfTest') {
      guard(
        !this.owner &&
          this.cwd &&
          this.cwd === m.scope &&
          !this.choosing &&
          !this.testing &&
          !this.queued,
        '请先选择一个空闲的本机项目',
      )
      const cwd = validateFolder(this.cwd)
      this.testing = true
      try {
        const entry = fileURLToPath(new URL('check-device.mjs', import.meta.url))
        const { stdout } = await exec(process.execPath, [entry], {
          cwd,
          windowsHide: true,
          env: commandEnv(),
          timeout: 10000,
          maxBuffer: 12000,
        })
        const report = JSON.parse(stdout)
        guard(validateFolder(report.cwd) === cwd && this.cwd === cwd, '当前目录已变更')
        this.emit({
          type: 'selfTest',
          scope: cwd,
          info: report.os + ' · ' + report.arch + ' · Node.js ' + report.runtime,
        })
      } catch {
        throw new DeskError('本机自检失败。请检查文件夹是否可写、磁盘空间和程序运行权限')
      } finally {
        this.testing = false
      }
      return
    }
    if (m.type === 'create') {
      guard(
        this.cwd && m.scope === this.cwd && !this.choosing && !this.queued && !this.runner?.run,
        '请先停止任务并选择项目',
      )
      const path = createEntry(this.cwd, m)
      this.emit({ type: 'created', path })
      this.emit({
        type: 'environment',
        info: describeProject(this.cwd),
        models: this.models,
        ready: true,
      })
      return
    }
    if (m.type === 'list') {
      guard(this.cwd)
      this.emit({ type: 'list', path: m.path, entries: listLocal(this.cwd, m.path) })
      return
    }
    if (m.type === 'git' || m.type === 'gitDiff') {
      guard(this.cwd)
      const cwd = this.cwd
      const result =
        m.type === 'git'
          ? { type: 'git', state: await status(cwd) }
          : { type: 'preview', path: m.path, diff: true, text: await gitDiff(cwd, m.path) }
      if (cwd === this.cwd) this.emit(result)
      return
    }
    if (m.type === 'read') {
      guard(this.cwd)
      this.emit({ type: 'preview', path: m.path, text: readLocal(this.cwd, m.path) })
      return
    }
    if (m.type === 'answer') {
      if (!this.owner) {
        guard(this.queued, '本机任务已结束')
        await this.queued.answer(m)
        return
      }
      guard(this.runner)
      this.runner.answer(m)
      return
    }
    guard(m.type === 'start', '未知本机操作')
    guard(!this.runner?.run && !this.queued && !this.choosing, '当前设备正忙')
    guard(this.cwd && m.task?.scope === this.cwd, '请打开要运行任务的本机项目')
    if (this.owner) {
      await this.ownerEngine()
      guard(this.cwd === m.task.scope, '项目已变更')
      await this.runner.start(m.task, this.cwd)
      return
    }
    guard(this.linked && this.remote?.readyState === WebSocket.OPEN, '主机已离线')
    guard(['agent', 'review', 'ask', 'plan'].includes(m.task.mode), '任务模式无效')
    const { chat, context, prompt, files, mode, model, effort, memory } = m.task
    const { skills, tools, guidance } = selectPlugins(m.task.extensions || [], this.bindings, mode)
    const skill = selectedGuidance(
      skills,
      this.bindings,
      [m.task.skill, guidance].filter(Boolean).join('\n'),
    )
    const info = localEnvironment()
    const hint =
      'Local runtime: ' +
      info.os +
      '; detected tools: ' +
      [...new Set(['node', ...info.tools])].join(', ') +
      '.'
    const task = {
      chat,
      context,
      prompt,
      files,
      mode,
      model,
      effort,
      skill,
      project: true,
      scope: this.scope,
      plugins: tools.size > 0,
      memory: [hint, typeof memory === 'string' ? memory : ''].filter(Boolean).join('\n'),
    }
    const turn = (this.queued = new LocalTurn({
      cwd: this.cwd,
      mode,
      tools,
      emit: (x) => this.emit(x),
      send: (x) => {
        if (this.queued === turn && this.linked && turn.active) send(this.remote, x)
      },
    }))
    send(this.remote, { type: 'start', task, trace: turn.trace })
    this.watchStart(turn)
  }
  watchStart(turn) {
    clearTimeout(this.startTimeout)
    this.startTimeout = setTimeout(() => {
      if (this.queued === turn && !turn.started) this.unlink(false, '请求未获主机确认，已停止发送', true)
    }, 120000)
  }
  finishRemote() {
    this.lastPending = undefined
    clearTimeout(this.startTimeout)
    clearTimeout(this.stopTimeout)
    this.queued?.stop()
    this.queued = null
  }
  async extensions() {
    if (!this.owner) {
      const { bindings, entries, warnings } = devicePlugins(
        this.cwd,
        this.opts.pluginFile,
        localSkills(this.cwd),
      )
      this.bindings = bindings
      this.emit({ type: 'extensions', entries, warnings })
      this.emit({ type: 'deviceInfo', info: this.cwd ? describeProject(this.cwd) : localEnvironment() })
      return
    }
    await this.ownerEngine()
    const cwd = this.cwd || this.rpc.cwd
    const { bindings, entries, warnings } = await loadExtensions(this.rpc, cwd)
    if ((this.cwd || this.rpc.cwd) !== cwd || !this.alive) return
    this.runner.bindings = bindings
    this.emit({ type: 'extensions', entries, warnings })
    this.emit({ type: 'deviceInfo', info: this.cwd ? describeProject(this.cwd) : localEnvironment() })
  }
  cancelRetry() {
    clearTimeout(this.retryTimer)
    this.retries = 0
    this.resume = null
    this.firstTry = null
  }
  connect(m) {
    const relay = parseLink(m.url).relay
    const origin = relay
      ? m.url.split('#')[0] + '#relay=' + relay
      : checkEndpoint(m.url, this.opts.custom, this.opts.gatewayPort)
    const name = cleanName(m.name)
    const key = this.opts.deviceKey
    if (m.code && !this.resume) this.firstTry = { url: origin, name, code: m.code }
    if (!m.code && this.opts.saved?.()?.url === origin) this.resume = { url: origin, name }
    const remote = (this.remote = relay
      ? connectRelay(relay, RelaySocket)
      : new WebSocket(origin.replace(/^http/, 'ws') + '/connect', {
          origin: 'http://127.0.0.1:' + this.opts.port,
          handshakeTimeout: 12000,
          maxPayload: 12582912,
          perMessageDeflate: false,
          followRedirects: false,
        }))
    this.lastBeat = Date.now()
    this.watch = setInterval(() => {
      if (Date.now() - this.lastBeat > (this.queued ? 33000 : 51000))
        this.unlink(false, '主机响应超时，当前任务已停止', true)
    }, 2000)
    remote.on('ping', () => {
      if (this.remote === remote) this.lastBeat = Date.now()
    })
    remote.on('receipt', () => {
      if (this.remote === remote) this.lastBeat = Date.now()
    })
    remote.on('outgoing', (remaining) => {
      if (this.remote === remote && this.queued && !this.queued.started) {
        if (remaining > 0 && (this.lastPending === undefined || this.lastPending > remaining)) {
          this.lastPending = remaining
          this.watchStart(this.queued)
        }
        this.emit({ type: 'sending', remaining })
      }
    })
    remote.on('route', (path) => {
      if (this.remote === remote) this.emit({ type: 'route', path })
    })
    remote.on('error', () => {
      if (this.remote === remote) this.unlink(false, '无法连接主机，请检查主机地址或网络', true)
    })
    remote.on('close', () => {
      if (this.remote === remote) this.unlink(false, '主机连接已断开', true)
    })
    remote.on('message', async (bytes) => {
      if (this.remote !== remote || !this.alive) return
      try {
        this.lastBeat = Date.now()
        const x = JSON.parse(bytes.toString())
        if (x.type === 'challenge' && !this.linked) {
          guard(typeof x.nonce === 'string' && x.nonce.length === 43)
          this.firstTry = null
          send(remote, deviceAuth(key, x.nonce, { name, code: m.code }))
          m.code = ''
        } else if (x.type === 'pending') {
          this.emit({ type: 'pending', check: x.check })
        } else if (x.type === 'ready' && x.kind === 'native' && !this.linked) {
          guard(x.protocol === 2 && Array.isArray(x.models) && x.models.length, '请升级主机到免登录版本')
          this.linked = true
          this.retries = 0
          this.resume = { url: origin, name }
          this.opts.save?.(this.resume)
          this.models = x.models
          this.emit({ type: 'ready', kind: 'native', device: x.device, models: x.models })
          remote.enableBulk?.()
          if (process.env.RELAYDESK_DIRECT !== 'off') remote.enableDirect?.(createPeer)
        } else if (x.type === 'denied') {
          this.unlink(false, x.reason || '未获授权', x.retry === true)
        } else if (x.type === 'error') {
          if (this.queued) {
            this.finishRemote()
            if (x.at === 'answer') send(remote, { type: 'stop' })
          }
          this.emit({
            type: 'error',
            at: 'start',
            reason: String(x.reason || '任务未获主机接受').slice(0, 180),
          })
        } else if (this.linked && this.queued && x.trace === this.queued.trace) {
          if (x.type === 'interrupt') {
            this.queued.stop()
            this.emit({ type: 'activity', label: '主机正在停止任务' })
          } else if (x.type === 'done') {
            this.finishRemote()
            this.emit({
              type: 'done',
              reason: typeof x.reason === 'string' ? x.reason.slice(0, 240) : '',
              status: x.status,
              tokens: Number.isSafeInteger(x.tokens) ? x.tokens : 0,
            })
          } else await this.queued.receive(x)
        }
      } catch (e) {
        if (this.remote === remote)
          this.unlink(false, e instanceof DeskError ? safeMessage(e) : '主机返回了无效数据')
      }
    })
  }
  unlink(forget = false, reason = '已断开主机', recover = false) {
    const old = this.remote
    this.remote = null
    clearInterval(this.watch)
    this.linked = false
    this.finishRemote()
    if (old) {
      if (old.readyState === WebSocket.OPEN) {
        old.close()
        setTimeout(() => {
          if (old.readyState !== WebSocket.CLOSED) old.terminate()
        }, 1200).unref()
      } else old.terminate()
    }
    if (forget) this.opts.save?.(null)
    if (!forget && recover && this.alive && (this.resume || (this.firstTry && this.retries < 2))) {
      const ms = Math.round(
        Math.min(20000, 1000 * 2 ** Math.min(5, this.retries++)) + Math.random() * 750,
      )
      this.emit({ type: 'retrying', reason, ms })
      clearTimeout(this.retryTimer)
      this.retryTimer = setTimeout(() => {
        const data = this.resume || this.firstTry
        if (data && !this.remote && this.alive) {
          try {
            this.connect({ ...data })
          } catch {
            this.unlink(false, '无法恢复连接，请重新配对')
          }
        }
      }, ms)
      return
    }
    this.cancelRetry()
    this.emit({ type: 'denied', reason })
  }
  dispose() {
    if (!this.alive) return
    this.alive = false
    clearTimeout(this.expires)
    this.unlink()
    if (this.runner) void this.runner.dispose()
    else this.rpc?.close()
  }
}
