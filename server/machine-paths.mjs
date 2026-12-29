// Local path resolution is only reachable from a computer grant on this
// device. Remote calls never supply an authority, an environment or a token.
import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { existsSync, lstatSync, realpathSync } from 'node:fs'
import { invalidName, sensitive } from '../shared/paths.mjs'
import { guard, DeskError } from './guards.mjs'
import { inside } from './tool-paths.mjs'

const windows = process.platform === 'win32'
const norm = (s) => s.replaceAll('\\', '/')
const home = realpathSync.native(homedir())
const localState = resolve(
  process.env.RELAYDESK_HOME ||
    join(process.env.LOCALAPPDATA || join(home, '.local/share'), 'Relaydesk'),
)
const userTemp = resolve(tmpdir())
const underTemp = (path) =>
  windows && inside(join(home, 'AppData', 'Local', 'Temp'), userTemp) && inside(userTemp, path)
const privateLocations = [localState, join(home, '.codex'), join(home, '.agents')]
const reserved =
  /^(?:\.relaydesk-recovery|\.ssh|\.git(?:config|-credentials)?|\.gnupg|\.aws|\.azure|\.kube|\.config|\.docker|\.codex|\.agents?|\.local|\.pki|\.cursor|\.vscode|\.idea|\.npm|\.mozilla|\.cache|\.password-store|\.bashrc|\.zshrc|\.profile|\.bash_profile|\.zshenv|\.cargo|\.gradle|\.netrc|\.nuget|\.DS_Store|AppData|ntuser(?:\..*)?|Cookies|Login Data|Local State|Web Data|History|keychain|Keychains|OneAuth|MicrosoftEdgeBackups|\.Trash.*|\$.*|System Volume Information|Recovery|PerfLogs|WindowsApps|ProgramData|Documents and Settings|bootmgr|pagefile\.sys|swapfile\.sys|hiberfil\.sys|SAM|SECURITY|SYSTEM|(?:powershell|microsoft\.powershell)_profile\.ps1|profile\.ps1|\.gitmodules|.*\.(?:rdp|ovpn|kdb|keychain-db))$/i
