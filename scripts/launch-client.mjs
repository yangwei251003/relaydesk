import { fileURLToPath } from 'node:url'
import { join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { launchDesk } from './launch-ui.mjs'

if (process.argv[2] !== 'client' || process.argv.slice(3).some((v) => v !== '--no-open')) {
  console.error('此安装包仅能启动副机工作台')
  process.exit(1)
}
const base = fileURLToPath(new URL('..', import.meta.url))
const dir = resolve(
  process.env.RELAYDESK_HOME ||
    join(process.env.LOCALAPPDATA || join(homedir(), '.local/share'), 'Relaydesk'),
  'client',
)
await launchDesk({
  mode: 'client',
  base,
  port: 43793,
  page: join(dir, 'open.html'),
  caption: '副机工作台',
})
