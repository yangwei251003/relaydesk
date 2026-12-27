import { fileURLToPath } from 'node:url'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawn } from 'node:child_process'
import { startHost } from './host.mjs'
import { safeMessage } from './security.mjs'
import { privateHome } from './private-home.mjs'
import { notifyOwner } from './notify.mjs'

const base = fileURLToPath(new URL('..', import.meta.url))
const mode = process.argv[2] || 'owner'
if (!['owner', 'client'].includes(mode)) throw Error('Use owner or client')
const owner = mode === 'owner'
const appBase = process.env.LOCALAPPDATA || join(homedir(), '.local/share')
const dir = resolve(process.env.RELAYDESK_HOME || join(appBase, 'Relaydesk'), mode)
const dist = join(base, 'dist')
const openBrowser = !process.argv.includes('--no-open')
const network =
  owner &&
  !process.argv.includes('--local-only') &&
  (process.argv.includes('--online') || existsSync(join(dir, 'relay.json')))
function launch(file) {
  const bin =
    process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open'
  const p = spawn(bin, [file], { windowsHide: true, detached: true, stdio: 'ignore' })
  p.on('error', () => console.log('请打开本机入口文件', file))
  p.unref()
}
if (!existsSync(join(dist, 'index.html'))) {
  console.error('请先运行 npm run build')
  process.exit(1)
}
let running
try {
  privateHome(dir)
  running = await startHost({
    owner,
    admin: owner,
    notify: owner ? notifyOwner : undefined,
    dist,
    dir,
    network,
    openBrowser,
    launch,
    custom: process.env.RELAYDESK_ORIGIN || '',
    cloudflared:
      process.env.RELAYDESK_CLOUDFLARED ||
      join(base, '.local', process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared'),
    log: (msg) => console.log(msg),
    onStop: () => {
      if (running) setTimeout(() => process.exit(0), 3500).unref()
    },
  })
  console.log('Relaydesk ' + mode + ' · 仅监听本机回环地址。入口文件 ' + running.startFile)
  process.once('SIGINT', () => running.stop())
  process.once('SIGTERM', () => running.stop())
} catch (e) {
  if (e.code === 'EADDRINUSE') {
    console.error('工作台端口已占用。请使用正在运行的本机工作台。')
    process.exit(2)
  }
  console.error(safeMessage(e))
  process.exit(1)
}
