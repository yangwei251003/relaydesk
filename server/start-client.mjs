import { fileURLToPath } from 'node:url'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { startClient } from './client.mjs'
import { safeMessage } from './guards.mjs'
import { protectDirectory } from './private-directory.mjs'
import { taskPower } from './task-power.mjs'

if (process.argv[2] !== 'client' || process.argv.slice(3).some((v) => v !== '--no-open')) {
  console.error('此安装包仅能启动副机工作台')
  process.exit(1)
}
const base = fileURLToPath(new URL('..', import.meta.url))
const appBase = process.env.LOCALAPPDATA || join(homedir(), '.local/share')
const dir = resolve(process.env.RELAYDESK_HOME || join(appBase, 'Relaydesk'), 'client')
const dist = join(base, 'dist')
if (!existsSync(join(dist, 'index.html'))) throw Error('副机文件不完整，请重新解压')
let running, power
try {
  // Accept two empty legacy directories on upgrade, never a host database.
  protectDirectory(
    dir,
    /^(?:desktop\.ini|\.DS_Store|open\.html|empty|codex-logs|device\.pem|connection\.json|plugins\.json|routing\.json)$/,
  )
  running = await startClient({
    dist,
    dir,
    custom: process.env.RELAYDESK_ORIGIN || '',
    onStop: () => {
      power?.close()
      if (running) setTimeout(() => process.exit(0), 3500).unref()
    },
  })
  power = taskPower(join(base, '副机工作台.exe'), () =>
    [...running.sessions].some((s) => s.queued?.active),
  )
  console.log('Relaydesk · 副机工作台已启动，仅监听本机回环地址。')
  process.once('SIGINT', () => running.stop())
  process.once('SIGTERM', () => running.stop())
} catch (e) {
  console.error(e.code === 'EADDRINUSE' ? '副机工作台端口已被占用，请先关闭旧版本。' : safeMessage(e))
  process.exit(e.code === 'EADDRINUSE' ? 2 : 1)
}
