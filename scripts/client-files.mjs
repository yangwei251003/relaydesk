// Public desktop releases and the public gateway deliberately consume the
// same restricted UI. Adding a server module does not change either package.
import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import { posix } from 'node:path'

const modules = [
  'build-project',
  'check-device',
  'client',
  'commands',
  'companion',
  'computer',
  'machine-files',
  'desktop',
  'task-routing',
  'skill-text',
  'device-browser',
  'openness',
  'device-image',
  'device-plugins',
  'environment',
  'folder-request',
  'folder-task',
  'git',
  'guards',
  'http',
  'local-ui',
  'local-web',
  'local-data',
  'office-output',
  'machine-paths',
  'machine-info',
  'machine-process',
  'native',
  'private-directory',
  'project-files',
  'project',
  'relay-socket',
  'rtc',
  'task-power',
  'tool-paths',
  'windows-automation',
  'window-match',
  'wire',
  'workspace',
]
const targets = new Map([
  ['server/start.mjs', 'server/start-client.mjs'],
  ['scripts/launch.mjs', 'scripts/launch-client.mjs'],
  ['scripts/launch-ui.mjs', 'scripts/launch-ui.mjs'],
])
for (const m of modules) targets.set('server/' + m + '.mjs', 'server/' + m + '.mjs')
for (const m of ['paths', 'transport', 'direct', 'computer-tools', 'release'])
  targets.set('shared/' + m + '.mjs', 'shared/' + m + '.mjs')
const denied =
  /\b(?:serveRelay|makeLink|CodexProcess|startHost|TurnRunner|OwnerSession|DatabaseSync|ownerTray|registerAdmin|adminAction|adminOp|newCode|prepareInvite|cancelCode|stopAll|showInvite|inviteShown|adminUI|secretKeyFromSeed)\b|(?:new|class)\s+Registry\b|主机管理台|确认是我的设备|关闭主机工作台|生成授权码|devices\.sqlite|relay-private\.key|主机工作台\.exe|\.admin-body|\.full-invite|127\.0\.0\.1:43791/
export function checkClientCode(file, bytes) {
  const content = Buffer.from(bytes).toString('utf8')
  if (denied.test(content)) throw Error('Host code detected in ' + file)
  if (file.startsWith('dist/') && /\badmin\b|主机工作台/.test(content))
    throw Error('Unexpected management UI in ' + file)
  if (!file.startsWith('dist/')) {
    for (const m of content.matchAll(/(?:from\s*|import\s*\(?\s*)['"](\.{1,2}\/[^'"]+)['"]/g)) {
      const dep = posix.normalize(posix.join(posix.dirname(file), m[1]))
      if (!targets.has(dep)) throw Error('Unexpected device import in ' + file + ': ' + dep)
    }
  }
}
// Playwright's in-process Chromium client only. No browser binary, CLI,
// debugging server entry points, recorder, user profile or build cache.
const browserRuntime = [
  'LICENSE',
  'NOTICE',
  'ThirdPartyNotices.txt',
  'browsers.json',
  'index.js',
  'index.mjs',
  'package.json',
  'lib/bootstrap.js',
  'lib/package.js',
  'lib/coreBundle.js',
  'lib/utilsBundle.js',
  'lib/utilsBundle.js.LICENSE',
  'lib/serverRegistry.js',
  'lib/serverRegistry.js.LICENSE',
].map((name) => 'node_modules/playwright-core/' + name)
export function clientFiles() {
  const files = new Map()
  function add(target, source) {
    if (!lstatSync(source).isFile() || files.has(target))
      throw Error('Not a regular file or duplicate: ' + source)
    const bytes = readFileSync(source)
    checkClientCode(target, bytes)
    files.set(target, bytes)
  }
  for (const [target, source] of targets) add(target, source)
  for (const name of browserRuntime) {
    if (!lstatSync(name).isFile()) throw Error('Missing Chromium runtime file ' + name)
    files.set(name, readFileSync(name))
  }
  for (const raw of readdirSync('dist-client', { recursive: true })) {
    const file = raw.replaceAll('\\', '/')
    const src = 'dist-client/' + file
    if (file === 'assets' && lstatSync(src).isDirectory()) continue
    if (
      !/^(?:index\.html|mark\.svg|assets\/(?:index|office|pdf|pdf\.worker\.min)-[\w-]+\.(?:js|mjs|css))$/.test(
        file,
      )
    )
      throw Error('Unexpected public site file ' + src)
    add('dist/' + file, src)
  }
  if (
    !files.has('dist/index.html') ||
    ![...files].some(
      ([key, data]) => /^dist\/assets\/index-.*\.js$/.test(key) && data.includes('ImageGen'),
    )
  )
    throw Error('Missing public UI. Run npm run build')
  return files
}
export function verifyClientFiles(name, entries) {
  const expected = clientFiles()
  for (const [path, bytes] of Object.entries(entries)) {
    const rel = path.slice(name.length + 1)
    if (!/^(?:server|shared|scripts|dist(?:-client)?|node_modules\/playwright-core)\//.test(rel))
      continue
    if (!expected.get(rel)?.equals(bytes)) throw Error('Unknown, stale or host-only device file ' + rel)
    expected.delete(rel)
  }
  if (expected.size) throw Error('Missing client files: ' + [...expected.keys()].join(', '))
}
