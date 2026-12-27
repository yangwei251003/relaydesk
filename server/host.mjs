import { mkdirSync, existsSync, readFileSync, writeFileSync, chmodSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { secret, Registry, guard, safeMessage } from './security.mjs'
import { CodexProcess, codexPath } from './codex.mjs'
import { httpService } from './http.mjs'
import { readDeviceKey, NativeSession } from './native.mjs'
import { Hub } from './hub.mjs'
import { Tunnel } from './tunnel.mjs'
import { relayConfig, CloudLink } from './relay.mjs'

export async function startHost(options) {
  const { dir, dist, owner, openBrowser = false, network = false, log = () => {} } = options
  const port = options.port || (owner ? 43791 : 43793)
  const gatewayPort = options.gatewayPort || 43792
  const clientPort = options.clientPort || 43793
  const token = secret()
  const localOrigin = 'http://127.0.0.1:' + port
  const launchId = secret(18)
  const url =
    localOrigin +
    '/#local=' +
    token +
    (owner && options.admin ? '&admin=1' : '') +
    '&instance=' +
    launchId
  const startFile = join(dir, 'open.html')
  const cwd = join(dir, 'empty')
  const logDir = join(dir, 'codex-logs')
  for (const f of [dir, cwd, logDir]) mkdirSync(f, { recursive: true, mode: 0o700 })
  if (process.platform !== 'win32') chmodSync(dir, 0o700)
  const exe = owner && (options.exe || (!options.newRpc && codexPath()))
  const newRpc = options.newRpc || (() => new CodexProcess({ exe, cwd, logDir }))
  const custom = options.custom || ''
  if (custom) guard(/^https:\/\/[a-z0-9.-]+(:\d{1,5})?$/.test(custom), '固定入口应为 HTTPS 域名')
  const db = owner ? new Registry(join(dir, 'devices.sqlite')) : null
  const hub = owner ? new Hub({ db, newRpc, control: newRpc(), notify: options.notify }) : null
  const cfg = owner && !custom && options.useCloud !== false ? relayConfig(dir) : null
  const tunnel = hub
    ? cfg
      ? new CloudLink(hub, gatewayPort, cfg)
      : new Tunnel(hub, gatewayPort, { file: options.cloudflared, custom, log })
    : null
  const linkPath = join(dir, 'connection.json')
  const sessions = new Set()
  let stopping = false
  const stop = async () => {
    if (stopping) return
    stopping = true
    for (const s of sessions) s.dispose()
    tunnel?.stop()
    hub?.close()
    priv.close()
    gateway?.close()
    db?.close()
    try {
      if (readFileSync(startFile, 'utf8').includes(launchId)) unlinkSync(startFile)
    } catch {}
    options.onStop?.()
  }
  const opts = {
    port,
    gatewayPort,
    newRpc,
    pluginFile: owner ? null : join(dir, 'plugins.json'),
    secret: token,
    hub,
    tunnel,
    custom,
    deviceKey: owner ? null : readDeviceKey(dir),
    shutdown: () => setTimeout(stop, 80),
    saved() {
      try {
        return JSON.parse(readFileSync(linkPath, 'utf8'))
      } catch {
        return null
      }
    },
    save(item) {
      writeFileSync(linkPath, JSON.stringify(item), { mode: 0o600 })
    },
  }
  const priv = httpService({
    port,
    dist,
    local: true,
    launchId,
    origin: () => localOrigin,
    handler: (ws) => {
      const s = new NativeSession(ws, opts)
      sessions.add(s)
      ws.once('close', () => sessions.delete(s))
    },
  })
  const gateway = hub
    ? httpService({
        port: gatewayPort,
        dist,
        origin: () => (cfg ? 'http://127.0.0.1:' + gatewayPort : hub.endpoint),
        clientPort,
        handler: (ws, source) => hub.attach(ws, source),
      })
    : null
  try {
    await priv.start()
    if (gateway) await gateway.start()
  } catch (e) {
    await stop()
    throw e
  }
  writeFileSync(
    startFile,
    '<!DOCTYPE html><html lang="zh"><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>Relaydesk</title><meta http-equiv="refresh" content="0; url=' +
      url +
      '"><a rel="noreferrer" href="' +
      url +
      '">打开本机工作台</a></html>',
    { mode: 0o600 },
  )
  if (hub) void hub.warmup()
  if (network && tunnel)
    void tunnel.toggle(true).catch((e) => {
      hub.tunnelState = 'failed'
      log(safeMessage(e))
      hub.broadcast()
    })
  if (openBrowser) options.launch?.(startFile)
  return { url, startFile, localOrigin, priv, gateway, hub, tunnel, stop, sessions }
}
