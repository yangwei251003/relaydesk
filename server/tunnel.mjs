import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { guard } from './security.mjs'
export const CF_SHA = '6957105acaf646bd45a85f651057bde93738a7124dc41d6324f8abfe530a7264'
export class Tunnel {
  constructor(hub, port, config) {
    this.hub = hub
    this.port = port
    this.file = config.file
    this.custom = config.custom || ''
    this.log = config.log || (() => {})
    this.reset()
  }
  reset(state = 'local') {
    this.hub.endpoint = this.custom || 'http://127.0.0.1:' + this.port
    this.hub.tunnelState = this.custom ? 'fixed' : state
    this.hub.broadcast()
  }
  stop() {
    const child = this.child
    this.child = null
    if (child) {
      for (const p of this.hub.connections)
        if (p.source !== 'local') this.hub.detach(p, '主机已关闭外网入口')
      child.kill()
    }
    this.reset()
  }
  async toggle(enabled) {
    if (!enabled) {
      this.stop()
      return
    }
    if (this.child || this.custom) return
    guard(
      this.file && existsSync(this.file),
      '缺少外网连接组件，请安装 cloudflared 或配置固定 HTTPS 域名',
    )
    if (process.platform === 'win32' && !process.env.RELAYDESK_CLOUDFLARED) {
      guard(
        createHash('sha256').update(readFileSync(this.file)).digest('hex') === CF_SHA,
        '连接组件校验失败，未启动',
      )
    }
    this.reset('starting')
    const child = (this.child = spawn(
      this.file,
      [
        'tunnel',
        '--no-autoupdate',
        '--protocol',
        'http2',
        '--metrics',
        '127.0.0.1:0',
        '--url',
        'http://127.0.0.1:' + this.port,
      ],
      { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true },
    ))
    let output = '',
      matched = '',
      connected = false
    child.stderr.on('data', (data) => {
      if (this.child !== child) return
      output = (output + data.toString()).slice(-5000)
      const u = output.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i)
      if (u) matched = u[0]
      if (/Registered tunnel connection/.test(output)) connected = true
      if (matched && connected && this.hub.tunnelState !== 'online') {
        this.hub.endpoint = matched
        this.hub.tunnelState = 'online'
        this.hub.broadcast()
        this.log('外网隧道已连接')
      }
      if (/ERR |error="|failed/i.test(data.toString())) {
        this.log(
          '隧道诊断 ' +
            data
              .toString()
              .replace(/https?:\/\/[^\s"]+/g, '[url]')
              .replace(/[0-9a-f]{8}-[0-9a-f-]+/gi, '[id]')
              .slice(0, 190),
        )
      }
    })
    const failed = () => {
      if (this.child === child) {
        this.child = null
        this.reset('failed')
        this.log('临时外网连接已结束')
      }
    }
    child.once('error', failed)
    child.once('exit', failed)
    setTimeout(() => {
      if (this.child === child && this.hub.tunnelState === 'starting') {
        this.stop()
        this.reset('failed')
      }
    }, 55000).unref()
  }
}
