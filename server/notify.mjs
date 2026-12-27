import { spawn } from 'node:child_process'
import { psBinary, psEnv } from './codex.mjs'

// One short-lived balloon for an authorized device or a valid one-use code.
// No always-on tray process, no invite, prompt or path on the lock screen.
const balloon = String.raw`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$tray=[Windows.Forms.NotifyIcon]::new()
try {
  $tray.Icon=[Drawing.SystemIcons]::Information
  $tray.Visible=$true
  $tray.ShowBalloonTip(6000,'Relaydesk · 我的设备',$env:RELAYDESK_EVENT,[Windows.Forms.ToolTipIcon]::Info)
  $limit=[DateTime]::UtcNow.AddSeconds(7)
  while([DateTime]::UtcNow -lt $limit){[Windows.Forms.Application]::DoEvents();Start-Sleep -Milliseconds 120}
} finally {$tray.Dispose()}
`
export function notifyOwner(action, name) {
  if (process.platform !== 'win32' || process.env.RELAYDESK_NOTIFICATIONS === 'off') return
  const p = spawn(
    psBinary(),
    [
      '-NoProfile',
      '-STA',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(balloon, 'utf16le').toString('base64'),
    ],
    {
      env: {
        ...psEnv(),
        RELAYDESK_EVENT:
          name + ' · ' + action + (action === '申请配对' ? '，请打开主机工作台核对数字。' : ''),
      },
      windowsHide: true,
      stdio: 'ignore',
      timeout: 14000,
    },
  )
  p.on('error', () => {})
  p.unref()
}
