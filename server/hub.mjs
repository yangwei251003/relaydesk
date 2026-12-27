import { randomInt } from 'node:crypto'
import { WebSocket } from 'ws'
import { guard, DeskError, secret, safeMessage, Limiter, verifyLogin, same } from './security.mjs'
import { TurnRunner } from './tasks.mjs'
import { createPeer } from './rtc.mjs'
import { PortableSkills } from './portable-skills.mjs'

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
  constructor({ db, newRpc, control, now = Date.now, notify = () => {} }) {
    this.notify = notify
    this.db = db
    this.portable = new PortableSkills(db)
    this.newRpc = newRpc
    this.control = control
    this.now = now
    this.idleSince = this.now()
    this.interval = setInterval(() => this.tick(), 4000)
    this.interval.unref()
    this.control.on('closed', () => {
      if (!this.closing && !this.standby && this.modelInfo) this.offline('主机 Codex 服务已离线')
    })
    this.control.on('event', (m) => {
      if (
        !this.closing &&
        this.modelInfo &&
        m.method === 'account/updated' &&
        m.params?.authMode === null
      )
        this.offline('主机 Codex 已退出登录')
    })
  }
  announce(action, p) {
    const name = this.db.getDevice(p.id)?.name
    if (!name) return
    if (action === '已连接') this.db.record('设备连接', p.id)
    if (!this.limiter.allow(action + p.id, 1, 30000)) return
    for (const ws of this.admins) send(ws, { type: 'notice', name, action })
    if (this.limiter.allow('desktop', 5, 60000)) this.notify(action, name)
  }
  offline(reason) {
    if (this.closing) return
    this.problem = reason
    this.standby = false
    this.modelInfo = null
    this.limits = []
    this.checkedAt = 0
    this.retryAfter = this.now() + 15000
    for (const p of this.connections) this.detach(p, reason, true)
    if (this.control.running) this.control.close()
    this.broadcast()
  }
  async verify() {
    if (this.checking) return this.checking
    if (!this.modelInfo || this.closing) return false
    this.checking = (async () => {
      try {
        const account = await (this.control.checkLogin?.() || this.control.refresh())
        if (this.closing || !this.modelInfo) return false
        guard(account?.identity && same(account.identity, this.db.get('owner')), '主机登录账号已变更')
        this.checkedAt = this.now()
        return true
      } catch (e) {
        this.offline(safeMessage(e))
        return false
      }
    })().finally(() => {
      this.checking = null
    })
    return this.checking
  }
  async warmup() {
    if (this.closing) return
    if (this.warming) return this.warming
    this.warming = this.loadAccount().finally(() => {
      this.warming = null
    })
    return this.warming
  }
  async loadAccount() {
    try {
      this.standby = false
      this.idleSince = this.now()
      await this.control.ready()
      if (this.closing) return
      await this.control.refresh()
      if (this.closing) return
      const identity = this.control.account.identity
      const bound = this.db.get('owner')
      guard(
        !bound || same(identity, bound),
        '主机登录账号已更换，旧授权不能沿用。请切回原账号或另建独立数据目录',
      )
      this.db.set('owner', identity)
      this.modelInfo = { models: this.control.models, plan: this.control.account.plan }
      this.checkedAt = this.now()
      this.problem = null
      this.broadcast()
      void this.updateUsage()
    } catch (e) {
      this.offline(safeMessage(e))
    }
  }
  async updateUsage() {
    if (!this.modelInfo || this.closing || this.updating) return
    this.updating = true
    this.usageAt = this.now()
    try {
      this.limits = await this.control.usage()
    } catch {
      this.limits = []
    }
    this.updating = false
    this.broadcast()
  }
  async account() {
    this.idleSince = this.now()
    if (this.warming) await this.warming
    else if (this.standby || (!this.modelInfo && (!this.retryAfter || this.now() >= this.retryAfter)))
      await this.warmup()
    if (this.modelInfo && this.now() - this.checkedAt > 5000) await this.verify()
    guard(this.modelInfo, this.problem || '主机服务未就绪')
    return this.db.get('owner')
  }
  // A device key identifies one authorization. Each open conversation has
  // its own authenticated socket, independent runner, approvals and lifetime.
  sessionsFor(id) {
    return [...this.connections].filter((p) => p.authorized && p.alive && p.id === id)
  }
  snapshot() {
    const s = this.db.snapshot()
    return {
      type: 'admin',
      ...s,
      endpoint: this.endpoint,
      network: this.tunnelState,
      standby: !!this.standby,
      invitationDisplayed: !!s.codeExpiry && this.displayedExpiry === s.codeExpiry,
      plan: this.modelInfo?.plan || '',
      problem: this.problem || '',
      limits: this.limits,
      devices: s.devices.map((d) => {
        const sessions = this.sessionsFor(d.id)
        const busy = sessions.filter((r) => r.busy)
        const p = busy[0] || sessions[0]
        const liveTokens = busy.reduce((n, r) => n + (r.liveTokens || 0), 0)
        return {
          ...d,
          tokens: d.tokens + liveTokens,
          liveTokens,
          windows: sessions.length,
          recovering: sessions.some((r) => r.recovering),
          running: busy.length,
          path: p?.ws.direct ? 'direct' : p?.source === 'relay' ? 'relay' : 'local',
          online: !!p,
          uploading: sessions.some((r) => r.uploading && !r.busy),
          active: busy.length > 0,
          stopping: !!busy.length && busy.every((r) => r.stopping),
          since: busy.length ? Math.min(...busy.map((r) => r.since)) : 0,
          seen: p ? this.now() : d.seen,
          check: this.waiting.get(d.id)?.check || '',
        }
      }),
    }
  }
  broadcast() {
    if (!this.closing) this.statusChanged?.()
    if (!this.admins.size || this.closing) return
    const frame = this.snapshot()
    for (const ws of this.admins) send(ws, frame)
  }
  registerAdmin(ws) {
    this.admins.add(ws)
    ws.once('close', () => this.admins.delete(ws))
    send(ws, this.snapshot())
  }
  // Only the authenticated loopback launcher may ask the next admin UI to
  // display a fresh invitation. Keep this intent out of URLs and log files.
  takeInviteIntent() {
    const pending = this.showInviteBefore > this.now()
    this.showInviteBefore = 0
    return pending
  }
  async adminAction(ws, m) {
    guard(this.admins.has(ws), '仅允许主机管理')
    const { action, id } = m
    if (action === 'skills' || action === 'setSkill' || action === 'skillPreview') {
      if (action === 'skillPreview') {
        send(ws, { type: 'skillPreview', id, text: this.portable.read(id) })
        return
      }
      if (action === 'skills') {
        this.portable.scan()
      } else {
        this.portable.select(id, m.enable)
        this.broadcast()
      }
      const data = { type: 'portable', entries: this.portable.list() }
      for (const p of this.connections) if (p.authorized && p.alive) send(p.ws, data)
      for (const owner of this.admins)
        send(owner, { type: 'skillCatalog', entries: this.portable.list(true) })
      return
    }
    if (action === 'prepareInvite') {
      guard(!this.db.snapshot().codeExpiry, '请先作废当前邀请')
      this.showInviteBefore = this.now() + 45000
      send(ws, { type: 'prepared' })
      return
    } else if (action === 'inviteShown') {
      if (m.expires && m.expires === this.db.snapshot().codeExpiry) this.displayedExpiry = m.expires
      return
    } else if (action === 'newCode') {
      await this.account()
      guard(!this.closing && this.admins.has(ws), '本机管理员已断开')
      guard(this.modelInfo, '主机模型服务尚未就绪')
      this.displayedExpiry = 0
      send(ws, { type: 'invitation', ...this.db.issue(m.days, m.minutes) })
    } else if (action === 'cancelCode') this.db.cancelCode()
    else if (action === 'refresh') {
      void this.warmup()
    } else if (action === 'stopAll') {
      for (const p of this.connections) if (p.authorized) this.stop(p, '已由主机全部停止')
    } else {
      guard(typeof id === 'string' && /^[a-f0-9]{32}$/.test(id))
      const sessions = this.sessionsFor(id),
        w = this.waiting.get(id)
      if (action === 'extend') {
        const until = this.db.extend(id)
        for (const p of sessions) send(p.ws, { type: 'authorization', until })
      } else if (action === 'stop') {
        guard(
          sessions.some((p) => p.busy || p.uploading),
          '当前没有运行中的任务',
        )
        for (const p of sessions) this.stop(p, '主机已停止此任务')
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
          for (const p of sessions) this.detach(p, reasonFor(action === 'pause' ? 'paused' : 'revoked'))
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
    ws.on('receipt', () => {
      if (p.alive && p.authorized) p.last = p.lastReceipt = this.now()
    })
    ws.on('recovering', () => {
      if (p.alive && p.authorized && !p.recovering) {
        p.recovering = true
        this.db.record(p.busy ? '任务中继重连中' : '空闲中继重连中', p.id)
        this.broadcast()
      }
    })
    ws.on('restored', () => {
      if (p.alive && p.authorized && p.recovering) {
        p.recovering = false
        this.db.record('中继会话已恢复', p.id)
        this.broadcast()
      }
    })
    ws.on('progress', (bytes) => {
      if (!p.authorized || !p.alive) return
      p.last = this.now()
      if (!!p.uploading !== !!bytes) {
        p.uploading = !!bytes
        if (!p.busy) this.broadcast()
      }
    })
    ws.once('close', (cause) => this.detach(p, cause === '投递确认超时' ? cause : undefined))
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
          else this.detach(p, safeMessage(e), !this.modelInfo)
        }
        return
      }
      guard(this.connections.has(p) && this.db.allowed(p.id), '授权已失效')
      p.last = this.now()
      if (m.type === 'disconnect') {
        this.detach(p, '已主动断开')
        return
      }
      if (m.type === 'stop') {
        this.stop(p, '任务已停止')
        return
      }
      if (m.type === 'progress') {
        if (p.kind === 'native' && m.trace !== p.trace) return
        if (!this.limiter.allow('probe:' + p.id, 18, 10000)) return
        if (p.busy && m.run === p.runner?.run?.id) await p.runner?.progress(m.run, true)
        else if (!p.busy && p.lastResult?.run && p.lastResult.run === m.run) send(ws, p.lastResult)
        return
      }
      if (m.type === 'answer') {
        guard(p.runner)
        p.runner.answer(m)
        return
      }
      if (m.type === 'steer') {
        guard(p.busy && p.runner && !p.stopping && this.modelInfo, '没有可补充的任务')
        if (p.kind === 'native') guard(m.trace === p.trace, '本机任务已更换')
        await p.runner.steer(m)
        return
      }
      guard(m.type === 'start', '不允许的操作')
      guard(this.modelInfo && !this.closing, '主机 Codex 未就绪')
      if (p.kind === 'native')
        guard(typeof m.trace === 'string' && /^[-\w]{24}$/.test(m.trace), '请更新本机连接器')
      const task = this.portable.apply(m.task)
      this.admit(p)
      p.trace = p.kind === 'native' ? m.trace : undefined
      if (this.now() - this.checkedAt > 3000 && !(await this.verify())) return
      if (!p.alive || !p.busy || !this.modelInfo || p.stopping || !this.db.allowed(p.id)) {
        if (p.alive && p.busy) {
          this.settle(p, 0)
          send(ws, { type: 'done', status: 'interrupted', trace: p.trace })
        }
        return
      }
      if (!p.runner) {
        p.runner = new TurnRunner({
          rpc: this.newRpc(),
          web: true,
          companion: p.kind === 'native',
          onUsage: (tokens) => {
            if (!p.alive || !p.busy || this.closing) return
            p.liveTokens = tokens
            this.broadcast()
          },
          onAuthError: () => this.offline('主机 Codex 登录已失效'),
          identity: this.db.get('owner'),
          canRun: () =>
            p.alive &&
            !!this.modelInfo &&
            this.connections.has(p) &&
            this.db.allowed(p.id) &&
            !p.stopping,
          emit: (msg) => {
            if (!p.alive) return
            if (msg.type === 'done') {
              if (msg.status === 'failed') {
                const cause = /用量/.test(msg.reason)
                  ? '订阅用量'
                  : /超时/.test(msg.reason)
                    ? '服务响应超时'
                    : /进程|离线/.test(msg.reason)
                      ? '进程离线'
                      : /登录|账号/.test(msg.reason)
                        ? '登录变化'
                        : '模型执行失败'
                this.db.record('任务失败 · ' + cause, p.id)
              }
              p.lastResult = { ...msg, trace: p.trace }
              this.settle(p, msg.tokens)
            }
            send(ws, { ...msg, trace: p.trace })
          },
        })
      }
      try {
        await p.runner.start(task)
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
    if (m.kind === 'native') guard(m.protocol === 2, '请下载新版免登录连接器')
    if (!this.db.allowed(id)) this.db.checkCode(m.code)
    await this.account()
    guard(p.alive)
    p.id = id
    p.kind = m.kind
    p.parallel = m.parallel === true
    if (this.db.allowed(id)) {
      guard(existing?.kind === m.kind, '设备类型不匹配')
      const sessions = this.sessionsFor(id)
      guard(sessions.length < 12, '这台设备打开的窗口过多，请关闭闲置窗口')
      if (!p.parallel && sessions.some((s) => !s.parallel && s.busy))
        throw new DeskError('原窗口正在运行任务，请使用新版工作台')
      this.accept(p)
      return
    }
    guard(!this.waiting.has(id), '已有配对申请')
    this.db.request(id, m.name, m.kind, m.code)
    p.check = String(randomInt(100000, 1000000))
    this.waiting.set(id, p)
    send(p.ws, { type: 'pending', check: p.check })
    this.announce('申请配对', p)
    this.broadcast()
  }
  accept(p) {
    guard(p?.alive && this.db.allowed(p.id), '设备授权已失效')
    if (!p.parallel)
      for (const prev of this.sessionsFor(p.id))
        if (!prev.parallel && prev !== p) this.detach(prev, '此设备已在另一个窗口连接')
    this.waiting.delete(p.id)
    p.authorized = true
    p.receiptHeartbeat = p.source === 'relay' && p.ws.reliable === true && p.parallel
    if (!this.peers.has(p.id)) this.peers.set(p.id, p)
    p.ws.on('route', () => this.broadcast())
    p.ws.enableBulk?.()
    if (process.env.RELAYDESK_DIRECT !== 'off') p.ws.enableDirect?.(createPeer)
    this.db.touch(p.id)
    const d = this.db.getDevice(p.id)
    send(p.ws, {
      type: 'ready',
      kind: p.kind,
      device: { id: d.id, name: d.name, until: d.until },
      models: this.modelInfo.models,
      protocol: 2,
      parallel: true,
      receiptHeartbeat: p.receiptHeartbeat,
      portable: this.portable.list(),
    })
    this.announce('已连接', p)
    this.broadcast()
  }
  admit(p) {
    guard(!p.busy, '这个对话已有任务在运行')
    guard(this.limiter.allow('turn:' + p.id, 60, 60000), '请求过于频繁，请稍后重试')
    guard(
      [...this.connections].filter((i) => i.busy).length < 4,
      '主机有 4 个任务并行运行，请待其中一个完成后再发送',
    )
    p.busy = true
    p.lastResult = null
    p.liveTokens = 0
    p.since = this.now()
    p.stopping = false
    this.db.countTurn(p.id)
    this.broadcast()
  }
  settle(p, tokens) {
    if (!p.busy) return
    p.busy = false
    p.stopping = false
    p.idle = this.now()
    this.db.usage(p.id, Math.max(tokens || 0, p.liveTokens || 0))
    p.liveTokens = 0
    this.db.touch(p.id)
    this.broadcast()
  }
  stop(p, reason) {
    if (p?.uploading && !p.busy) {
      this.db.record('中断上传', p.id)
      this.detach(p, '主机已停止上传', true)
      return
    }
    if (!p?.busy || p.stopping) return
    this.db.record('中断任务', p.id)
    p.stopping = this.now()
    if (p.kind === 'native') send(p.ws, { type: 'interrupt', trace: p.trace, reason })
    void p.runner?.stop(reason)
    this.broadcast()
  }
  detach(p, reason, retry = false) {
    if (!p.alive) return
    p.alive = false
    this.connections.delete(p)
    if (this.waiting.get(p.id) === p) {
      this.waiting.delete(p.id)
      if (this.db.getDevice(p.id)?.status === 'pending') this.db.transition(p.id, 'reject')
    }
    if (p.authorized) {
      if (this.peers.get(p.id) === p) {
        const next = this.sessionsFor(p.id)[0]
        if (next) this.peers.set(p.id, next)
        else this.peers.delete(p.id)
      }
      this.db.touch(p.id)
      if (p.busy) {
        const label = !reason
          ? '连接关闭'
          : reason === '投递确认超时'
            ? reason
            : /连接超时/.test(reason)
              ? '心跳超时'
              : /暂停|撤销|主动断开|关闭远程/.test(reason)
                ? '主动停止'
                : /授权|配对/.test(reason)
                  ? '授权失效'
                  : /登录|账号/.test(reason)
                    ? '登录变化'
                    : /Codex/.test(reason)
                      ? '模型服务离线'
                      : '连接结束'
        this.db.record('运行中断 · ' + label, p.id)
        this.db.usage(p.id, p.liveTokens)
      }
      if (p.runner) void p.runner.dispose()
    }
    if (reason) send(p.ws, { type: 'denied', reason, retry })
    p.ws.close(1000)
    setTimeout(() => {
      if (p.ws.readyState !== WebSocket.CLOSED) p.ws.terminate()
    }, 1200).unref()
    this.broadcast()
  }
  tick() {
    const now = this.now()
    if (!this.modelInfo && now >= this.retryAfter) void this.warmup()
    if (this.peers.size || this.waiting.size) this.idleSince = now
    if (
      !this.standby &&
      this.modelInfo &&
      !this.warming &&
      !this.checking &&
      !this.updating &&
      now - this.idleSince > 90000
    ) {
      this.standby = true
      this.control.close()
      this.broadcast()
    }
    if (!this.standby && this.modelInfo && now - this.checkedAt >= (this.peers.size ? 16000 : 60000))
      void this.verify()
    if (!this.standby && this.modelInfo && this.admins.size && now - this.usageAt > 120000)
      void this.updateUsage()
    for (const p of this.connections) {
      if (
        now - p.last > (p.authorized && p.source === 'relay' ? 90000 : p.busy ? 32000 : 50000) ||
        (!p.authorized && now - p.created > (p.check ? 180000 : 35000))
      ) {
        this.detach(p, !p.authorized && p.check ? '等待确认超时' : '连接超时', !!p.authorized)
        continue
      }
      if (p.authorized && !this.db.allowed(p.id)) {
        this.detach(p, '授权已到期')
        continue
      }
      if (p.stopping && now - p.stopping > 8000) {
        this.detach(p, '任务未及时结束，已断开')
        continue
      }
      if (p.runner && !p.busy && now - p.idle > 90000) {
        void p.runner.dispose()
        p.runner = null
      }
      // A verified receipt for an ordered frame is a round trip already.
      // An active turn emits progress every 12s. Send an extra heartbeat
      // only when neither data nor those progress updates are acknowledged.
      // Old clients and ordinary WebSockets keep their original ping cadence.
      const nextPing = p.receiptHeartbeat
        ? Math.max(p.lastReceipt || 0, p.pinged || 0) + 13500
        : (p.pinged || 0) + (p.busy ? 4000 : 12000)
      if (p.ws.readyState === WebSocket.OPEN && ((!p.pinged && !p.lastReceipt) || now >= nextPing)) {
        p.pinged = now
        p.ws.ping()
      }
    }
  }
  close() {
    this.closing = true
    clearInterval(this.interval)
    this.admins.clear()
    for (const p of this.connections) this.detach(p)
    this.control.close()
  }
}
