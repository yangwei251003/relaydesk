import { existsSync, readFileSync } from 'node:fs'
import { launchDesk } from './launch-ui.mjs'
import { fileURLToPath } from 'node:url'
import { join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { codexPath } from '../server/codex.mjs'
import { WebSocket } from 'ws'
const base = fileURLToPath(new URL('..', import.meta.url))
const mode = process.argv[2] || 'owner'
if (!['owner', 'client'].includes(mode)) throw Error('Invalid role')
if (mode === 'owner' && existsSync(join(base, 'runtime/client-only'))) throw Error('副机应用无主机权限')
const dir = resolve(
  process.env.RELAYDESK_HOME ||
    join(process.env.LOCALAPPDATA || join(homedir(), '.local/share'), 'Relaydesk'),
  mode,
)
const page = join(dir, 'open.html')
const port = mode === 'owner' ? 43791 : 43793
async function prepareInvite() {
  const link = new URL(readFileSync(page, 'utf8').match(/href="([^"]+)"/)?.[1] || 'about:blank')
  const origin = 'http://127.0.0.1:43791'
  if (link.origin !== origin) return false
  const secret = new URLSearchParams(link.hash.slice(1)).get('local')
  if (!secret) return false
  return new Promise((resolve) => {
    const socket = new WebSocket('ws://127.0.0.1:43791/local', { origin, handshakeTimeout: 4000 })
    const timer = setTimeout(() => end(false), 9000)
    function end(ok) {
      clearTimeout(timer)
      socket.close()
      resolve(ok)
    }
    socket.on('error', () => end(false))
    socket.on('close', () => {
      clearTimeout(timer)
      resolve(false)
    })
    socket.on('message', (bytes) => {
      try {
        const m = JSON.parse(bytes.toString())
        if (m.type === 'local') socket.send(JSON.stringify({ type: 'localAuth', secret }))
        if (m.type === 'localReady')
          socket.send(JSON.stringify({ type: 'admin', action: 'prepareInvite' }))
        if (m.type === 'prepared') end(true)
        if (m.type === 'error') end(false)
      } catch {
        end(false)
      }
    })
  })
}

await launchDesk({
  mode,
  base,
  port,
  page,
  caption: mode === 'owner' ? '主机工作台' : '副机工作台',
  prepare:
    mode === 'owner' && process.argv.includes('--invite')
      ? async () => {
          if (!(await prepareInvite())) console.log('请在「设备管理」中检查现有邀请。')
        }
      : undefined,
  findExecutable:
    mode === 'owner'
      ? () => {
          const executable = codexPath()
          if (!executable) console.error('没有检测到 Codex。请安装官方 Codex 客户端并登录。')
          return executable
        }
      : undefined,
})