export function validMachinePart(name) {
  return (
    typeof name === 'string' &&
    !!name &&
    name.length <= 255 &&
    name !== '.' &&
    name !== '..' &&
    !invalidName.test(name) &&
    !sensitive.test(name) &&
    !reserved.test(name)
  )
}
function isPrivate(path) {
  return privateLocations.some((root) => inside(root, path))
}
function policy(path, write) {
  const exact = norm(path)
  guard(!isPrivate(path), '工作台状态和凭据目录不在本机访问范围')
  if (windows) {
    guard(!/^[a-z]:\/(?:Windows|WINNT|Boot|EFI)(?:\/|$)/i.test(exact), 'Windows 系统目录受保护')
    if (/^[a-z]:\/Users\/[^/]+/i.test(exact))
      guard(
        inside(home, path) || /^[a-z]:\/Users\/Public(?:\/|$)/i.test(exact),
        '不访问其他用户的个人目录',
      )
    if (write) guard(!/^[a-z]:\/Program Files(?: \(x86\))?(?:\/|$)/i.test(exact), '应用安装目录仅供查看')
  } else {
    guard(
      !/^\/(?:etc|dev|proc|sys|run|var|root|boot|private|System|Library|snap)(?:\/|$)/.test(exact),
      '系统目录受保护',
    )
    if (/^\/(?:home|Users)\/[^/]+/.test(exact)) guard(inside(home, path), '不访问其他用户的个人目录')
    if (write) guard(!/^\/(?:bin|sbin|usr|opt|Applications)(?:\/|$)/.test(exact), '应用安装目录仅供查看')
  }
  if (write)
    guard(
      path !== parse(path).root && relative(home, path) !== '' && relative(dirname(home), path) !== '',
      '不能替换整个磁盘或用户目录',
    )
}
export function machineVisible(path, name) {
  if (!validMachinePart(name)) return false
  try {
    policy(join(path, name), false)
    return true
  } catch {
    return false
  }
}
// Walk the real parents, including the part before a mounted/redirected home.
// Reject links, junctions, DOS short aliases and alternate streams.
function verify(path, write, missing = false, program = false) {
  const root = parse(path).root
  guard(
    isAbsolute(path) &&
      path.length <= 3072 &&
      !/^[/\\]{2}/.test(path) &&
      (!windows || /^[a-z]:[\\/]/i.test(path)),
    '仅支持本机磁盘的普通路径',
  )
  const parts = path.slice(root.length).split(sep).filter(Boolean)
  // Per-user installers commonly put an executable here. This exception
  // only applies to reviewed program selection, never to read/write/list.
  const personalApp =
    program &&
    windows &&
    !write &&
    !missing &&
    /\.exe$/i.test(path) &&
    inside(join(home, 'AppData', 'Local', 'Programs'), path)
  guard(
    parts.length <= 96 &&
      parts.every(
        (part, i) =>
          validMachinePart(part) ||
          (part.toLowerCase() === 'appdata' &&
            (underTemp(path) || personalApp) &&
            relative(join(root, ...parts.slice(0, i)), home) === ''),
      ),
    '敏感文件、特殊设备和无效路径已阻止',
  )
  policy(path, write)
  let at = root
  for (const part of parts) {
    at = join(at, part)
    const info = lstatSync(at, { throwIfNoEntry: false })
    if (!info && missing) return path
    guard(info, '文件或目录不存在')
    guard(
      !info.isSymbolicLink() &&
        relative(realpathSync.native(at), at) === '' &&
        (info.isDirectory() || (at === path && info.isFile() && info.nlink === 1)),
      '不能通过链接、别名或设备文件访问',
    )
  }
  return path
}
// A class instance never crosses the wire. Plain strings retain the older
// project checks; callers cannot opt in via an argument in a file request.
export class MachineDirectory {
  constructor(path) {
    this.path = path
    this.check()
    Object.freeze(this)
  }
  check() {
    const path = verify(this.path, false)
    guard(lstatSync(path).isDirectory(), '此路径不是文件夹')
    return path
  }
  child(path, write = false, missing = false) {
    return verify(join(this.check(), path), write, missing)
  }
}
export class Locations {
  constructor(cwd, places = {}) {
    this.cwd = cwd
    this.apps = new Map()
    this.places = new Map([
      ['project', cwd],
      ['home', home],
    ])
    for (const key of ['desktop', 'downloads', 'documents', 'pictures', 'videos', 'music']) {
      const path = places[key] || join(home, key[0].toUpperCase() + key.slice(1))
      try {
        if (existsSync(path) && isAbsolute(path)) this.places.set(key, new MachineDirectory(path).path)
      } catch {}
    }
    if (underTemp(userTemp))
      try {
        this.places.set('temp', new MachineDirectory(userTemp).path)
      } catch {}
    if (windows) {
      const roots = places.drives || [parse(home).root, parse(cwd).root]
      for (const drive of roots) {
        if (/^[a-z]:[\\/]$/i.test(drive)) this.places.set(drive[0].toLowerCase(), drive)
      }
    } else this.places.set('root', '/')
  }
  labels() {
    return [...this.places.keys()].map((name) => '@' + (name.length === 1 ? name.toUpperCase() : name))
  }
  program(input) {
    return this.#resolve(input, false, false, true)
  }
  resolve(input, write = false, missing = false) {
    return this.#resolve(input, write, missing, false)
  }
  #resolve(input, write, missing, program) {
    guard(
      typeof input === 'string' && input.length <= 3072 && !/[\0-\x1f]/.test(input),
      '请提供有效的本机路径',
    )
    let raw = norm(input)
    guard(
      !raw.startsWith('//') && !raw.split('/').some((p) => p === '..') && !/^[a-z]:[^/]/i.test(raw),
      '不接受网络、设备或上级目录路径',
    )
    let base = this.cwd
    if (raw === '~' || raw.startsWith('~/')) raw = '@home' + raw.slice(1)
    const alias = raw.match(/^@([A-Za-z]+)(?:\/|$)/)
    if (alias) {
      base = this.places.get(alias[1].toLowerCase())
      guard(base, '此位置不可用，请先查询 computer_info 的 places')
      raw = raw.slice(alias[0].length)
      guard(!raw.startsWith('/') && !/^[a-z]:/i.test(raw), '位置名称后的路径无效')
    } else if (windows) {
      guard(!raw.startsWith('/') && !/^[a-z]:$/i.test(raw), '请指定磁盘盘符和完整路径')
    }
    const path = resolve(base, raw)
    if (windows) guard(this.places.has(path[0].toLowerCase()), '仅可使用已识别的本地磁盘')
    try {
      return verify(path, write, missing, program)
    } catch (e) {
      if (e instanceof DeskError) throw e
      throw new DeskError('无法访问指定位置，请核对路径和本机权限')
    }
  }
  directory(input = '') {
    return new MachineDirectory(this.resolve(input))
  }
  file(input, write = false, missing = false) {
    const target = this.resolve(input, write, missing)
    let dir = dirname(target)
    guard(target !== dir, '请指定具体文件或文件夹')
    while (missing && !existsSync(dir) && dirname(dir) !== dir) dir = dirname(dir)
    const root = new MachineDirectory(dir)
    return { root, path: norm(relative(dir, target)), target }
  }
  label(file) {
    const pairs = [...this.places.entries()].sort((a, b) => b[1].length - a[1].length)
    for (const [name, base] of pairs) {
      if (!inside(base, file)) continue
      const suffix = norm(relative(base, file))
      return '@' + (name.length === 1 ? name.toUpperCase() : name) + (suffix ? '/' + suffix : '')
    }
    throw new DeskError('位置不属于本机磁盘')
  }
}
