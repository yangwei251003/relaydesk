// A slow disk, removable drive or unavailable path must never block the
// WebSocket event loop. This short-lived helper reads exactly one local request.
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, parse, relative, resolve } from 'node:path'
import { existsSync, lstatSync, mkdirSync, opendirSync, readFileSync, realpathSync } from 'node:fs'
import { invalidName, sensitive } from '../shared/paths.mjs'
import { guard, DeskError } from './guards.mjs'
import { listLocal, validateFolder } from './environment.mjs'
import { createEntry, localProjectBase, projectMarkers } from './project.mjs'

const windows = process.platform === 'win32'
const home = realpathSync(homedir())
function localPath(value) {
  guard(
    typeof value === 'string' &&
      value.length <= 2048 &&
      isAbsolute(value) &&
      !/^[\\/]{2}|[\x00-\x1f]/.test(value) &&
      (!windows || /^[a-z]:[\\/]/i.test(value)),
    '请输入这台电脑上的完整目录路径',
  )
  const plain = resolve(value)
  const path = realpathSync(plain)
  guard(!relative(path, plain) && !lstatSync(plain).isSymbolicLink(), '请打开实际目录，不要使用链接')
  guard(lstatSync(path).isDirectory(), '这里不是文件夹')
  return path
}
function allowed(path) {
  try {
    return validateFolder(path) === path
  } catch {
    return false
  }
}
function browse(input) {
  const path = localPath(input.path || home)
  const root = parse(path).root
  const atRoot = !relative(path, root)
  const atHome = !relative(home, path)
  const selectable = allowed(path)
  guard(selectable || atHome || atRoot || path === dirname(home), '无法浏览系统、工作台或受保护的目录')
  const places = [{ name: '个人目录', path: home }]
  for (const [name, rel] of [
    ['桌面', 'Desktop'],
    ['文档', 'Documents'],
    ['下载', 'Downloads'],
    ['我的项目', 'Relaydesk Projects'],
  ]) {
    const child = join(home, rel)
    if (existsSync(child) && !lstatSync(child).isSymbolicLink()) places.push({ name, path: child })
  }
  for (const drive of new Set([parse(home).root, root])) places.push({ name: drive, path: drive })
  const entries = []
  const order = new Intl.Collator('zh-CN', { numeric: true })
  const dir = opendirSync(path)
  let more = false
  try {
    for (let n = 0; n <= 15000; n++) {
      const e = dir.readSync()
      if (!e) break
      if (entries.length >= 1200 || n === 15000) {
        more = true
        break
      }
      const name = e.name
      if (
        !e.isDirectory() ||
        e.isSymbolicLink() ||
        invalidName.test(name) ||
        sensitive.test(name) ||
        name.startsWith('.') ||
        name.startsWith('$') ||
        (atHome && /^AppData$/i.test(name)) ||
        (atRoot &&
          (windows
            ? /^(?:Windows|Program Files(?: \(x86\))?|ProgramData|System Volume Information|Recovery|PerfLogs)$/i
            : /^(?:etc|sys|proc|usr|bin|dev|var|root|sbin|boot|run)$/
          ).test(name))
      )
        continue
      if (path === dirname(home) && relative(home, join(path, name))) continue
      entries.push({ name, path: join(path, name) })
    }
  } finally {
    dir.closeSync()
  }
  entries.sort((a, b) => order.compare(a.name, b.name))
  return {
    path,
    windows,
    parent: atRoot ? '' : dirname(path),
    entries,
    places,
    selectable,
    canCreate: selectable || atHome,
    more,
  }
}
function open(input) {
  let cwd =
    !input.path && input.quick === true && input.newName ? localProjectBase() : localPath(input.path)
  if (input.newName !== undefined) {
    const name = input.newName
    guard(
      typeof name === 'string' &&
        name.length <= 160 &&
        name.trim() &&
        !invalidName.test(name) &&
        !name.includes('/') &&
        name !== '.' &&
        name !== '..' &&
        !sensitive.test(name) &&
        !/^(?:AppData)$/i.test(name),
      '请输入有效的单个文件夹名',
    )
    if (cwd === home) mkdirSync(join(home, name), { mode: 0o700 })
    else createEntry(validateFolder(cwd), { path: name, folder: true })
    cwd = join(cwd, name)
  }
  cwd = validateFolder(cwd)
  return { path: cwd, name: basename(cwd), entries: listLocal(cwd), markers: projectMarkers(cwd) }
}
try {
  const input = JSON.parse(readFileSync(0, 'utf8'))
  guard(input.type === 'browseFolders' || input.type === 'folder')
  const result = input.type === 'browseFolders' ? browse(input) : open(input)
  process.stdout.write(JSON.stringify({ result }))
} catch (e) {
  const reason =
    e instanceof DeskError
      ? e.message
      : e.code === 'EEXIST'
        ? '同名目录或文件已经存在，未覆盖'
        : e.code === 'EACCES' || e.code === 'EPERM'
          ? '无法访问此目录，请检查系统权限'
          : '目录不存在或不可访问，请选择本机的其他位置'
  process.stdout.write(JSON.stringify({ reason }))
}
