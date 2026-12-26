import { readFileSync, writeFileSync, existsSync, statSync, realpathSync } from 'node:fs'
import { join, resolve, relative, basename, isAbsolute } from 'node:path'
import { generateKeyPairSync, createPrivateKey, createPublicKey, sign } from 'node:crypto'
import { execFile } from 'node:child_process'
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
  blocked,
} from './codex.mjs'
import { guard, DeskError, same, safeMessage, sha, cleanName } from './security.mjs'
import { TurnRunner } from './tasks.mjs'
import { send, errorFrame, listen } from './hub.mjs'
import { createEntry, describeProject } from './project.mjs'
import { status, gitDiff } from './git.mjs'
import { connectRelay, parseLink } from '../shared/relay.mjs'

export function readDeviceKey(dir) {
  const path = join(dir, 'device.pem')
  if (!existsSync(path)) {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    writeFileSync(path, privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600, flag: 'wx' })
  }
  return createPrivateKey(readFileSync(path))
}
export function deviceAuth(key, nonce, identity, info) {
  const pub = createPublicKey(key).export({ format: 'der', type: 'spki' }).toString('base64url')
  return {
    type: 'auth',
    kind: 'native',
    pub,
    sig: sign('sha256', Buffer.from('relaydesk/1/' + nonce + '/' + pub), {
      key,
      dsaEncoding: 'ieee-p1363',
    }).toString('base64url'),
    account: sha(nonce + '/' + identity),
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
export function readLocal(cwd, raw) {
  guard(typeof raw === 'string' && raw.length < 1024)
  const parts = raw.split('/')
  guard(
    parts.every((p) => p && p !== '.' && p !== '..' && !blocked.test(p) && !/[\\:\x00]/.test(p)),
    '文件不可预览',
  )
  const path = realpathSync(resolve(cwd, ...parts))
  const rel = relative(cwd, path)
  guard(
    !rel.startsWith('..') && !isAbsolute(rel) && !rel.split(/[\\/]/).some((p) => blocked.test(p)),
    '文件不在项目内',
  )
  const info = statSync(path)
  guard(info.isFile() && info.size <= 300000, '仅预览小于 300 KB 的文本文件')
  const value = readFileSync(path, 'utf8')
  guard(!value.includes('\x00'), '二进制文件不可预览')
  return value
}

// Only the local authenticated socket has a path to these methods. The remote hub
// can grant a lease or stop one. It cannot supply prompts, tool results, or paths.
export class NativeSession {
  constructor(ws, opts) {
    this.ws = ws
    this.opts = opts
    this.owner = !!opts.hub
    this.rpc = opts.newRpc()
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
    await this.rpc.ready()
    if (this.owner)
      guard(
        this.opts.hub.db.get('owner') === this.rpc.account.identity || !this.opts.hub.db.get('owner'),
        '本机账号与此工作台不一致',
      )
    if (!this.runner) {
      this.runner = new TurnRunner({
        rpc: this.rpc,
        web: false,
        identity: this.rpc.account.identity,
        canRun: () =>
          this.alive &&
          (this.owner || (!!this.lease && this.linked && this.remote?.readyState === WebSocket.OPEN)),
        emit: (m) => {
          this.emit(m)
          if (m.type === 'done') this.finishLease(m.tokens)
        },
      })
    }
    this.emit({
      type: 'environment',
      info: this.cwd ? describeProject(this.cwd) : localEnvironment(),
      models: this.rpc.models,
      ready: this.owner || !!this.linked,
    })
    this.refreshTools()
  }
  async receive(m) {
    if (!this.auth) {
      if (m.type !== 'localAuth' || !same(m.secret, this.opts.secret)) {
        this.ws.close(1008, 'Local sign-in required')
        return
      }
      clearTimeout(this.expires)
      this.auth = true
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
      await this.init()
      await this.rpc.refresh()
      this.connect(m)
      return
    }
    if (m.type === 'disconnect' && !this.owner) {
      this.unlink(true)
      return
    }
    if (m.type === 'stop') {
      this.queued = null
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
      const cwd = validateFolder(raw)
      guard(!this.runner?.run && !this.queued, '请先停止当前任务')
      guard(this.alive && (this.owner || this.linked), '设备已断开')
      this.cwd = cwd
      this.emit({ type: 'folder', path: cwd, name: basename(cwd), entries: listLocal(cwd) })
      if (this.runner) this.runner.bindings.clear()
      await this.extensions()
      return
    }
    if (m.type === 'extensions') {
      await this.extensions()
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
        models: this.rpc.models,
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
      guard(this.runner)
      this.runner.answer(m)
      return
    }
    guard(m.type === 'start', '未知本机操作')
    guard(!this.runner?.run && !this.queued && !this.choosing, '当前设备正忙')
    guard(this.cwd && m.task?.scope === this.cwd, '请打开要运行任务的本机项目')
    if (!this.runner) await this.init()
    if (this.owner) {
      await this.runner.start(m.task, this.cwd)
      return
    }
    guard(this.linked && this.remote?.readyState === WebSocket.OPEN, '主机已离线')
    this.queued = m.task
    send(this.remote, { type: 'lease' })
    clearTimeout(this.leaseTimeout)
    this.leaseTimeout = setTimeout(() => {
      if (this.queued) {
        this.queued = null
        this.emit(errorFrame(new DeskError('主机授权超时'), 'start'))
        this.unlink()
      }
    }, 10000)
  }
  async extensions() {
    const cwd = this.cwd || this.rpc.cwd
    await this.init()
    const { bindings, entries, warnings } = await loadExtensions(this.rpc, cwd)
    if ((this.cwd || this.rpc.cwd) !== cwd || !this.alive) return
    this.runner.bindings = bindings
    this.emit({ type: 'extensions', entries, warnings })
  }
  connect(m) {
    const relay = parseLink(m.url).relay
    const origin = relay
      ? m.url.split('#')[0] + '#relay=' + relay
      : checkEndpoint(m.url, this.opts.custom, this.opts.gatewayPort)
    const name = cleanName(m.name)
    const key = this.opts.deviceKey
    const remote = (this.remote = relay
      ? connectRelay(relay, WebSocket)
      : new WebSocket(origin.replace(/^http/, 'ws') + '/connect', {
          origin: 'http://127.0.0.1:' + this.opts.port,
          handshakeTimeout: 10000,
          maxPayload: 80000,
          perMessageDeflate: false,
          followRedirects: false,
        }))
    this.lastBeat = Date.now()
    this.watch = setInterval(() => {
      if (Date.now() - this.lastBeat > (this.lease ? 18000 : 32000))
        this.unlink(false, '主机响应超时，任务已停止')
    }, 2000)
    remote.on('ping', () => {
      this.lastBeat = Date.now()
    })
    remote.on('error', () => {
      if (this.remote === remote) this.unlink(false, '无法连接主机，请检查主机地址或网络')
    })
    remote.on('close', () => {
      if (this.remote === remote) this.unlink(false, '主机连接已断开')
    })
    remote.on('message', async (bytes) => {
      if (this.remote !== remote || !this.alive) return
      try {
        const x = JSON.parse(bytes.toString())
        if (x.type === 'challenge' && !this.linked) {
          guard(typeof x.nonce === 'string' && x.nonce.length === 43)
          send(remote, deviceAuth(key, x.nonce, this.rpc.account.identity, { name, code: m.code }))
        } else if (x.type === 'pending') {
          this.emit({ type: 'pending', check: x.check })
        } else if (x.type === 'ready' && x.kind === 'native' && !this.linked) {
          this.linked = true
          this.opts.save?.({ url: origin, name })
          this.emit({ type: 'ready', kind: 'native', device: x.device, models: this.rpc.models })
        } else if (x.type === 'denied') {
          this.unlink(false, x.reason || '未获授权')
        } else if (x.type === 'error') {
          this.queued = null
          this.emit({ type: 'error', at: 'start', reason: x.reason })
        } else if (x.type === 'lease' && this.linked) {
          guard(typeof x.id === 'string' && x.id.length < 80 && !this.lease)
          this.lease = x.id
          const task = this.queued
          this.queued = null
          if (!task) {
            this.finishLease(0)
            this.emit({ type: 'done', status: 'interrupted', tokens: 0 })
            return
          }
          try {
            await this.runner.start(task, this.cwd)
          } catch (e) {
            this.finishLease(0)
            this.emit(errorFrame(e, 'start'))
          }
        } else if (x.type === 'interrupt' && this.linked && x.id === this.lease) {
          await this.runner.stop('主机已停止此任务')
        }
      } catch {
        this.unlink(false, '主机返回了无效数据')
      }
    })
  }
  finishLease(tokens) {
    if (this.lease && this.remote) send(this.remote, { type: 'settle', id: this.lease, tokens })
    this.lease = null
  }
  unlink(forget = false, reason = '已断开主机') {
    const old = this.remote
    this.remote = null
    clearInterval(this.watch)
    clearTimeout(this.leaseTimeout)
    this.linked = false
    this.queued = null
    this.lease = null
    if (old) {
      if (old.readyState === WebSocket.OPEN) {
        old.close()
        setTimeout(() => {
          if (old.readyState !== WebSocket.CLOSED) old.terminate()
        }, 1200).unref()
      } else old.terminate()
      void this.runner?.stop('主机连接已断开')
    }
    if (forget) this.opts.save?.(null)
    this.emit({ type: 'denied', reason })
  }
  dispose() {
    this.alive = false
    clearTimeout(this.expires)
    this.unlink()
    if (this.runner) void this.runner.dispose()
    else this.rpc.close()
  }
}
