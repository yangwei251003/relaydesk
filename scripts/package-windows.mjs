import {
  mkdirSync,
  existsSync,
  readFileSync,
  writeFileSync,
  copyFileSync,
  cpSync,
  readdirSync,
} from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { randomUUID } from 'node:crypto'
import { zipSync } from 'fflate'
import { statSync } from 'node:fs'
import './notices.mjs'

if (process.platform !== 'win32' || process.arch !== 'x64')
  throw Error('Build on Windows x64 with an official Node.js executable')
const temp = resolve('release', randomUUID())
const name = 'Relaydesk-Windows-x64'
const dest = join(temp, name)
const out = resolve('release', name + '.zip')
mkdirSync(dest, { recursive: true })
const license = process.env.NODE_LICENSE || '.local/node-license.txt'
if (!existsSync(license) || !readFileSync(license, 'utf8').includes('Copyright Node.js contributors'))
  throw Error('Supply NODE_LICENSE from the matching Node.js release')
const into = (p) => join(dest, p)
for (const sub of ['runtime', 'scripts', 'server', 'shared', 'node_modules']) mkdirSync(into(sub))
for (const fname of ['LICENSE', 'THIRD-PARTY-NOTICES.txt']) copyFileSync(fname, into(fname))
for (const sub of ['server', 'shared']) {
  for (const item of readdirSync(sub))
    if (/^[\w-]+\.mjs$/.test(item)) copyFileSync(join(sub, item), into(join(sub, item)))
}
for (const item of ['launch.mjs', 'setup-codex.mjs'])
  copyFileSync(join('scripts', item), into(join('scripts', item)))
for (const item of ['fflate', 'tweetnacl', 'ws'])
  cpSync(join('node_modules', item), into(join('node_modules', item)), { recursive: true })
cpSync('dist', into('dist'), { recursive: true })
const runtime = into('runtime/node.exe')
copyFileSync(process.execPath, runtime)
copyFileSync(license, into('runtime/LICENSE.txt'))
const signature = execFileSync(
  join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
  [
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    "$s=Get-AuthenticodeSignature -LiteralPath $env:RELAYDESK_BINARY; if($s.Status -eq 'Valid' -and $s.SignerCertificate.Subject -like '*OpenJS Foundation*'){Write-Output 'OK'}",
  ],
  {
    windowsHide: true,
    encoding: 'utf8',
    env: {
      ...process.env,
      PSModulePath: join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/Modules'),
      RELAYDESK_BINARY: runtime,
    },
  },
)
if (signature.trim() !== 'OK') throw Error('Node.js signature could not be verified')
const scripts = {
  主机工作台: 'launch.mjs owner',
  本机连接器: 'launch.mjs client',
  安装或登录Codex: 'setup-codex.mjs',
}
for (const [label, arg] of Object.entries(scripts)) {
  const data = [
    '@echo off',
    'setlocal',
    'chcp 65001 >nul',
    'cd /d "%~dp0"',
    '"runtime\\node.exe" --use-env-proxy scripts\\' + arg,
    label.includes('Codex') ? 'pause' : 'if errorlevel 1 pause',
    'endlocal',
    '',
  ].join('\r\n')
  writeFileSync(into(label + '.cmd'), data, 'ascii')
}
writeFileSync(
  into('使用说明.txt'),
  '\uFEFF' +
    [
      'Relaydesk 个人多设备工作台',
      '',
      '本程序仅供本人设备使用，不共享账号。请完整解压到当前 Windows 用户的个人目录。',
      '使用本机已安装的官方 Codex 和已登录的本人 ChatGPT 账号，不复制任何登录凭据。',
      '',
      '在另一台电脑使用已有主机',
      '1. 如未安装官方 Codex，运行「安装或登录Codex.cmd」。首次登录请本人在官方页面完成。',
      '2. 运行「本机连接器.cmd」，输入主机生成的完整邀请链接，核对主机上的配对数字。',
      '3. 在连接器中打开本机可信项目，使用本机命令、Git、依赖、插件和技能。',
      '',
      '本机作为新的主机',
      '运行「主机工作台.cmd」，首次配置参见 https://github.com/yangwei251003/relaydesk 。',
      '新安装不附带任何人的中继配置、密钥、会话或账号。本机已有配置保留在 %LOCALAPPDATA%\\Relaydesk。',
      '保持电脑开机联网。关闭网页不会关闭后台服务，可从设置里关闭主机。',
      '',
      '仅使用网页时，直接在自己设备的现代浏览器打开主机生成的邀请链接。',
      '浏览器模式允许选择文件夹和确认写入，无法直接使用系统终端。',
      '请勿转发邀请或本机入口文件。撤销只影响本工作台。请勿在公共电脑上配对。',
      '',
      '运行时 Node.js ' + process.version + '。随附第三方许可证。应用与 OpenAI 无隶属关系。',
    ].join('\r\n'),
  'utf8',
)
const invalid = readdirSync(dest, { recursive: true }).filter((item) =>
  /(?:^|[\\/])(?:\.local|\.env|auth\.json|device\.pem|relay\.json|open\.html|.+\.sqlite.*|.+\.dpapi|.+\.key|.+\.log)$/.test(
    item,
  ),
)
if (invalid.length) throw Error('Private files found')
const contents = {}
for (const path of readdirSync(dest, { recursive: true })) {
  if (!statSync(into(path)).isFile()) continue
  contents[name + '/' + path.replaceAll('\\', '/')] = readFileSync(into(path))
}
writeFileSync(out, zipSync(contents, { level: 6 }))
const digest = createHash('sha256').update(readFileSync(out)).digest('hex')
writeFileSync(out + '.sha256', digest + '  ' + name + '.zip\n')
console.log(JSON.stringify({ name, digest, staging: temp }))
