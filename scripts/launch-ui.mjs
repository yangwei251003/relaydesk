import { release } from '../shared/release.mjs'
import { existsSync, readFileSync } from 'node:fs'
import { get } from 'node:http'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
export async function launchDesk({ mode, base, port, page, caption, prepare, findExecutable }) {
  let mismatch = false
  function current() {
    return new Promise((res) => {
      if (!existsSync(page)) {
        res(false)
        return
      }
      let id
      try {
        id = readFileSync(page, 'utf8').match(/instance=([a-zA-Z0-9_-]{24})"/)?.[1]
      } catch {
        res(false)
        return
      }
      if (!id) {
        res(false)
        return
      }
      const req = get(
        { hostname: '127.0.0.1', port, path: '/instance', agent: false, timeout: 2200 },
        (r) => {
          let proof = ''
          r.on('data', (c) => {
            proof += c
            if (proof.length > 64) req.destroy()
          })
          r.on('end', () => {
            const match = r.statusCode === 200 && proof === id
            if (match) mismatch = r.headers['x-relaydesk-version'] !== release
            res(match)
          })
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
  async function show() {
    if (mismatch) {
      console.error(
        '另一版本的' +
          caption +
          '正在运行。请先保存任务，在原版本中退出后台服务，再启动 ' +
          release +
          '。无需删除配对或浏览器数据。',
      )
      process.exitCode = 4
      return
    }
    if (!process.argv.includes('--no-open')) {
      if (prepare) await prepare()
      const opener =
        process.platform === 'win32'
          ? 'explorer.exe'
          : process.platform === 'darwin'
            ? 'open'
            : 'xdg-open'
      const app = spawn(opener, [page], { windowsHide: true, detached: true, stdio: 'ignore' })
      app.on('error', () => console.log('请在浏览器打开本机文件 ' + page))
      app.unref()
    }
    console.log('Relaydesk 已就绪 · ' + caption)
  }
  async function run() {
    if (await current()) {
      await show()
      return
    }
    const executable = findExecutable?.()
    if (findExecutable && !executable) {
      process.exitCode = 3
      return
    }
    const env = { ...process.env }
    if (executable) env.RELAYDESK_CODEX = executable
    else delete env.RELAYDESK_CODEX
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
    let exited = false,
      exitCode
    p.on('exit', (code) => {
      exited = true
      exitCode = code
    })
    p.on('error', () => (exited = true))
    p.unref()
    const deadline = Date.now() + 48000
    while (Date.now() < deadline) {
      await delay(250)
      if (await current()) {
        await show()
        return
      }
      if (exited) break
    }
    console.error(
      exitCode === 2
        ? '本机端口 ' + port + ' 正在使用。请先退出旧服务或检查其他应用。'
        : exited
          ? '启动未完成。请检查是否完整解压、数据目录读写权限和 Windows 系统组件。'
          : '后台服务仍未就绪。请稍后重新打开' + caption + '，无需重复解压。',
    )
    process.exitCode = 1
  }
  await run()
}
