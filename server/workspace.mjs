// The only workspace implementation used by the no-login companion. Absolute
// paths and approval capabilities are minted here, never accepted from the WAN.
import {
  openSync,
  closeSync,
  readFileSync,
  lstatSync,
  statSync,
  fstatSync,
  realpathSync,
  readdirSync,
  writeFileSync,
  unlinkSync,
  renameSync,
  constants,
  fsyncSync,
} from 'node:fs'
import { join, relative, isAbsolute, dirname, basename } from 'node:path'
import { homedir } from 'node:os'
import { setImmediate as yieldIO } from 'node:timers/promises'
import { validateFolder, blocked } from './environment.mjs'
import { MachineDirectory, machineVisible } from './machine-paths.mjs'
import { createEntry } from './project.mjs'
import { guard, secret, sha, DeskError } from './guards.mjs'
const LIMIT = 500000
const untrusted = /[\\:\x00-\x1f\x7f*?"<>|\u202a-\u202e\u2066-\u2069]|[ .]$/
const protectedName =
  /^(?:con|prn|aux|nul|com\d|lpt\d|\.gnupg|\.docker|\.kube|\.config|\.gitconfig|\.git-credentials|\.vscode|\.cursor|\.idea|\.agent[s]?|\.azure|\.local|\.pki|\.direnv|secrets?(?:\..*)?|\.htpasswd|\.authinfo|\.bash_history|\.zsh_history|relay-private\.key|device\.pem|connection\.json|routing\.json|plugins\.json|devices\.sqlite(?:-.*)?|db-recovery\.dpapi|open\.html|.*\.(?:kdbx|p8|jks|ppk))$/i
export function safeComponent(s) {
  return (
    typeof s === 'string' &&
    !!s &&
    s !== '.' &&
    s !== '..' &&
    s.length <= 200 &&
    !untrusted.test(s) &&
    !blocked.test(s) &&
    !protectedName.test(s) &&
    !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(s)
  )
}
function optionalStat(path) {
  try {
    return lstatSync(path, { throwIfNoEntry: false })
  } catch {
    throw new DeskError('访问此路径失败')
  }
}
export function safePath(root, path, allowMissing = false) {
  guard(typeof path === 'string' && path.length <= 600, '请使用项目相对路径')
  const parts = path.split('/')
  guard(parts.length <= 24 && parts.every(safeComponent), '不可访问敏感文件或项目以外的路径')
  if (root instanceof MachineDirectory) {
    root.child(path, false, allowMissing)
    root = root.path
  } else guard(validateFolder(root) === root, '项目目录已变更，请重新打开')
  let target = root
  for (let n = 0; n < parts.length; n++) {
    target = join(target, parts[n])
    const info = optionalStat(target)
    if (!info) {
      guard(allowMissing, '文件或目录不存在')
      return { target: join(root, ...parts), info: null }
    }
    guard(
      !info.isSymbolicLink() && (n === parts.length - 1 || info.isDirectory()),
      '不能通过链接或文件访问子目录',
    )
    const real = realpathSync.native(target)
    const rel = relative(root, real)
    guard(
      rel &&
        !isAbsolute(rel) &&
        !rel.startsWith('..') &&
        rel.split(/[\\/]/).every(safeComponent) &&
        relative(target, real) === '',
      '项目外的路径或别名已阻止',
    )
    if (n === parts.length - 1) return { target, info }
  }
}
export function readChecked(file, info, limit = LIMIT) {
  guard(
    info?.isFile() && info.nlink === 1 && info.size <= limit,
    '仅支持独立的 UTF-8 文本文件，最大 ' + Math.round(limit / 1000) + ' KB',
  )
  const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
  try {
    const current = fstatSync(fd)
    guard(
      current.dev === info.dev &&
        current.ino === info.ino &&
        current.isFile() &&
        current.size <= limit &&
        current.nlink === 1,
      '文件已变更',
    )
    const data = readFileSync(fd)
    guard(data.length <= limit && !data.includes(0), '文件过大或并非纯文本')
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data)
  } finally {
    closeSync(fd)
  }
}
export function previewText(cwd, path) {
  const { target, info } = safePath(cwd, path)
  return readChecked(target, info, 300000)
}
function list(root, path) {
  let file = root instanceof MachineDirectory ? root.check() : root
  if (path !== '') {
    const { target, info } = safePath(root, path)
    guard(info.isDirectory(), '此路径不是目录')
    file = target
  } else if (!(root instanceof MachineDirectory)) guard(validateFolder(root) === root, '项目目录已变更')
  return readdirSync(file, { withFileTypes: true })
    .filter(
      (d) =>
        safeComponent(d.name) &&
        (!(root instanceof MachineDirectory) || machineVisible(file, d.name)) &&
        !d.isSymbolicLink() &&
        (d.isFile() || d.isDirectory()),
    )
    .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
    .map((d) => ({ name: d.name, dir: d.isDirectory() }))
}
export async function inspectWorkspace(root, tool, a, signal) {
  signal?.throwIfAborted()
  if (tool === 'project_tree') {
    const all = list(root, a.path || '')
    if (a.offset === undefined && all.length <= 350 && !a.page) return all
    const offset = a.offset ?? 0
    guard(Number.isSafeInteger(offset) && offset >= 0 && offset <= all.length, '无效的目录偏移量')
    const entries = []
    let size = 0
    for (const item of all.slice(offset, offset + 350)) {
      size += JSON.stringify(item).length + 1
      if (size > 76000) break
      entries.push(item)
    }
    const end = offset + entries.length
    return {
      entries,
      total: all.length,
      offset,
      limited: end < all.length,
      nextOffset: end < all.length ? end : null,
    }
  }
  if (tool === 'read_file') {
    const { target, info } = safePath(root, a.path)
    const data = readChecked(target, info, root instanceof MachineDirectory ? 16 * 1024 * 1024 : LIMIT)
    const at = a.offset === undefined ? 0 : a.offset
    guard(Number.isSafeInteger(at) && at >= 0 && at <= data.length, '读取位置无效')
    return {
      content: data.slice(at, at + 40000),
      nextOffset: at + 40000 < data.length ? at + 40000 : null,
      length: data.length,
    }
  }
  guard(
    tool === 'find_text' && typeof a.query === 'string' && a.query.trim() && a.query.length <= 200,
    '仅能搜索 200 字内的文本',
  )
  const page = await searchPages(root, a, signal).next()
  return page.value
}

