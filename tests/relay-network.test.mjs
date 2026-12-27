import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { createServer as createTcpServer } from 'node:net'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { RelaySocket } from '../server/relay-socket.mjs'
import { CloudLink } from '../server/relay.mjs'

const execute = promisify(execFile)

test('broker reconnection keeps the public address until the owner disables remote access', () => {
  const hub = { connections: [], broadcast() {} }
  const cfg = { url: 'https://example.invalid/#relay=test' }
  const link = new CloudLink(hub, 43792, cfg)
  assert.equal(hub.endpoint, 'http://127.0.0.1:43792')
  for (const status of ['starting', 'online', 'failed', 'starting', 'online']) {
    link.state(status)
    assert.equal(hub.tunnelState, status)
    assert.equal(hub.endpoint, cfg.url)
  }
  link.stop()
  assert.equal(hub.tunnelState, 'local')
  assert.equal(hub.endpoint, 'http://127.0.0.1:43792')
})

test('native relay sockets refuse plaintext without attempting a connection', () => {
  assert.throws(() => new RelaySocket('ws://localhost'), /安全连接/)
})

test('relay upgrades apply the launcher HTTPS proxy and NO_PROXY with no external traffic', async (t) => {
  const tunnels = []
  const proxy = createServer()
  proxy.on('connect', (req, socket) => {
    tunnels.push(req.url)
    socket.end('HTTP/1.1 502 Test proxy\r\nConnection: close\r\n\r\n')
  })
  let direct = 0
  const local = createTcpServer((socket) => {
    direct++
    socket.destroy()
  })
  for (const server of [proxy, local]) {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(() => server.close())
  }
  const env = { ...process.env }
  for (const name of Object.keys(env)) if (/^(?:https?|no|all)_proxy$/i.test(name)) delete env[name]
  env.HTTPS_PROXY = 'http://127.0.0.1:' + proxy.address().port
  env.NO_PROXY = '127.0.0.1'
  const entry = new URL('../server/relay-socket.mjs', import.meta.url).href
  const target = 'wss://127.0.0.1:' + local.address().port
  const js = `
    import { RelaySocket } from ${JSON.stringify(entry)}
    for (const url of ['wss://relay.invalid/test?only=inside-tls', ${JSON.stringify(target)}]) {
      await new Promise((resolve, reject) => {
        const ws = new RelaySocket(url)
        ws.on('error', resolve)
        ws.on('open', () => reject(new Error('expected test endpoint to reject')))
      })
    }
  `
  await execute(process.execPath, ['--use-env-proxy', '--input-type=module', '-e', js], {
    env,
    windowsHide: true,
    timeout: 15000,
  })
  assert.deepEqual(tunnels, ['relay.invalid:443'])
  assert.equal(direct, 1)
})
