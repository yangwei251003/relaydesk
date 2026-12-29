// The client archive needs Node.js on the target computer, no Codex login.
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync, lstatSync, readdirSync, mkdirSync } from 'node:fs'
import { zipSync, strToU8 } from 'fflate'
import './notices.mjs'
import { clientFiles } from './client-files.mjs'
import { rtcFiles } from './rtc-bundle.mjs'
const name = 'Relaydesk-macOS-Linux'
const entries = {}
function add(path, contents, executable = false) {
  entries[name + '/' + path.replaceAll('\\', '/')] = [
    contents,
    { os: 3, attrs: (executable ? 0o100755 : 0o100644) << 16 },
  ]
}
for (const [path, bytes] of clientFiles()) add(path, bytes)
for (const dir of ['node_modules/ws', 'node_modules/fflate', 'node_modules/tweetnacl']) {
  for (const file of readdirSync(dir, { recursive: true })) {
    const path = join(dir, file)
    if (lstatSync(path).isSymbolicLink()) throw Error('Package entry cannot be a symlink')
    if (!lstatSync(path).isFile()) continue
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
for (const file of ['LICENSE', 'THIRD-PARTY-NOTICES.txt']) add(file, readFileSync(file))
add('runtime/client-only', strToU8('1\n'))
for (const role of ['client']) {
  const label = '副机工作台'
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
      '副机工作台仅需 Node.js 24.15 或更新版本。只有主机需要安装官方 Codex 并登录个人 ChatGPT。',
      '解压后在终端进入此目录，执行 sh client.sh 启动副机工作台。',
      '在副机工作台粘贴自己的主机配对邀请，核对数字并在主机确认。Linux 文件选择可安装 zenity，也可直接输入绝对路径。',
      '主机、副机均运行 1.4 或更新版本时，在副机点「使用这台电脑 → 开启本机访问」，执行模式可以使用绝对路径、@home 和 @project。',
      '常规工具以本机用户权限执行。程序和插件可能联网。打开本机访问前请核对任务。点击底部「本机访问」可收回。Windows 应用清单和窗口控件功能仅限 Windows。',
      '本副机包不含主机入口、账号、中继配置、Node 或 Codex。',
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
