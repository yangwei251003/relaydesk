// Run separately on Windows. Uses an isolated dummy package and no network.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'

assert.equal(process.platform, 'win32')
const dir = mkdtempSync(join(tmpdir(), 'relaydesk-restart-'))
const exe = join(dir, 'runtime', 'TrayFixture.exe')
const env = { ...process.env }
for (const name of ['RELAYDESK_HOME', 'RELAYDESK_ORIGIN', 'RELAYDESK_CLOUDFLARED']) delete env[name]
const opts = { cwd: dir, encoding: 'utf8', windowsHide: true, timeout: 30000, env }
try {
  mkdirSync(dirname(exe))
  execFileSync(
    join(env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),
    [
      '/nologo',
      '/target:exe',
      '/codepage:65001',
      '/main:RestartFixture',
      '/reference:System.Drawing.dll',
      '/reference:System.Windows.Forms.dll',
      '/out:' + exe,
      resolve('scripts/windows/RelaydeskTray.cs'),
      resolve('tests/windows/RestartFixture.cs'),
    ],
    opts,
  )
  const result = execFileSync(exe, [], opts)
  assert.match(result, /^PASS /)
  console.log(result.trim())
} finally {
  // mkdtempSync has exclusively created this directory for the fixture.
  if (dirname(resolve(dir)) === resolve(tmpdir()) && basename(dir).startsWith('relaydesk-restart-'))
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
}
