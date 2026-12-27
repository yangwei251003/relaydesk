import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { mkdirSync, readFileSync } from 'node:fs'
import { psBinary, psEnv } from '../server/codex.mjs'
export function binaries(owner) {
  const dir = resolve('.local', 'windows-build')
  mkdirSync(dir, { recursive: true })
  const icon = join(dir, 'relaydesk.ico')
  const tray = resolve('scripts/windows/RelaydeskTray.cs')
  const script = [
    "$ErrorActionPreference='Stop'",
    '$code=[IO.File]::ReadAllText($env:RELAYDESK_CS)',
    "Add-Type -TypeDefinition $code -ReferencedAssemblies @('System.Drawing.dll','System.Windows.Forms.dll')",
    '$ico=[RelaydeskTray]::Draw([Drawing.Color]::FromArgb(87,148,255))',
    '$stream=[IO.File]::Create($env:RELAYDESK_ICON)',
    'try{$ico.Save($stream)}finally{$stream.Dispose();$ico.Dispose()}',
  ].join(';')
  execFileSync(psBinary(), ['-NoProfile', '-NonInteractive', '-Command', script], {
    windowsHide: true,
    env: { ...psEnv(), RELAYDESK_CS: tray, RELAYDESK_ICON: icon },
    timeout: 28000,
  })
  const compile = (source, out, defs = []) => {
    const path = join(dir, out)
    execFileSync(
      join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),
      [
        '/nologo',
        '/target:winexe',
        '/optimize+',
        '/codepage:65001',
        '/win32icon:' + icon,
        '/out:' + path,
        '/reference:System.Drawing.dll',
        '/reference:System.Windows.Forms.dll',
        ...defs,
        source,
      ],
      { windowsHide: true, timeout: 30000 },
    )
    return readFileSync(path)
  }
  const result = {}
  const name = owner ? '主机工作台.exe' : '副机工作台.exe'
  result[name] = compile(
    resolve('scripts/windows/RelaydeskLauncher.cs'),
    name,
    owner ? ['/define:OWNER'] : [],
  )
  if (owner) result['runtime/RelaydeskTray.exe'] = compile(tray, 'RelaydeskTray.exe')
  return result
}
