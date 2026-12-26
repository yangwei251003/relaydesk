import { randomInt } from 'node:crypto'
import { WebSocket } from 'ws'
import { guard, DeskError, secret, safeMessage, Limiter, verifyLogin, same, sha } from './security.mjs'
import { TurnRunner } from './tasks.mjs'

export function send(ws, msg) {
  if (ws.readyState !== WebSocket.OPEN) return
  if (ws.bufferedAmount > 12 * 1024 * 1024) {
    ws.terminate()
    return
  }
  ws.send(JSON.stringify(msg))
}
export function errorFrame(e, at) {
  return { type: 'error', at, reason: safeMessage(e) }
}
export function listen(ws, fn, { limit = 200 } = {}) {
  const limiter = new Limiter()
  ws.on('error', () => ws.terminate())
  ws.on('message', async (bytes, binary) => {
    let at = 'request'
    try {
      if (binary || !limiter.allow('packet', limit, 10000)) {
        ws.close(1008, 'Rate limit')
        return
      }
      const data = JSON.parse(bytes.toString())
      guard(data && typeof data.type === 'string' && data.type.length < 48)
      at = data.type
      await fn(data, bytes.length)
    } catch (e) {
      send(ws, errorFrame(e, at))
    }
  })
}
const cleanDeny = '配对未生效，请在主机重新授权'
const reasonFor = (state) =>
  ({
    paused: '这台设备已暂停，请在主机恢复后重连',
    revoked: '主机已撤销此设备的授权',
    expired: '设备授权已到期',
  })[state] || cleanDeny