// Keep a suspended iterator on the originating turn. A cursor is opaque and
// cannot encode or change its root. Resume at the exact next line or entry.
export async function* searchPages(root, a, signal) {
  const byName = a.by === 'name'
  guard(
    typeof a.query === 'string' && a.query.trim() && a.query.length <= 200,
    '仅能搜索 200 字内的文本',
  )
  const query = byName ? a.query.toLocaleLowerCase() : a.query
  const queue = ['']
  let scanned = 0,
    visited = 0,
    skipped = 0,
    hits = [],
    budget = 10 * 1024 * 1024,
    until = Date.now() + 7000
  function page(limited) {
    const value = { hits, scanned, visited, skipped, limited }
    hits = []
    scanned = visited = skipped = 0
    budget = 10 * 1024 * 1024
    return value
  }
  while (queue.length) {
    signal?.throwIfAborted()
    const dir = queue.shift()
    let entries
    try {
      entries = list(root, dir)
    } catch (e) {
      if (!dir) throw e
      skipped++
      continue
    }
    for (const f of entries) {
      if (++visited % 12 === 0) await yieldIO()
      signal?.throwIfAborted()
      if (visited > 4000 || scanned >= 800 || budget <= 0 || Date.now() >= until || hits.length >= 80) {
        yield page(true)
        until = Date.now() + 7000
      }
      const path = dir ? dir + '/' + f.name : f.name
      if (path.length > 600 || path.split('/').length > 24) {
        skipped++
        continue
      }
      if (f.dir) {
        if (a.recursive !== false) {
          if (queue.length < 10000) queue.push(path)
          else skipped++
        }
      }
      if (byName) {
        scanned++
        if (f.name.toLocaleLowerCase().includes(query)) hits.push({ path, dir: f.dir })
        continue
      }
      if (f.dir) continue
      if (/\.(?:png|jpg|ico|zip|pdf|wasm|exe|bin|gif|webp|mp4|mp3|woff2?)$/i.test(path)) {
        skipped++
        continue
      }
      scanned++
      let s
      try {
        const { target, info } = safePath(root, path)
        if (info.size > LIMIT) {
          skipped++
          continue
        }
        if (info.size > budget) {
          yield page(true)
          until = Date.now() + 7000
        }
        signal?.throwIfAborted()
        budget -= info.size
        s = readChecked(target, info)
      } catch {
        signal?.throwIfAborted()
        skipped++
        continue
      }
      if (!s.includes(query)) continue
      const lines = s.split(/\r?\n/)
      for (let i = 0; i < lines.length; i++) {
        const at = lines[i].indexOf(query)
        if (at < 0) continue
        if (hits.length >= 80 || Date.now() >= until) {
          yield page(true)
          until = Date.now() + 7000
        }
        signal?.throwIfAborted()
        hits.push({ path, line: i + 1, text: lines[i].slice(Math.max(0, at - 100), at + 210) })
      }
    }
  }
  return page(false)
}

export class SearchBook {
  jobs = new Map()
  async read(root, args, signal) {
    let cursor = args.cursor
    let job
    if (cursor) {
      job = this.jobs.get(cursor)
      guard(job, '搜索游标已失效，请重新开始')
      this.jobs.delete(cursor)
    } else job = searchPages(root, args, signal)
    const { done, value } = await job.next()
    signal.throwIfAborted()
    if (done) return { ...value, nextCursor: null }
    if (this.jobs.size >= 4) this.jobs.delete(this.jobs.keys().next().value)
    cursor = secret(12)
    this.jobs.set(cursor, job)
    return { ...value, nextCursor: cursor }
  }
}

