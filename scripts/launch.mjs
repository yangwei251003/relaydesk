import { existsSync, readFileSync } from 'node:fs'
import { get } from 'node:http'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { codexPath } from '../server/codex.mjs'
const base = fileURLToPath(new URL('..', import.meta.url))
const mode = process.argv[2] || 'owner'
if (!['owner', 'client'].includes(mode)) throw Error('Invalid role')
const dir = resolve(
  process.env.RELAYDESK_HOME ||
    join(process.env.LOCALAPPDATA || join(homedir(), '.local/share'), 'Relaydesk'),
  mode,
)
const page = join(dir, 'open.html')
const port = mode === 'owner' ? 43791 : 43793
function current() {
  return new Promise((res) => {
    if (!existsSync(page)) {
      res(false)
      return
    }
    const id = readFileSync(page, 'utf8').match(/instance=([a-zA-Z0-9_-]{24})"/)?.[1]
    if (!id) {
      res(false)
      return
    }
    const req = get(
      { hostname: '127.0.0.1', port, path: '/instance', agent: false, timeout: 1000 },
      (r) => {
        let proof = ''
        r.on('data', (c) => {
          proof += c
          if (proof.length > 64) req.destroy()
        })
        r.on('end', () => res(r.statusCode === 200 && proof === id))
        r.on('error', () => res(false))
      },
    )
    req.on('error', () => res(false))
    req.on('timeout', () => {
      req.destroy()
      res(false)
    })
  })
}
function show() {
  if (!process.argv.includes('--no-open')) {
    const opener =
      process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open'
    const app = spawn(opener, [page], { windowsHide: true, detached: true, stdio: 'ignore' })
    app.on('error', () => console.log('请在浏览器打开本机文件 ' + page))
    app.unref()
  }
  console.log('Relaydesk 已就绪 · ' + (mode === 'owner' ? '主机工作台' : '本机连接器'))
}
async function run() {
  if (await current()) {
    show()
    return
  }
  const executable = codexPath()
  if (!executable) {
    console.error('没有检测到 Codex。请先运行“安装或登录Codex”，或安装官方 Codex 客户端并登录。')
    process.exitCode = 3
    return
  }
  const env = { ...process.env, RELAYDESK_CODEX: executable }
  env.NO_PROXY = [env.NO_PROXY, '127.0.0.1', 'localhost'].filter(Boolean).join(',')
  const p = spawn(
    process.execPath,
    ['--use-env-proxy', join(base, 'server/start.mjs'), mode, '--no-open'],
    {
      windowsHide: true,
      detached: true,
      stdio: 'ignore',
      cwd: base,
      env,
    },
  )
  let exited = false
  p.on('exit', () => (exited = true))
  p.on('error', () => (exited = true))
  p.unref()
  for (let n = 0; n < 70; n++) {
    await delay(250)
    if (await current()) {
      show()
      return
    }
    if (exited) break
  }
  console.error('启动未完成。请检查本机端口 ' + port + ' 以及 Relaydesk 运行目录。')
  process.exitCode = 1
}
await run()
