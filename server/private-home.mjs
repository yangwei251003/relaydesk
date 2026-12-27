// Only manage the dedicated owner/client state directory. Never reset a parent,
// a user project, a junction target or a directory containing unrelated data.
import { chmodSync, lstatSync, mkdirSync, readdirSync, realpathSync } from 'node:fs'
import { basename, resolve, relative, dirname } from 'node:path'
import { execFileSync } from 'node:child_process'
import { psBinary, psEnv } from './codex.mjs'
import { DeskError, guard } from './security.mjs'

const allowed =
  /^(?:desktop\.ini|\.DS_Store|open\.html|empty|codex-logs|devices\.sqlite(?:-shm|-wal|-journal)?|device\.pem|connection\.json|plugins\.json|relay\.json|relay-private\.key|project\.json|db-recovery\.dpapi)$/
const restrict = String.raw`
$ErrorActionPreference='Stop'
$dir=Get-Item -Force -LiteralPath $env:RELAYDESK_STATE
if(-not $dir.PSIsContainer -or $dir.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'State path'}
$me=[Security.Principal.WindowsIdentity]::GetCurrent().User
$system=[Security.Principal.SecurityIdentifier]::new('S-1-5-18')
$acl=Get-Acl -LiteralPath $dir.FullName
if($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $me.Value){throw 'State owner'}
$change=-not $acl.AreAccessRulesProtected
$acl.SetAccessRuleProtection($true,$false)
foreach($rule in $acl.GetAccessRules($true,$false,[Security.Principal.SecurityIdentifier])){
 if($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -notin @($me.Value,$system.Value)){throw 'Unexpected explicit permission'}
}
foreach($account in @($me,$system)){
 $rule=[Security.AccessControl.FileSystemAccessRule]::new($account,'FullControl','ContainerInherit,ObjectInherit','None','Allow')
 $acl.SetAccessRule($rule)
}
if($change){[IO.Directory]::SetAccessControl($dir.FullName,$acl)}
$state=Get-Acl -LiteralPath $dir.FullName
if(-not $state.AreAccessRulesProtected){throw 'Inheritance'}
foreach($item in @($dir)+@(Get-ChildItem -LiteralPath $dir.FullName -Force)){
 $current=Get-Acl -LiteralPath $item.FullName
 foreach($rule in $current.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){
  if($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -notin @($me.Value,$system.Value)){throw 'Unexpected reader'}
 }
}
Write-Output 'PRIVATE'
`
export function privateHome(dir) {
  const target = resolve(dir)
  guard(['owner', 'client'].includes(basename(target)), '请使用工作台专用目录')
  mkdirSync(target, { recursive: true, mode: 0o700 })
  const info = lstatSync(target)
  guard(
    info.isDirectory() &&
      !info.isSymbolicLink() &&
      relative(realpathSync(dirname(target)), realpathSync(target)) === basename(target),
    '工作台数据目录不能是链接',
  )
  for (const entry of readdirSync(target, { withFileTypes: true })) {
    guard(
      allowed.test(entry.name) &&
        !entry.isSymbolicLink() &&
        entry.isDirectory() === ['codex-logs', 'empty'].includes(entry.name),
      '请使用独立的工作台数据目录，不要混入其他文件',
    )
  }
  if (process.platform !== 'win32') {
    guard(info.uid === process.getuid(), '工作台目录属于其他用户')
    chmodSync(target, 0o700)
    return
  }
  try {
    const result = execFileSync(psBinary(), ['-NoProfile', '-NonInteractive', '-Command', restrict], {
      env: { ...psEnv(), RELAYDESK_STATE: target },
      windowsHide: true,
      timeout: 12000,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    if (result.trim() !== 'PRIVATE') throw Error()
  } catch {
    throw new DeskError('无法保护工作台数据，请在本人账号的本地 NTFS 目录中启动并检查访问权限')
  }
}
