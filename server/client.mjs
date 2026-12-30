import { routingMemory } from './task-routing.mjs'
import { mkdirSync, chmodSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { guard } from './guards.mjs'
import { readDeviceKey, NativeSession } from './native.mjs'
import { serveLocal } from './local-ui.mjs'

export async function startClient(options) {
  const { dir, dist, custom = '' } = options
  if (custom) guard(/^https:\/\/[a-z0-9.-]+(:\d{1,5})?$/.test(custom), '固定入口应为 HTTPS 域名')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (process.platform !== 'win32') chmodSync(dir, 0o700)
  const link = join(dir, 'connection.json')
  const local = await serveLocal({
    dir,
    dist,
    port: options.port || 43793,
    Session: NativeSession,
    afterStop: options.onStop,
    sessionOptions: {
      gatewayPort: options.gatewayPort || 43792,
      custom,
      pluginFile: join(dir, 'plugins.json'),
      routing: routingMemory(dir),
      deviceKey: readDeviceKey(dir),
      saved() {
        try {
          return JSON.parse(readFileSync(link, 'utf8'))
        } catch {
          return null
        }
      },
      save(item) {
        writeFileSync(link, JSON.stringify(item), { mode: 0o600 })
      },
    },
  })
  if (options.openBrowser) options.launch?.(local.startFile)
  return local
}
