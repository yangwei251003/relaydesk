import { execFileSync } from 'node:child_process'
import { readdirSync, statSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { unzipSync } from 'fflate'
import { rtcFiles } from './rtc-bundle.mjs'
import { verifyClientFiles } from './client-files.mjs'
import { createHash } from 'node:crypto'

const badPath =
  /(?:^|[\\/])(?:\.local|\.git|\.env[^\\/]*|auth\.json|device\.pem|connection\.json|relay\.json|open\.html|[^\\/]+\.(?:sqlite.*|db|dpapi|pem|pfx|key|log|map|bak))$/i
const privateData = [
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  /(?:sb_(?:secret|publishable|access)_|sbp_|gh[pousr]_|github_pat_|sk-(?:proj-)?)[a-zA-Z0-9_-]{24,}/,
  /(?:\b[A-Za-z]:[\\/]{1,2}Users[\\/]{1,2}(?!Public[\\/]|<)[a-zA-Z0-9_]{3,}[\\/])/i,
  /\b[a-z0-9]{20}\.supabase\.co\b/i,
  /https?:\/\/[^/\s"'<>]{2,}:[^/\s"'<>]{8,}@/,
  /#(?:local=[a-zA-Z0-9_-]{36,}|relay=[a-z0-9]{20}\.)/,
  /\beyJ[A-Za-z0-9_=-]{12,}\.[a-zA-Z0-9_-]{25,}\.[a-zA-Z0-9_-]{18,}/,
  /\b(?!XXXX-XXXX-XXXX-XXXX-XXXX\b)[A-Z2-9]{4}(?:-[A-Z2-9]{4}){4}\b/,
]
let checked = 0
function check(path, bytes) {
  if (
    badPath.test(path) ||
    /(^|[\\/])\.\.([\\/]|$)/.test(path) ||
    path.startsWith('/') ||
    path.includes(':')
  )
    throw Error('Unexpected file ' + path)
  if (!/\.(?:png|exe|woff2)$/.test(path)) {
    let text = Buffer.from(bytes).toString('utf8')
    // Playwright 1.66.1 embeds two copies of a fictional proxy example in
    // its API documentation. Only mask these exact examples in a verified
    // upstream file. A changed bundle requires a fresh manual review.
    if (path.endsWith('/node_modules/playwright-core/lib/coreBundle.js')) {
      const digest = createHash('sha256').update(bytes).digest('hex')
      const sample = 'http://' + 'user:password' + '@myproxy:3128'
      if (
        digest !== '25ccfd330316c795011c727fbdf4b1ebef6d63eb1f2fa02759c7e45eff94f873' ||
        text.split(sample).length !== 3
      )
        throw Error('Review upstream Playwright coreBundle.js before release')
      text = text.replaceAll(sample, '[Playwright proxy example]')
    }
    const hit = privateData.findIndex((re) => re.test(text))
    if (hit !== -1) throw Error('Review sensitive pattern ' + hit + ' in ' + path)
  }
  checked++
}
const paths = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean)
if (!paths.length) throw Error('Stage the reviewed sources first')
for (const path of paths) {
  if (
    path.startsWith('dist-client/') ||
    path.startsWith('dist/') ||
    path.startsWith('node_modules/') ||
    path.startsWith('release/')
  )
    throw Error('Source tree contains build products')
  check(path, execFileSync('git', ['show', ':' + path], { maxBuffer: 12 * 1024 * 1024 }))
}
for (const dir of ['dist', 'dist-client'])
  for (const file of readdirSync(dir, { recursive: true })) {
    const path = join(dir, file)
    if (statSync(path).isFile()) check(path, readFileSync(path))
  }
for (const name of ['Relaydesk-Windows-x64', 'Relaydesk-macOS-Linux']) {
  const path = 'release/' + name + '.zip'
  if (process.argv.includes('--source')) continue
  const archive = readFileSync(path)
  if (
    createHash('sha256').update(archive).digest('hex') !==
    readFileSync(path + '.sha256', 'utf8').split(' ')[0]
  )
    throw Error('Archive checksum mismatch')
  const entries = unzipSync(archive)
  verifyClientFiles(name, entries)
  for (const [p, bytes] of Object.entries(entries)) {
    if (!p.startsWith(name + '/')) throw Error('Unexpected archive root')
    check(p, bytes)
    const rel = p.slice(name.length + 1)
    const common = ['LICENSE', 'THIRD-PARTY-NOTICES.txt', '使用说明.txt', 'runtime/client-only']
    const platform =
      name === 'Relaydesk-Windows-x64'
        ? ['副机工作台.exe', 'runtime/node.exe', 'runtime/LICENSE.txt']
        : ['client.sh', '副机工作台.command']
    if (
      !/^(?:server|shared|scripts|dist)\//.test(rel) &&
      !common.includes(rel) &&
      !platform.includes(rel)
    ) {
      if (rel.startsWith('node_modules/playwright-core/')) {
        /* verified byte-for-byte by verifyClientFiles */
      } else if (Object.hasOwn(rtcFiles, rel)) {
        if (!Buffer.from(rtcFiles[rel]).equals(bytes)) throw Error('Stale RTC file ' + rel)
      } else if (
        !/^node_modules\/(?:fflate|tweetnacl|ws)\//.test(rel) ||
        !readFileSync(rel).equals(bytes)
      )
        throw Error('Unlisted public package file ' + rel)
    }
    if (
      /^(?:主机工作台\.exe|runtime\/RelaydeskTray\.exe|scripts\/setup-codex\.mjs|owner\.sh|.*\.cmd)$/i.test(
        rel,
      )
    )
      throw Error('Unexpected owner launcher or setup utility')
    if (/\.exe$/i.test(rel)) {
      const original =
        rel === 'runtime/node.exe'
          ? process.execPath
          : rel === '副机工作台.exe'
            ? join('.local', 'windows-build', rel)
            : null
      if (name !== 'Relaydesk-Windows-x64' || !original || !readFileSync(original).equals(bytes))
        throw Error('Unknown or stale executable')
    }
  }
  if (
    Buffer.from(entries[name + '/runtime/client-only'] || [])
      .toString()
      .trim() !== '1'
  )
    throw Error('Missing role marker')
  if (
    name === 'Relaydesk-Windows-x64' &&
    (!entries[name + '/副机工作台.exe'] || !entries[name + '/runtime/node.exe'])
  )
    throw Error('Missing Windows launcher or runtime')
  if (!entries[name + '/dist/index.html'] || !entries[name + '/server/start.mjs'])
    throw Error('Incomplete build')
}
console.log('Release review passed for ' + checked + ' source, website and archive entries.')
