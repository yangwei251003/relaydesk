import { mkdirSync, existsSync, readFileSync, writeFileSync, readdirSync, lstatSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { zipSync } from 'fflate'
import './notices.mjs'
import { clientFiles } from './client-files.mjs'
import { rtcFiles } from './rtc-bundle.mjs'

if (process.platform !== 'win32' || process.arch !== 'x64')
  throw Error('Build on Windows x64 with an official Node.js executable')
import { binaries } from './windows-build.mjs'
const isHost = process.argv.includes('--owner')
const name = isHost ? 'Relaydesk-Host-Windows-x64' : 'Relaydesk-Windows-x64'
const destination = isHost ? resolve('.local/host-release') : resolve('release')
const out = join(destination, name + '.zip')
mkdirSync(destination, { recursive: true })
const license = process.env.NODE_LICENSE || '.local/node-license.txt'
if (!existsSync(license) || !readFileSync(license, 'utf8').includes('Copyright Node.js contributors'))
  throw Error('Supply NODE_LICENSE from the matching Node.js release')
// Assemble only the allowlisted entries in memory to avoid leaving an
// extracted runtime on the build computer after each release.
const contents = Object.create(null)
function add(file, bytes) {
  const rel = file.replaceAll('\\', '/')
  if (
    /(?:^|\/)(?:\.\.?|\.local|\.env.*|auth\.json|connection\.json|device\.pem|relay\.json|open\.html|.+\.sqlite.*|.+\.dpapi|.+\.key|.+\.log)(?:\/|$)/.test(
      rel,
    ) ||
    rel.startsWith('/') ||
    rel.includes(':') ||
    Object.hasOwn(contents, name + '/' + rel)
  )
    throw Error('Private, unsafe or duplicate package entry')
  contents[name + '/' + rel] = bytes
}
for (const file of [
  'LICENSE',
  'THIRD-PARTY-NOTICES.txt',
  ...(isHost ? ['scripts/launch.mjs', 'scripts/launch-ui.mjs', 'scripts/setup-codex.mjs'] : []),
])
  add(file, readFileSync(file))
if (!isHost) for (const [path, bytes] of clientFiles()) add(path, bytes)
for (const dir of [
  ...(isHost ? ['server', 'shared', 'dist', 'dist-client'] : []),
  'node_modules/fflate',
  'node_modules/tweetnacl',
  'node_modules/ws',
]) {
  for (const file of readdirSync(dir, { recursive: true })) {
    const path = join(dir, file)
    const stat = lstatSync(path)
    if (stat.isSymbolicLink()) throw Error('Package entry cannot be a symlink')
    if (!stat.isFile()) continue
    if (['server', 'shared'].includes(dir) && !/^[\w-]+\.mjs$/.test(file))
      throw Error('Unexpected server file')
    add(path, readFileSync(path))
  }
}
for (const [path, bytes] of Object.entries(rtcFiles)) add(path, bytes)
const runtime = process.execPath
add('runtime/LICENSE.txt', readFileSync(license))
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
add('runtime/node.exe', readFileSync(runtime))
for (const [file, bytes] of Object.entries(binaries(isHost))) add(file, bytes)
if (!isHost) add('runtime/client-only', Buffer.from('1\n'))
const guide = isHost
  ? [
      'Relaydesk 主机工作台 1.5.1',
      '跨目录、开发工具检测、受控程序及本地网页测试需要新版副机在本地开启「本机访问」。',
      '双击「主机工作台.exe」。左键点击托盘图标打开管理台，右键查看状态。',
      '绿点表示远程入口和 Codex 已连接，蓝点表示空闲待机，黄点表示远程入口未连接，红点表示异常。',
      '在主机登录官方 Codex，打开管理台生成个人邀请。请勿转发授权码、入口文件或本机配置。',
      '接通电源且有任务运行时临时请求系统保持唤醒。显示器可正常熄灭，手动休眠或关盖仍由系统处理。',
      '退出主机服务后，所有设备都会断开。重启系统后请重新打开本程序。',
    ]
  : [
      'Relaydesk 副机工作台 1.5.1 · 仅用于你本人的设备',
      '1. 完整解压，双击「副机工作台.exe」。以后直接打开这个应用，不用另开连接器，不用登录 ChatGPT。',
      '2. 粘贴主机生成的完整邀请链接。核对两端 6 位数字后，在主机上确认。网页和副机工作台需分别配对。',
      '3. 在已配对的副机点「使用这台电脑」或「＋ → 本机访问与工具检测」，再点「开启本机访问」。主机和副机都需要 1.5 或更高版本。',
      '   选择执行模式，可直接告诉工作台真实文件路径、程序和工作目录。未选项目时会自动建立本机任务目录。文件侧栏可以粘贴路径或切换磁盘。',
      '   文件操作会避开系统目录、凭据和网络路径。回收会保留副本，暂不释放磁盘空间。移动、回收、自定义程序、网页测试等另行确认。',
      '4. 「完全访问」只自动批准当前项目操作。「本机访问」还允许在这台电脑跨目录读写和运行开发命令。只对可信任务开启。程序可使用当前用户权限并联网。点底部「本机访问」收回。',
      '   开启本机访问时，可按任务自动选择窗口。试试「点击计算器里的 7」。如有重名，请写明窗口标题或点「＋ → 操作本机窗口」。目标画面可能发给模型，请避开敏感信息。',
      '5. 模型所需内容和工具结果通过主机提交给模型。副机本地保留对话及项目记忆。',
      '6. 运行中按 Enter 排队，点「立即补充」追加本轮要求。长时间无输出请点「检查进度」，避免重复发送。',
      '7. 接通电源且有任务运行时临时请求系统保持唤醒。手动休眠和合盖仍由系统处理。',
      '8. 在加号菜单中点击 ImageGen 生成图片。开启完全访问后，原图会自动保存到当前项目。',
      '升级时先从旧版设置关闭本机服务，再双击新版副机工作台。不要清除浏览器数据或配对目录。',
      '本包仅含副机程序，不含管理台、主机服务、账号凭据、主机地址或授权码。主机必须运行并保持联网。',
    ]
add(
  '使用说明.txt',
  Buffer.from(
    '\uFEFF' +
      [
        ...guide,
        '',
        '内置 Node.js ' +
          process.version +
          '。请参阅随附的第三方软件声明。独立项目，与 OpenAI 无隶属关系。',
      ].join('\r\n'),
    'utf8',
  ),
)
writeFileSync(out, zipSync(contents, { level: 6 }))
const digest = createHash('sha256').update(readFileSync(out)).digest('hex')
writeFileSync(out + '.sha256', digest + '  ' + name + '.zip\n')
console.log(JSON.stringify({ name, digest, entries: Object.keys(contents).length }))
