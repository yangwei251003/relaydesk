// This adapter is reachable only from the signed-in local Windows UI.
// It cannot accept model input, a command, user name, a group name or a path.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { psBinary, psEnv } from './environment.mjs'
import { guard, DeskError } from './guards.mjs'

const script = String.raw`
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$group='Siemens TIA Openness'
$me=[Security.Principal.WindowsIdentity]::GetCurrent()
function State {
  $target=Get-LocalGroup -Name $group -ErrorAction SilentlyContinue
  if($null -eq $target){return 'missing'}
  if($me.Groups.Value -contains $target.SID.Value){return 'active'}
  $members=@(Get-LocalGroupMember -Group $target -ErrorAction Stop)
  if($members.SID.Value -contains $me.User.Value){return 'relogin'}
  return 'absent'
}
try {
  $state=State
  if($state -eq 'absent' -and $env:RELAYDESK_TIA_REQUEST -eq 'join'){
    if($me.Name -notmatch '^[^\x00-\x1f"\\\/]+\\[^\x00-\x1f"\\\/]+$'){throw 'Invalid user'}
    $net=[IO.Path]::Combine([Environment]::SystemDirectory,'net.exe')
    $arguments='localgroup "Siemens TIA Openness" "'+$me.Name+'" /add'
    $proc=Start-Process -FilePath $net -ArgumentList $arguments -Verb RunAs -Wait -PassThru -WindowStyle Hidden
    $state=State
    if($state -eq 'absent'){$state='failed'}
  }
  Write-Output $state
}catch{
  if($_.Exception.NativeErrorCode -eq 1223){Write-Output 'cancelled'}else{Write-Output 'failed'}
}
`
export async function checkOpenness(action, signal) {
  guard(
    process.platform === 'win32' && ['check', 'join'].includes(action),
    '仅支持在 Windows 副机检查博途权限',
  )
  signal.throwIfAborted()
  try {
    const { stdout } = await promisify(execFile)(
      psBinary(),
      ['-NoProfile', '-NonInteractive', '-Command', script],
      {
        signal,
        env: { ...psEnv(), RELAYDESK_TIA_REQUEST: action },
        cwd: join(process.env.SystemRoot, 'System32'),
        timeout: action === 'join' ? 120000 : 15000,
        windowsHide: true,
        encoding: 'utf8',
      },
    )
    const state = stdout.trim()
    if (['active', 'relogin', 'absent', 'missing', 'failed', 'cancelled'].includes(state)) return state
  } catch {}
  throw new DeskError('未能核实 Windows 组成员状态，请重新检查。没有自动重试。')
}
