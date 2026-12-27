import { mkdirSync, chmodSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { Registry, guard, safeMessage } from './security.mjs'
import { CodexProcess, codexPath } from './codex.mjs'
import { httpService } from './http.mjs'
import { OwnerSession } from './owner-session.mjs'
import { serveLocal } from './local-ui.mjs'
import { startClient } from './client.mjs'
import { Hub } from './hub.mjs'
import { Tunnel } from './tunnel.mjs'
import { relayConfig, CloudLink } from './relay.mjs'

export async function startHost(options) {
  const { dir, dist, owner, openBrowser = false, network = false, log = () => {} } = options
  if (!owner)
    return startClient({ ...options, dist: options.publicDist || join(dirname(dist), 'dist-client') })
  const port = options.port || 43791
  const gatewayPort = options.gatewayPort || 43792
  const clientPort = options.clientPort || 43793
  const cwd = join(dir, 'empty')
  const logDir = join(dir, 'codex-logs')
  for (const f of [dir, cwd, logDir]) mkdirSync(f, { recursive: true, mode: 0o700 })
  if (process.platform !== 'win32') chmodSync(dir, 0o700)
  const exe = options.exe || (!options.newRpc && codexPath())
  const newRpc = options.newRpc || (() => new CodexProcess({ exe, cwd, logDir }))
  const custom = options.custom || ''
  if (custom) guard(/^https:\/\/[a-z0-9.-]+(:\d{1,5})?$/.test(custom), '固定入口应为 HTTPS 域名')
  const db = new Registry(join(dir, 'devices.sqlite'))
  const hub = new Hub({ db, newRpc, control: newRpc(), notify: options.notify })
  const cfg = !custom && options.useCloud !== false ? relayConfig(dir) : null
  const tunnel = cfg
    ? new CloudLink(hub, gatewayPort, cfg)
    : new Tunnel(hub, gatewayPort, { file: options.cloudflared, custom, log })
  const gateway = httpService({
    port: gatewayPort,
    dist: options.publicDist || join(dirname(dist), 'dist-client'),
    origin: () => (cfg ? 'http://127.0.0.1:' + gatewayPort : hub.endpoint),
    clientPort,
    handler: (ws, source) => hub.attach(ws, source),
  })
  const local = await serveLocal({
    dir,
    dist,
    port,
    Session: OwnerSession,
    query: options.admin ? '&admin=1' : '',
    sessionOptions: { gatewayPort, newRpc, hub, tunnel, custom },
    afterStop: () => {
      tunnel.stop()
      hub.close()
      gateway.close()
      db.close()
      options.onStop?.()
    },
  })
  try {
    await gateway.start()
  } catch (e) {
    await local.stop()
    throw e
  }
  void hub.warmup()
  if (network)
    void tunnel.toggle(true).catch((e) => {
      hub.tunnelState = 'failed'
      log(safeMessage(e))
      hub.broadcast()
    })
  if (openBrowser) options.launch?.(local.startFile)
  return { ...local, gateway, hub, tunnel }
}
