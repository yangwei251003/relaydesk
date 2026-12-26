// Optional, user-initiated Windows setup. No credentials are copied or parsed.
import { createHash } from 'node:crypto'
import {
  createWriteStream,
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
} from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { codexPath } from '../server/codex.mjs'

const version = '0.180.0'
const url = 'https://registry.npmjs.org/@openai/codex/-/codex-0.180.0-win32-x64.tgz'
const integrity =
  'd2lvL89PG2IqUOoF66EeGOUP9swhXcXDrjcEUqf0oEwa6jUWbGGpi6pnZWugr4UsqsHNcPgMlA5JnHINRH6g0Q=='
async function install() {
  if (process.platform !== 'win32' || process.arch !== 'x64')
    throw Error('此可选安装器只支持 Windows x64')
  const home = join(process.env.LOCALAPPDATA, 'Relaydesk')
  mkdirSync(home, { recursive: true })
  const base = join(home, 'codex-' + version)
  if (existsSync(base)) throw Error('安装目录已存在。请保留原文件并检查其中的 Codex。')
  const tmp = mkdtempSync(join(home, 'installer-'))
  const file = join(tmp, 'codex.tgz')
  console.log('正在从 npm 下载官方 @openai/codex 的 Windows x64 发行包…')
  const r = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(300000) })
  if (!r.ok || !r.body) throw Error('官方下载未完成')
  await pipeline(r.body, createWriteStream(file, { flags: 'wx' }))
  const hash = createHash('sha512')
  for await (const data of createReadStream(file)) hash.update(data)
  if (hash.digest('base64') !== integrity) throw Error('官方包校验失败，未解压或执行')
  const staged = join(tmp, 'verified')
  mkdirSync(staged)
  const x = spawnSync(
    join(process.env.SystemRoot, 'System32', 'tar.exe'),
    ['-xzf', file, '-C', staged],
    { windowsHide: true },
  )
  if (x.status !== 0) throw Error('解压失败')
  const relative = 'package/vendor/x86_64-pc-windows-msvc/bin/codex.exe'
  const bin = join(staged, relative)
  if (
    !existsSync(bin) ||
    spawnSync(bin, ['--version'], { windowsHide: true, encoding: 'utf8' }).stdout?.trim() !==
      'codex-cli ' + version
  )
    throw Error('安装验证失败')
  renameSync(staged, base)
  console.log('已安装到当前用户目录，未修改系统 PATH。')
  return join(base, relative)
}
try {
  const cli = codexPath() || (await install())
  const status = spawnSync(cli, ['login', 'status'], { encoding: 'utf8', windowsHide: true })
  if (
    status.status === 0 &&
    /logged in using ChatGPT/i.test((status.stdout || '') + (status.stderr || ''))
  ) {
    console.log('已使用 ChatGPT 登录。可以打开本机连接器。')
  } else if (status.status === 0) {
    console.log(
      '当前 Codex 使用其他登录方式。为保护已有配置，未替换。请在官方客户端自行切换为 ChatGPT 登录。',
    )
  } else {
    console.log('下面由官方 Codex 打开浏览器。请本人登录与主机相同的 ChatGPT 账号。')
    const done = spawnSync(cli, ['login'], { stdio: 'inherit' })
    process.exitCode = done.status || 0
  }
} catch (e) {
  console.error(e.message)
  process.exitCode = 1
}