export function propose(root, tool, a) {
  guard(['write_file', 'replace_text', 'make_folder'].includes(tool), '不支持这项写入')
  if (root instanceof MachineDirectory) root.child(a.path, true, true)
  const { target, info } = safePath(root, a.path, true)
  const folder = tool === 'make_folder'
  guard(!folder || !info, '同名文件或目录已存在')
  const previous = info ? readChecked(target, info) : null
  let next = folder ? '' : a.content
  if (tool === 'replace_text') {
    guard(
      typeof a.before === 'string' && a.before && typeof a.after === 'string' && previous !== null,
      '需要原始文本',
    )
    const at = previous.indexOf(a.before)
    guard(at >= 0 && previous.indexOf(a.before, at + 1) < 0, '未找到唯一匹配，先重新读取原文')
    next = previous.slice(0, at) + a.after + previous.slice(at + a.before.length)
  }
  guard(
    typeof next === 'string' &&
      !next.includes('\0') &&
      Buffer.byteLength(next) <= LIMIT &&
      next.isWellFormed(),
    '仅支持 500 KB 以内的 UTF-8 文本',
  )
  return { path: a.path, folder, previous, next }
}

export function commitLocal(root, change) {
  const { path, folder, previous, next } = change
  if (root instanceof MachineDirectory) root.child(path, true, true)
  const { target, info } = safePath(root, path, true)
  if (previous === null) {
    guard(!info, '文件已存在，未覆盖')
    return createEntry(root, { path, folder, content: next })
  }
  guard(info && !folder && readChecked(target, info) === previous, '确认期间文件已变更，未覆盖')
  const tmp = join(dirname(target), '.relaydesk-' + secret(16) + '.tmp')
  const fd = openSync(tmp, 'wx', info.mode & 0o777)
  try {
    try {
      writeFileSync(fd, next)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    const again = safePath(root, path)
    guard(
      again.info.ino === info.ino && readChecked(again.target, again.info) === previous,
      '原文件已变更，未覆盖',
    )
    renameSync(tmp, target)
  } finally {
    try {
      unlinkSync(tmp)
    } catch {}
  }
  const result = safePath(root, path)
  guard(readChecked(result.target, result.info) === next, '写入后核对失败')
  return path
}

// Enumerate metadata, not full skill contents, for the chooser. Read the
// selected guidance again and compare the snapshot before it leaves this PC.
function getSkill(file) {
  const s = optionalStat(file)
  guard(s && !s.isSymbolicLink())
  return readChecked(file, s, 128000)
}
export function localSkills(root) {
  const bindings = new Map(),
    entries = [],
    names = new Set()
  const roots = [
    ...(root ? [join(root, '.agents', 'skills')] : []),
    join(homedir(), '.agents', 'skills'),
    join(homedir(), '.codex', 'skills'),
  ]
  for (const path of roots) {
    try {
      if (relative(path, realpathSync.native(path)) !== '' || lstatSync(path).isSymbolicLink()) continue
      for (const e of readdirSync(path, { withFileTypes: true }).slice(0, 900)) {
        if (!e.isDirectory() || e.isSymbolicLink() || e.name.startsWith('.')) continue
        try {
          const file = join(path, e.name, 'SKILL.md')
          const s = getSkill(file)
          const meta = s.match(/^---\r?\n([\s\S]+?)\r?\n---/)?.[1] || ''
          const name = (meta.match(/^name:\s*(.+)$/m)?.[1] || e.name).trim().slice(0, 90)
          if (names.has(name)) continue
          names.add(name)
          const id = secret(12),
            enabled = s.length <= 48000
          if (enabled) bindings.set(id, { file, digest: sha(s), personal: !root || path !== roots[0] })
          entries.push({
            id,
            name,
            kind: 'skill',
            enabled,
            description: enabled
              ? (meta.match(/^description:\s*(.+)$/m)?.[1] || '本机技能').slice(0, 160)
              : '文件过长，需精简至 48,000 字以内',
          })
        } catch {}
      }
    } catch {}
  }
  return { entries, bindings }
}
export function selectedGuidance(ids = [], bindings, extra = '') {
  guard(Array.isArray(ids) && ids.length <= 6 && typeof extra === 'string')
  const out = [extra]
  for (const id of ids) {
    const b = bindings.get(id)
    guard(b && relative(b.file, realpathSync.native(b.file)) === '', '技能位置已变更，请重新选择')
    const s = getSkill(b.file)
    guard(sha(s) === b.digest, '技能内容已变更，请重新选择')
    out.push(s)
  }
  const value = out.filter(Boolean).join('\n\n')
  guard(value.length <= 48000, '所选技能总计超过 48,000 字，请减少选择')
  return value
}
