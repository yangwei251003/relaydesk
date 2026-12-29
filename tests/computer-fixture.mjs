import { join, resolve, dirname, basename } from 'node:path'
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { createPublicKey } from 'node:crypto'
import { FakeRpc, loopbackPorts } from './fixture.mjs'
export async function wait(fn, ms = 20000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const value = await fn()
    if (value) return value
    await delay(70)
  }
  throw Error('Fixture did not receive expected state')
}
export class Model extends FakeRpc {
  replies = new Map()
  count = 0
  send(m) {
    this.replies.set(m.id, m.result)
  }
  async invoke(tool, args) {
    const id = ++this.count
    this.emit('event', {
      id,
      method: 'item/tool/call',
      params: { threadId: 'test', turnId: 'run', tool, arguments: args },
    })
    return wait(() => this.replies.get(id), tool === 'test_local_page' ? 65000 : 30000)
  }
  complete() {
    this.emit('event', {
      method: 'turn/completed',
      params: { threadId: 'test', turn: { id: 'run', status: 'completed' } },
    })
  }
}
export function makeRoot() {
  const root = mkdtempSync(join(realpathSync.native(process.cwd()), '.relaydesk-qa-'))
  const home = join(root, 'test-user')
  mkdirSync(home)
  for (const name of ['Documents', 'Downloads', 'Desktop', '项目']) mkdirSync(join(home, name))
  return {
    root,
    home,
    project: join(home, '项目'),
    outside: join(home, 'Documents'),
    cleanup: () => {
      if (
        dirname(root) === realpathSync.native(process.cwd()) &&
        basename(root).startsWith('.relaydesk-qa-') &&
        realpathSync.native(root) === root
      )
        rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 })
    },
  }
}
export async function browserFixture() {
  const folders = makeRoot()
  const { root, home } = folders
  process.env.HOME = process.env.USERPROFILE = home
  process.env.LOCALAPPDATA = join(home, 'AppData', 'Local')
  mkdirSync(process.env.LOCALAPPDATA, { recursive: true })
  process.env.RELAYDESK_HOME = join(root, 'private')
  mkdirSync(process.env.RELAYDESK_HOME)
  const { startHost } = await import('../server/host.mjs')
  const { keyId } = await import('../server/security.mjs')
  const [port, gatewayPort, clientPort] = await loopbackPorts(3)
  const base = { dist: resolve('dist'), gatewayPort, clientPort }
  const owner = await startHost({
    ...base,
    owner: true,
    port,
    dir: join(root, 'private', 'owner'),
    newRpc: () => new Model(),
  })
  const dir = join(root, 'private', 'client')
  const device = await startHost({
    ...base,
    owner: false,
    port: clientPort,
    dir,
    newRpc: () => {
      throw Error('No model on device')
    },
  })
  const name = '副机测试'
  const pub = createPublicKey(readFileSync(join(dir, 'device.pem')))
    .export({ format: 'der', type: 'spki' })
    .toString('base64url')
  const { id } = keyId(pub)
  const db = owner.hub.db
  db.request(id, name, 'native', db.issue(1).code)
  db.transition(id, 'approve')
  writeFileSync(
    join(dir, 'connection.json'),
    JSON.stringify({ url: 'http://127.0.0.1:' + gatewayPort + '/', name }),
  )
  return {
    ...folders,
    device,
    owner,
    id,
    peer: () => owner.hub.peers.get(id),
    session: () => [...device.sessions][0],
    async close() {
      await device.stop()
      await owner.stop()
      await delay(200)
      folders.cleanup()
    },
  }
}
