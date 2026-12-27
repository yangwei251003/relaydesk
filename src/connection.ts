import { connectRelay, parseLink } from '../shared/transport.mjs'
import { deviceName, localGet, localSet, signIn } from './data'
import type { Entry, Wire } from './types'

const here = window.location
const params = new URLSearchParams(here.hash.slice(1))
export const loopback = here.hostname === '127.0.0.1'
export const localMode =
  loopback &&
  ((__HOST_UI__ && here.port === '43791') ||
    here.port === '43793' ||
    params.has('local') ||
    sessionStorage.getItem('rd:local') !== null)
export const direct =
  (loopback && here.port === '43792') ||
  here.hostname.endsWith('.trycloudflare.com') ||
  params.has('direct')
const boot = localMode ? params.get('local') || sessionStorage.getItem('rd:local') || '' : ''
if (localMode && boot) sessionStorage.setItem('rd:local', boot)
const initial = params.get('relay')
const known = localGet('contact', { name: '', url: '' })
export const entry: Entry = {
  name: known.name || deviceName(),
  url: initial ? here.origin + here.pathname + '#relay=' + initial : direct ? here.origin : known.url,
  code: params.get('code') || '',
}
export const invited = !!(initial || entry.code || (direct && params.has('pair')))
export const openAdmin = __HOST_UI__ && localMode && !!boot && params.get('admin') === '1'
if (here.hash) history.replaceState(null, '', here.pathname + here.search)
export const hasSaved = !!known.url
export function cleanLink(link: string) {
  const u = new URL(link)
  const parsed = parseLink(u.toString())
  if (
    !parsed.relay &&
    u.origin !== location.origin &&
    !(localMode && u.hostname === '127.0.0.1') &&
    !u.hostname.endsWith('.trycloudflare.com')
  )
    throw Error('请粘贴管理台生成的完整邀请链接')
  return {
    url: u.origin + u.pathname + (parsed.relay ? '#relay=' + parsed.relay : ''),
    code: parsed.code,
  }
}
type SocketLike = {
  close: () => void
  send: (m: string) => void
  readyState: number
  enableBulk?: () => void
  cancelUpload?: () => boolean
  enableDirect?: () => void
  checkPath?: () => void
  useReceiptHeartbeat?: () => void
}
export class Channel {
  socket?: SocketLike
  current?: Entry
  on: (m: Wire) => void = () => {}
  retryTimer = 0
  userClosed = false
  denied = false
  approved = false
  owner = false
  awaiting = false
  retryable = false
  send(m: Wire) {
    if (!this.socket || this.socket.readyState !== 1) {
      this.on({ type: 'error', at: m.type, reason: '当前连接已中断，请重新连接' })
      return false
    }
    if (!localMode && m.type === 'stop' && this.socket.cancelUpload?.()) return true
    this.socket.send(JSON.stringify(m))
    return true
  }
  async process(raw: string, source: SocketLike) {
    if (this.socket !== source) return
    try {
      const m = JSON.parse(raw)
      if (!localMode) {
        if (
          ![
            'challenge',
            'ready',
            'pending',
            'authorization',
            'portable',
            'denied',
            'error',
            'started',
            'steered',
            'activity',
            'imageChunk',
            'progress',
            'message',
            'delta',
            'plan',
            'request',
            'done',
          ].includes(m.type)
        )
          return
        if (m.type === 'request' && !['file', 'input'].includes(m.kind)) return
      }
      if (m.type === 'local' && localMode) {
        if (!__HOST_UI__ && m.role !== 'client') {
          source.close()
          return
        }
        this.owner = __HOST_UI__ && m.role === 'owner'
        this.send(
          __HOST_UI__
            ? { type: 'localAuth', secret: boot, adminUI: openAdmin }
            : { type: 'localAuth', secret: boot },
        )
        return
      }
      if (m.type === 'challenge' && !localMode) {
        this.on({ type: 'joinPhase', phase: 'identity' })
        const proof = await signIn(m.hub, m.nonce)
        if (this.socket === source)
          this.send({
            type: 'auth',
            kind: 'web',
            parallel: true,
            ...proof,
            name: this.current?.name,
            code: this.current?.code,
          })
        return
      }
      if (m.type === 'ready' && this.current) {
        this.approved = true
        this.awaiting = false
        this.current.code = ''
        if (!localMode) {
          localSet('contact', { name: this.current.name, url: this.current.url })
          if (m.receiptHeartbeat === true) source.useReceiptHeartbeat?.()
          source.enableBulk?.()
          source.enableDirect?.()
        }
      }
      if (m.type === 'pending') this.awaiting = true
      if (m.type === 'denied') {
        if (!localMode && m.retry && this.approved) {
          this.retryable = true
          return
        }
        this.denied = true
        this.approved = false
      }
      this.on(m)
    } catch (e) {
      this.on({ type: 'error', at: 'connect', reason: e instanceof Error ? e.message : '连接数据异常' })
    }
  }
  connect(args?: Entry, attempt = 0) {
    this.close()
    this.userClosed = false
    this.denied = false
    this.awaiting = false
    this.retryable = false
    if (args) this.current = { ...args }
    if (!attempt) this.approved = !!(args && !args.code && known.url === args.url)
    let authenticated = false
    const lost = () => {
      if (this.socket !== wire || this.userClosed || this.denied) return
      if (!localMode && this.current && this.approved && !this.awaiting) {
        const data = { ...this.current, code: '' }
        const step = authenticated && !this.retryable ? 1 : attempt + 1
        const ms = Math.round(Math.min(20000, 1200 * 2 ** Math.min(5, step - 1)) + Math.random() * 700)
        this.on({ type: 'retrying', ms, reason: '主机暂时离线，当前任务已停止' })
        this.retryTimer = window.setTimeout(() => this.connect(data, step), ms)
        return
      }
      if (!localMode && args && attempt < 2 && !authenticated && parseLink(args.url).relay) {
        this.on({ type: 'joinPhase', phase: 'retry' })
        this.retryTimer = window.setTimeout(() => this.connect(args, attempt + 1), 1200 * (attempt + 1))
        return
      }
      this.on({
        type: 'disconnected',
        reason: localMode
          ? '本机服务未连接，请通过本机启动器重新打开'
          : '未收到主机响应，请确认主机在线后重试',
      })
    }
    let wire: SocketLike
    try {
      const relay = !localMode && args?.url ? parseLink(args.url).relay : null
      if (!attempt || !this.approved) this.on({ type: 'connecting' })
      if (!localMode) this.on({ type: 'joinPhase', phase: 'starting' })
      if (relay) {
        const w = connectRelay(relay)
        wire = this.socket = w
        w.on('open', () => {
          if (this.socket === wire) this.on({ type: 'joinPhase', phase: 'joined' })
        })
        for (const state of ['degraded', 'recovering', 'restored'])
          w.on(state, () => {
            if (this.socket === wire) this.on({ type: 'transport', state })
          })
        w.on('route', (path: string) => {
          if (this.socket === wire) this.on({ type: 'route', path })
        })
        w.on('outgoing', (remaining: number) => {
          if (this.socket === wire) this.on({ type: 'sending', remaining })
        })
        w.on('message', (s: string) => {
          authenticated = true
          void this.process(s, wire)
        })
        w.on('close', lost)
      } else {
        if (!localMode && (!args?.url || new URL(args.url).origin !== here.origin))
          throw Error('请在浏览器打开主机提供的完整邀请链接')
        if (localMode && !boot) throw Error('请双击本机启动器进入工作台，直接输入端口不能登录')
        const w = new WebSocket(here.origin.replace(/^http/, 'ws') + (localMode ? '/local' : '/connect'))
        wire = this.socket = w
        w.onmessage = (e) => void this.process(e.data, wire)
        w.onclose = lost
      }
    } catch (e) {
      this.on({ type: 'disconnected', reason: (e as Error).message })
    }
  }
  pair(data: Entry) {
    this.current = { ...data }
    this.denied = false
    if (localMode) {
      this.on({ type: 'connecting' })
      this.send({ type: 'connect', ...data })
    } else this.connect(data)
  }
  disconnect() {
    if (this.socket?.readyState === 1) this.send({ type: 'disconnect' })
    this.approved = false
    if (!localMode) {
      this.close()
      try {
        localStorage.removeItem('rd:contact')
      } catch {}
    }
    this.on({ type: 'denied', reason: '已主动断开' })
  }
  close() {
    clearTimeout(this.retryTimer)
    this.userClosed = true
    const old = this.socket
    this.socket = undefined
    old?.close()
  }
}
