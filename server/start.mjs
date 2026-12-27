import { fileURLToPath } from 'node:url'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawn } from 'node:child_process'
import { startHost } from './host.mjs'
import { safeMessage } from './security.mjs'
import { privateHome } from './private-home.mjs'
import { notifyOwner } from './notify.mjs'
import { ownerTray } from './owner-tray.mjs'
import { taskPower } from './task-power.mjs'

const base = fileURLToPath(new URL('..', import.meta.url))
const mode = process.argv[2] || 'owner'
if (mode === 'owner' && existsSync(join(base, 'runtime/client-only'))) throw Error('副机应用无主机权限')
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
let running, tray, power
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
      tray?.close()
      power?.close()
      if (running) setTimeout(() => process.exit(0), 3500).unref()
    },
  })
  power = taskPower(
    join(base, owner ? '主机工作台.exe' : '副机工作台.exe'),
    () =>
      [...running.sessions].some((s) => s.queued?.active || s.runner?.run) ||
      (!!running.hub &&
        [...running.hub.connections].some((p) => p.alive && p.authorized && (p.busy || p.uploading))),
  )
  if (owner && process.platform === 'win32') {
    tray = ownerTray({
      exe: join(base, 'runtime', 'RelaydeskTray.exe'),
      open: () => launch(running.startFile),
      refresh: () => void running.hub.warmup(),
      getState: () => running.hub.snapshot(),
    })
    running.hub.statusChanged = () => tray?.update()
  }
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