export class Hub {
  peers = new Map()
  waiting = new Map()
  admins = new Set()
  connections = new Set()
  limiter = new Limiter()
  modelInfo = null
  limits = []
  endpoint = ''
  tunnelState = 'local'
  constructor({ db, newRpc, control, now = Date.now }) {
    this.db = db
    this.newRpc = newRpc
    this.control = control
    this.now = now
    this.interval = setInterval(() => this.tick(), 4000)
    this.interval.unref()
    this.control.on('closed', () => {
      this.modelInfo = null
      this.broadcast()
    })
  }
  async warmup() {
    try {
      await this.control.ready()
      const identity = this.control.account.identity
      const bound = this.db.get('owner')
      guard(
        !bound || same(identity, bound),
        '主机登录账号已更换，旧授权不能沿用。请切回原账号或另建独立数据目录',
      )
      this.db.set('owner', identity)
      this.modelInfo = { models: this.control.models, plan: this.control.account.plan }
      this.problem = null
      this.broadcast()
      await this.updateUsage()
    } catch (e) {
      this.modelInfo = null
      this.problem = safeMessage(e)
      this.broadcast()
    }
  }
  async updateUsage() {
    if (!this.modelInfo) return
    try {
      this.limits = await this.control.usage()
    } catch {
      this.limits = []
    }
    this.broadcast()
  }
  async account() {
    if (!this.modelInfo) await this.warmup()
    guard(this.modelInfo, this.problem || '主机服务未就绪')
    return this.db.get('owner')
  }
  snapshot() {
    const s = this.db.snapshot()
    return {
      type: 'admin',
      ...s,
      endpoint: this.endpoint,
      network: this.tunnelState,
      plan: this.modelInfo?.plan || '',
      problem: this.problem || '',
      limits: this.limits,
      devices: s.devices.map((d) => {
        const p = this.peers.get(d.id)
        return {
          ...d,
          online: !!p,
          active: !!p?.busy,
          stopping: !!p?.stopping,
          since: p?.since || 0,
          seen: p ? this.now() : d.seen,
          check: this.waiting.get(d.id)?.check || '',
        }
      }),
    }
  }
  broadcast() {
    if (!this.admins.size) return
    const frame = this.snapshot()
    for (const ws of this.admins) send(ws, frame)
  }
  registerAdmin(ws) {
    this.admins.add(ws)
    ws.once('close', () => this.admins.delete(ws))
    send(ws, this.snapshot())
  }
  adminAction(ws, m) {
    guard(this.admins.has(ws), '仅允许主机管理')
    const { action, id } = m
    if (action === 'newCode') {
      guard(this.modelInfo, '主机模型服务尚未就绪')
      send(ws, { type: 'invitation', ...this.db.issue(m.days) })
    } else if (action === 'cancelCode') this.db.cancelCode()
    else if (action === 'refresh') {
      void this.warmup()
    } else if (action === 'stopAll') {
      for (const p of this.peers.values()) this.stop(p, '已由主机全部停止')
    } else {
      guard(typeof id === 'string' && /^[a-f0-9]{32}$/.test(id))
      const p = this.peers.get(id),
        w = this.waiting.get(id)
      if (action === 'stop') {
        guard(p?.busy, '当前没有运行中的任务')
        this.stop(p, '主机已停止此任务')
      } else {
        if (action === 'approve')
          guard(
            w && w.ws.readyState === WebSocket.OPEN && m.check === w.check,
            '确认码不匹配或设备已离线',
          )
        this.db.transition(id, action)
        if (action === 'approve') this.accept(w)
        else if (['reject', 'revoke', 'pause'].includes(action)) {
          if (w) this.detach(w, reasonFor('revoked'))
          if (p) this.detach(p, reasonFor(action === 'pause' ? 'paused' : 'revoked'))
        }
      }
    }
    this.broadcast()
  }
  attach(ws, source) {
    const p = {
      ws,
      source,
      challenge: secret(),
      created: this.now(),
      last: this.now(),
      busy: false,
      checking: false,
      alive: true,
    }
    this.connections.add(p)
    ws.on('pong', () => {
      p.last = this.now()
    })
    ws.on('progress', () => {
      if (p.authorized) p.last = this.now()
    })
    ws.once('close', () => this.detach(p))
    send(ws, { type: 'challenge', nonce: p.challenge, hub: this.db.hubId })
    listen(ws, async (m, len) => {
      if (!p.alive) return
      if (!p.authorized) {
        if (p.checking || m.type !== 'auth' || len > 2048) {
          this.detach(p, '请重新配对')
          return
        }
        p.checking = true
        try {
          await this.authenticate(p, m)
        } catch (e) {
          if (!this.limiter.allow('failure:' + source, 12, 60000)) this.detach(p, '请求过多，请稍后再试')
          else this.detach(p, safeMessage(e))
        }
        return
      }
      guard(this.peers.get(p.id) === p && this.db.allowed(p.id), '授权已失效')
      if (m.type === 'disconnect') {
        this.detach(p, '已主动断开')
        return
      }
      if (m.type === 'stop') {
        this.stop(p, '任务已停止')
        return
      }
      if (m.type === 'answer' && p.kind === 'web') {
        guard(p.runner)
        p.runner.answer(m)
        return
      }
      if (p.kind === 'native') {
        if (m.type === 'lease' && len < 256) {
          this.admit(p)
          p.lease = secret(18)
          send(ws, { type: 'lease', id: p.lease })
        } else if (m.type === 'settle' && len < 256 && p.busy && same(m.id, p.lease)) {
          this.settle(p, m.tokens)
        } else throw new DeskError('连接器仅支持授权和状态传递')
        return
      }
      guard(m.type === 'start', '不允许的操作')
      this.admit(p)
      if (!p.runner) {
        p.runner = new TurnRunner({
          rpc: this.newRpc(),
          web: true,
          identity: this.db.get('owner'),
          canRun: () => p.alive && this.peers.get(p.id) === p && this.db.allowed(p.id) && !p.stopping,
          emit: (msg) => {
            if (!p.alive) return
            if (msg.type === 'done') this.settle(p, msg.tokens)
            send(ws, msg)
          },
        })
      }
      try {
        await p.runner.start(m.task)
      } catch (e) {
        this.settle(p, 0)
        throw e
      }
    })
  }
  async authenticate(p, m) {
    const id = verifyLogin(m, p.challenge)
    guard(m.kind === 'web' || m.kind === 'native')
    const existing = this.db.getDevice(id)
    if (!this.db.allowed(id) && !m.code)
      throw new DeskError(reasonFor(existing?.status === 'active' ? 'expired' : existing?.status))
    const identity = await this.account()
    guard(p.alive)
    if (m.kind === 'native')
      guard(
        same(m.account, sha(p.challenge + '/' + identity)),
        '请在此电脑登录与主机相同的 ChatGPT 账号',
      )
    p.id = id
    p.kind = m.kind
    if (this.db.allowed(id)) {
      guard(existing?.kind === m.kind, '设备类型不匹配')
      guard(!this.peers.get(id)?.busy, '此设备已有任务在运行，请先在原窗口停止')
      this.accept(p)
      return
    }
    guard(!this.waiting.has(id), '已有配对申请')
    this.db.request(id, m.name, m.kind, m.code)
    p.check = String(randomInt(100000, 1000000))
    this.waiting.set(id, p)
    send(p.ws, { type: 'pending', check: p.check })
    this.broadcast()
  }
  accept(p) {
    guard(p?.alive && this.db.allowed(p.id), '设备授权已失效')
    const prev = this.peers.get(p.id)
    if (prev && prev !== p) this.detach(prev, '此设备已在另一个窗口连接')
    this.waiting.delete(p.id)
    p.authorized = true
    this.peers.set(p.id, p)
    this.db.touch(p.id)
    const d = this.db.getDevice(p.id)
    send(p.ws, {
      type: 'ready',
      kind: p.kind,
      device: { id: d.id, name: d.name, until: d.until },
      models: p.kind === 'web' ? this.modelInfo.models : [],
    })
    this.broadcast()
  }
  admit(p) {
    guard(!p.busy, '当前设备已有任务在运行')
    guard(this.limiter.allow('turn:' + p.id, 15, 60000), '请求过于频繁，请稍后重试')
    guard(
      [...this.peers.values()].filter((i) => i.busy).length < 4,
      '已有 4 台设备在运行，请先停止其中一个任务',
    )
    p.busy = true
    p.since = this.now()
    p.stopping = false
    this.db.countTurn(p.id)
    this.broadcast()
  }
  settle(p, tokens) {
    if (!p.busy) return
    p.busy = false
    p.lease = null
    p.stopping = false
    p.idle = this.now()
    this.db.usage(p.id, tokens)
    this.db.touch(p.id)
    this.broadcast()
  }
  stop(p, reason) {
    if (!p?.busy || p.stopping) return
    this.db.record('中断任务', p.id)
    p.stopping = this.now()
    if (p.kind === 'native') send(p.ws, { type: 'interrupt', id: p.lease })
    else void p.runner?.stop(reason)
    this.broadcast()
  }
  detach(p, reason) {
    if (!p.alive) return
    p.alive = false
    this.connections.delete(p)
    if (this.waiting.get(p.id) === p) {
      this.waiting.delete(p.id)
      if (this.db.getDevice(p.id)?.status === 'pending') this.db.transition(p.id, 'reject')
    }
    if (this.peers.get(p.id) === p) {
      this.peers.delete(p.id)
      this.db.touch(p.id)
      if (p.busy) this.db.record('结束连接中的任务', p.id)
      if (p.runner) void p.runner.dispose()
    }
    if (reason) send(p.ws, { type: 'denied', reason })
    p.ws.close(1000)
    setTimeout(() => {
      if (p.ws.readyState !== WebSocket.CLOSED) p.ws.terminate()
    }, 1200).unref()
    this.broadcast()
  }
  tick() {
    const now = this.now()
    for (const p of this.connections) {
      if (
        now - p.last > (p.busy ? 18000 : 32000) ||
        (!p.authorized && now - p.created > (p.check ? 180000 : 20000))
      ) {
        this.detach(p, p.check ? '等待确认超时' : '连接超时')
        continue
      }
      if (p.authorized && !this.db.allowed(p.id)) {
        this.detach(p, '授权已到期')
        continue
      }
      if (p.busy && now - p.since > 1800000) this.stop(p, '已达到时限')
      if (p.stopping && now - p.stopping > 8000) {
        this.detach(p, '任务未及时结束，已断开')
        continue
      }
      if (p.runner && !p.busy && now - p.idle > 600000) {
        void p.runner.dispose()
        p.runner = null
      }
      if (
        p.ws.readyState === WebSocket.OPEN &&
        (!p.pinged || now - p.pinged >= (p.busy ? 4000 : 12000))
      ) {
        p.pinged = now
        p.ws.ping()
      }
    }
  }
  close() {
    clearInterval(this.interval)
    this.admins.clear()
    for (const p of this.connections) this.detach(p)
    this.control.close()
  }
}
