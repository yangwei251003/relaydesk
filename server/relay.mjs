import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import nacl from 'tweetnacl'
import { RelaySocket } from './relay-socket.mjs'
import { b64, decodeAddress, serveRelay } from '../shared/relay.mjs'
import { guard } from './security.mjs'

export function relayConfig(dir) {
  const loc = join(dir, 'relay.json'),
    key = join(dir, 'relay-private.key')
  if (!existsSync(loc)) return null
  const cfg = JSON.parse(readFileSync(loc, 'utf8').replace(/^\uFEFF/, ''))
  if (!existsSync(key)) writeFileSync(key, nacl.box.keyPair().secretKey, { mode: 0o600, flag: 'wx' })
  const privateKey = readFileSync(key)
  guard(privateKey.length === 32, '主机密钥长度有误')
  const host = b64(nacl.box.keyPair.fromSecretKey(privateKey).publicKey)
  const address = [cfg.ref, cfg.key, host].join('.')
  decodeAddress(address)
  const site = new URL(cfg.site)
  guard(
    site.protocol === 'https:' && !site.username && !site.password && !site.search,
    '请提供独立的 HTTPS 工作台网址',
  )
  site.hash = 'relay=' + address
  return { address, privateKey, url: site.href }
}
export class CloudLink {
  constructor(hub, port, config) {
    this.hub = hub
    this.cfg = config
    this.local = 'http://127.0.0.1:' + port
    this.delay = 1500
    this.state('local')
  }
  state(status) {
    this.hub.tunnelState = status
    // A temporary broker outage must never replace a valid QR with loopback.
    this.hub.endpoint = status === 'local' ? this.local : this.cfg.url
    this.hub.broadcast()
  }
  stop() {
    this.enabled = false
    this.delay = 1500
    for (const p of this.hub.connections)
      if (p.source === 'relay') this.hub.detach(p, '主机已关闭远程连接', true)
    clearTimeout(this.timer)
    this.active?.close()
    this.active = null
    this.state('local')
  }
  async toggle(enable) {
    if (!enable) {
      this.stop()
      return
    }
    if (this.active) return
    clearTimeout(this.timer)
    this.enabled = true
    this.state('starting')
    this.active = serveRelay(
      this.cfg.address,
      this.cfg.privateKey,
      RelaySocket,
      (socket) => this.hub.attach(socket, 'relay'),
      (ready, reason, recovering) => {
        if (ready) {
          this.delay = 1500
          this.state('online')
          return
        }
        if (recovering && this.enabled) {
          this.state('starting')
          return
        }
        this.active = null
        if (!this.enabled) return
        this.state('failed')
        clearTimeout(this.timer)
        this.timer = setTimeout(() => this.toggle(true), this.delay)
        this.delay = Math.min(this.delay * 2, 15000)
      },
    )
  }
}
