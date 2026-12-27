// One architecture-independent client archive. Node.js and the official Codex
// binary are resolved on the target computer, never copied from another OS.
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync, statSync, readdirSync, mkdirSync } from 'node:fs'
import { zipSync, strToU8 } from 'fflate'
import './notices.mjs'
import { rtcFiles } from './rtc-bundle.mjs'
const name = 'Relaydesk-macOS-Linux'
const entries = {}
function add(path, contents, executable = false) {
  entries[name + '/' + path.replaceAll('\\', '/')] = [
    contents,
    { os: 3, attrs: (executable ? 0o100755 : 0o100644) << 16 },
  ]
}
for (const dir of [
  'dist',
  'server',
  'shared',
  'node_modules/ws',
  'node_modules/fflate',
  'node_modules/tweetnacl',
]) {
  for (const file of readdirSync(dir, { recursive: true })) {
    const path = join(dir, file)
    if (!statSync(path).isFile()) continue
    if (['server', 'shared'].includes(dir) && !/^[\w-]+\.mjs$/.test(file))
      throw Error('Unexpected file in server tree')
    if (
      /(?:^|[\\/])(?:\.local|\.env|auth\.json|device\.pem|relay\.json|open\.html|.+\.sqlite.*|.+\.dpapi|.+\.key|.+\.log)$/.test(
        path,
      )
    )
      throw Error('Private file')
    add(path, readFileSync(path))
  }
}
for (const [path, bytes] of Object.entries(rtcFiles)) add(path, bytes)
for (const file of ['scripts/launch.mjs', 'LICENSE', 'THIRD-PARTY-NOTICES.txt'])
  add(file, readFileSync(file))
for (const role of ['owner', 'client']) {
  const label = role === 'owner' ? '主机工作台' : '本机连接器'
  const launch = [
    '#!/bin/sh',
    'set -eu',
    'cd "$(dirname "$0")"',
    'export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"',
    'command -v node >/dev/null 2>&1 || { echo "请先安装 Node.js 24.15 或更新的稳定版。"; exit 1; }',
    'node --use-env-proxy scripts/launch.mjs ' + role,
    '',
  ].join('\n')
  add(label + '.command', strToU8(launch), true)
  add(role + '.sh', strToU8(launch), true)
}
add(
  '使用说明.txt',
  strToU8(
    [
      'Relaydesk · macOS / Linux 通用程序包',
      '连接器仅需 Node.js 24.15 或更新版本。只有主机需要安装官方 Codex 并登录个人 ChatGPT。',
      '解压后在终端进入此目录。使用本机连接器执行 sh client.sh，作为新主机执行 sh owner.sh。',
      '本机连接器中粘贴自己的主机配对邀请，核对数字并在主机确认。Linux 文件选择可安装 zenity，也可直接输入绝对路径。',
      '首次自行配置主机请看 https://github.com/yangwei251003/relaydesk 。本程序包不含账号、中继配置、Node 或 Codex。',
      '只在本人的可信设备和项目上运行。确认命令时请留意系统权限，项目内容、附件和命令结果会按任务需要经过主机送到模型。',
    ].join('\n'),
  ),
)
mkdirSync('release', { recursive: true })
const output = resolve('release', name + '.zip')
const zip = zipSync(entries, { level: 6 })
writeFileSync(output, zip)
const digest = createHash('sha256').update(zip).digest('hex')
writeFileSync(output + '.sha256', digest + '  ' + name + '.zip\n')
console.log(name, digest)
