import { access } from 'node:fs/promises'
import { constants, lstatSync, existsSync, realpathSync, statSync, opendirSync } from 'node:fs'
import { delimiter, join, resolve, parse, isAbsolute, relative } from 'node:path'
import { homedir, platform, arch, release } from 'node:os'
import { sensitive as blocked, invalidName } from '../shared/paths.mjs'
import { DeskError, guard } from './guards.mjs'

export function psEnv() {
  return {
    ...process.env,
    PSModulePath: join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/Modules'),
  }
}
export function psBinary() {
  return join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
}
const system = [platform(), release(), arch()].join(' · ')
let probe,
  toolCache,
  checkedAt = 0
export function localEnvironment() {
  return { os: system, tools: toolCache || [], scanning: !toolCache }
}
// A network mount or Windows paths inherited by WSL can make thousands of
// synchronous existence checks block authentication, heartbeats and interrupts.
export function scanTools() {
  if (probe) return probe
  if (toolCache && Date.now() - checkedAt < 60000) return Promise.resolve(localEnvironment())
  probe = discoverTools()
    .then((tools) => {
      toolCache = tools
      checkedAt = Date.now()
      return localEnvironment()
    })
    .finally(() => {
      probe = null
    })
  return probe
}
async function discoverTools() {
  const paths = [...new Set((process.env.PATH || '').split(delimiter).filter(isAbsolute))]
  const exts = platform() === 'win32' ? ['.exe', '.cmd', '.bat'] : ['']
  const bins = [
    'git',
    'node',
    'python',
    'python3',
    'npm',
    'pnpm',
    'bun',
    'go',
    'cargo',
    'java',
    'dotnet',
    'docker',
    'pwsh',
    'bash',
    'cmake',
    'yarn',
    'ruby',
    'php',
    'dart',
    'flutter',
    'uv',
    'rustc',
    'gcc',
    'clang',
    'make',
  ]

  const found = new Set(['node'])
  let i = 0
  async function worker() {
    while (i < paths.length) {
      const dir = paths[i++]
      for (const name of bins) {
        if (found.has(name)) continue
        for (const ext of exts) {
          try {
            await access(join(dir, name + ext), constants.X_OK)
            found.add(name)
            break
          } catch {
            /* A tool is optional. */
          }
        }
      }
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker))
  return bins.filter((x) => found.has(x))
}
export function validateFolder(raw) {
  guard(
    typeof raw === 'string' && isAbsolute(raw) && !/^[\\/]{2}|[\x00-\x1f]/.test(raw),
    '请选择本机磁盘上的绝对路径',
  )
  let path
  try {
    path = realpathSync(raw)
    guard(statSync(path).isDirectory())
  } catch {
    throw new DeskError('目录不存在或不可访问')
  }
  const home = realpathSync(homedir())
  const canonical = path.replaceAll('\\', '/')
  const appDir = resolve(
    process.env.RELAYDESK_HOME ||
      join(process.env.LOCALAPPDATA || join(home, '.local/share'), 'Relaydesk'),
  )
  const statePath = relative(existsSync(appDir) ? realpathSync(appDir) : appDir, path)
  guard(
    isAbsolute(statePath) ||
      statePath === '..' ||
      statePath.startsWith('../') ||
      statePath.startsWith('..\\'),
    '工作台的运行目录不能作为项目',
  )
  guard(
    path !== parse(path).root &&
      path !== home &&
      !/^(?:[A-Z]:\/(?:windows|program files(?: \(x86\))?|programdata)|\/(?:etc|sys|proc|usr|bin|dev|var|root))(?:\/|$)/i.test(
        canonical,
      ) &&
      !/^(?:[A-Z]:\/users|\/(?:home|users))(?:\/[^/]+)?$/i.test(canonical),
    '请选具体的项目目录，不能使用根目录、系统目录或整个用户目录',
  )
  guard(
    !/(?:^|[\\/])\.(?:ssh|aws|gnupg|codex|config|git|kube|azure|pki|docker)(?:[\\/]|$)/i.test(path),
    '不能将凭据目录作为项目',
  )
  return path
}

export { blocked }
export function listLocal(cwd, path = '') {
  const parts = path ? path.split('/') : []
  guard(
    parts.length <= 20 &&
      parts.every((p) => p && p !== '.' && p !== '..' && !blocked.test(p) && !/[\\:\0]/.test(p)),
    '不可访问此目录',
  )
  guard(validateFolder(cwd) === cwd, '请重新打开项目')
  let here = cwd
  for (const part of parts) {
    here = join(here, part)
    guard(!invalidName.test(part) && !lstatSync(here).isSymbolicLink(), '不能通过链接读取目录')
  }
  const f = realpathSync(here)
  guard(!relative(f, here), '不能使用目录别名')
  const rel = relative(cwd, f)
  guard(!rel.startsWith('..') && !isAbsolute(rel), '不能离开项目目录')
  const entries = []
  const directory = opendirSync(f)
  try {
    for (let count = 0; count < 15000 && entries.length < 300; count++) {
      const e = directory.readSync()
      if (!e) break
      if (
        e.isSymbolicLink() ||
        invalidName.test(e.name) ||
        blocked.test(e.name) ||
        (!e.isFile() && !e.isDirectory())
      )
        continue
      entries.push({ name: e.name, dir: e.isDirectory() })
    }
  } finally {
    directory.closeSync()
  }
  return entries.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name))
}
