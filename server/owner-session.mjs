import { NativeSession } from './native.mjs'
import { guard } from './guards.mjs'
import { TurnRunner } from './tasks.mjs'
import { loadExtensions } from './codex.mjs'
import { localEnvironment } from './environment.mjs'
import { describeProject } from './project.mjs'

// This subclass is created only by the host's authenticated loopback endpoint.
export class OwnerSession extends NativeSession {
  get owner() {
    return true
  }
  get role() {
    return 'owner'
  }
  onLocalReady(m) {
    if (m.adminUI === true && this.opts.hub.takeInviteIntent()) this.emit({ type: 'showInvite' })
    this.opts.hub.registerAdmin(this.ws)
  }
  async init() {
    await this.opts.hub.account()
    this.models = this.opts.hub.modelInfo.models
    await super.init()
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
    if (!this.auth) return super.receive(m)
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

    if (m.type === 'start') {
      guard(!this.starting && !this.runner?.run && !this.choosing && !this.testing, '当前设备正忙')
      guard(
        (this.cwd || m.task?.image === true) && m.task?.scope === this.cwd,
        '请打开要运行任务的本机项目',
      )
      this.starting = true
      try {
        await this.ownerEngine()
        guard(this.cwd === m.task.scope && this.alive && !this.choosing, '项目已变更')
        await this.runner.start(m.task, this.cwd)
      } finally {
        this.starting = false
      }
      return
    }
    return super.receive(m)
  }
  async extensions() {
    await this.ownerEngine()
    const cwd = this.cwd || this.rpc.cwd
    const { bindings, entries, warnings } = await loadExtensions(this.rpc, cwd)
    if ((this.cwd || this.rpc.cwd) !== cwd || !this.alive) return
    this.runner.bindings = bindings
    this.emit({ type: 'extensions', entries, warnings })
    this.emit({ type: 'deviceInfo', info: this.cwd ? describeProject(this.cwd) : localEnvironment() })
  }

  dispose() {
    if (!this.alive) return
    super.dispose()
    if (this.runner) void this.runner.dispose()
    else this.rpc?.close()
  }
}
