import { basename, dirname, join, relative } from 'node:path'
import {
  lstatSync,
  constants,
  mkdirSync,
  readFileSync,
  writeFileSync,
  realpathSync,
  readdirSync,
  unlinkSync,
} from 'node:fs'
import { open, copyFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { guard, DeskError, secret } from './guards.mjs'
import { validMachinePart } from './machine-paths.mjs'

const trash = '.relaydesk-recovery'
const token = /^[\w-]{20}$/
const optional = (path) => lstatSync(path, { throwIfNoEntry: false })
function normal(path) {
  const info = optional(path)
  guard(
    info?.isFile() &&
      info.nlink === 1 &&
      !info.isSymbolicLink() &&
      !relative(path, realpathSync.native(path)),
    '只可操作普通独立文件，不处理目录或链接',
  )
  return info
}
function pointer(info) {
  return [info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs].join('/')
}
function snapshot(path) {
  const info = normal(path)
  return { fingerprint: pointer(info), size: info.size }
}
function checkDir(dir, create = false) {
  if (create && !optional(dir)) mkdirSync(dir, { mode: 0o700 })
  const info = optional(dir)
  guard(
    info?.isDirectory() && !info.isSymbolicLink() && relative(dir, realpathSync.native(dir)) === '',
    '恢复目录无效或已移动',
  )
}
function record(parent, id) {
  guard(typeof id === 'string' && token.test(id), '无效的恢复编号')
  const base = join(parent, trash)
  checkDir(base)
  const dir = join(base, id)
  checkDir(dir)
  const manifest = join(dir, 'record.json')
  guard(normal(manifest).size <= 4096, '恢复记录无效')
  const info = JSON.parse(readFileSync(manifest, 'utf8'))
  const content = join(dir, 'content')
  guard(
    /^[a-f0-9]{64}$/.test(info.sha256) &&
      validMachinePart(info.name) &&
      normal(content).size === info.bytes,
    '恢复文件已改变',
  )
  return { content, sha256: info.sha256, info: { id, name: info.name, bytes: info.bytes, at: info.at } }
}
export function recoveryList(locations, parent) {
  const dir = locations.directory(parent).path
  const base = join(dir, trash)
  if (!optional(base)) return []
  checkDir(base)
  return readdirSync(base)
    .filter((x) => token.test(x))
    .flatMap((id) => {
      try {
        return [record(dir, id).info]
      } catch {
        return []
      }
    })
    .sort((a, b) => b.at - a.at)
    .slice(0, 200)
}
export function prepareTransfer(locations, args) {
  const { operation } = args
  guard(
    ['copy', 'move', 'recycle', 'restore'].includes(operation),
    '可用操作为 copy、move、recycle 或 restore',
  )
  let src, dest, expectedHash
  if (operation === 'restore') {
    const parent = locations.directory(args.path).path
    const { content, info, sha256 } = record(parent, args.id)
    expectedHash = sha256
    src = content
    dest = locations.resolve(join(parent, info.name), true, true)
  } else {
    src = locations.resolve(args.path, operation !== 'copy')
    if (operation !== 'recycle') {
      dest = locations.resolve(args.to, true, true)
      checkDir(dirname(dest))
    }
  }
  const { fingerprint, size } = snapshot(src)
  guard(!dest || !optional(dest), '同名文件已存在，不会覆盖，请选择其他名称')
  const label = { copy: '复制', move: '移动或重命名', recycle: '暂存以便恢复', restore: '恢复' }[
    operation
  ]
  return {
    src,
    dest,
    operation,
    expectedHash,
    fingerprint,
    size,
    args,
    display: [
      label + ' · ' + size + ' 字节',
      src,
      '→ ' + (dest || join(dirname(src), trash)),
      args.reason ? '说明 ' + String(args.reason).slice(0, 260) : '',
    ]
      .filter(Boolean)
      .join('\n'),
  }
}
async function digest(file, expected, signal) {
  const fd = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
  try {
    guard(pointer(await fd.stat()) === expected, '文件已改变，未继续')
    const hash = createHash('sha256')
    const buffer = Buffer.allocUnsafe(1024 * 512)
    for (;;) {
      signal.throwIfAborted()
      const { bytesRead } = await fd.read(buffer, 0, buffer.length, null)
      if (!bytesRead) break
      hash.update(buffer.subarray(0, bytesRead))
    }
    guard(pointer(await fd.stat()) === expected, '处理期间文件变动，已保留源文件')
    return hash.digest('hex')
  } finally {
    await fd.close()
  }
}
export async function commitTransfer(locations, plan, signal) {
  signal.throwIfAborted()
  const again = prepareTransfer(locations, plan.args)
  guard(
    plan.src === again.src &&
      plan.dest === again.dest &&
      plan.fingerprint === again.fingerprint &&
      plan.expectedHash === again.expectedHash,
    '确认后文件已改变，已取消',
  )
  const { src, size, operation, fingerprint } = plan
  let { dest } = plan
  let undo
  const before = await digest(src, fingerprint, signal)
  signal.throwIfAborted()
  if (operation === 'restore') guard(before === plan.expectedHash, '恢复文件校验失败，已保留原件')
  if (operation === 'recycle') {
    const parent = dirname(src),
      base = join(parent, trash),
      id = secret(15)
    checkDir(base, true)
    const dir = join(base, id)
    mkdirSync(dir, { mode: 0o700 })
    checkDir(dir)
    writeFileSync(
      join(dir, 'record.json'),
      JSON.stringify({ name: basename(src), at: Date.now(), bytes: size, sha256: before }),
      { mode: 0o600, flag: 'wx' },
    )
    dest = join(dir, 'content')
    undo = { operation: 'restore', path: locations.label(parent), id }
  }
  try {
    signal.throwIfAborted()
    guard(snapshot(src).fingerprint === fingerprint, '源文件已变化，未处理')
    await copyFile(src, dest, constants.COPYFILE_EXCL)
    const after = snapshot(dest)
    guard(
      size === after.size && before === (await digest(dest, after.fingerprint, signal)),
      '副本核对失败，已保留源文件',
    )
    signal.throwIfAborted()
    guard(
      snapshot(src).fingerprint === fingerprint && snapshot(dest).fingerprint === after.fingerprint,
      '验证期间文件变动，已保留源文件',
    )
    if (operation !== 'copy') {
      if (operation === 'restore') guard(record(dirname(dest), plan.args.id).content === src)
      else guard(locations.resolve(plan.args.path, true) === src)
      if (operation === 'recycle') guard(record(dirname(src), undo.id).content === dest)
      else guard(locations.resolve(dest, true) === dest)
      unlinkSync(src)
      guard(
        !optional(src) && snapshot(dest).fingerprint === after.fingerprint,
        '请核对两处文件的实际状态',
      )
    }
    return {
      operation,
      verified: true,
      bytes: size,
      output: undo ? undefined : locations.label(dest),
      undo,
    }
  } catch (e) {
    if (e instanceof DeskError) throw e
    throw new DeskError('操作未完全确认，请检查两处文件、权限与可用空间。不会自动重试。')
  }
}

export function prepareGroup(loc, operation, files, reason = '') {
  guard(
    ['copy', 'move', 'recycle'].includes(operation) &&
      Array.isArray(files) &&
      files.length > 0 &&
      files.length <= 24,
    '请选择 1 到 24 个普通文件',
  )
  const paths = new Set()
  const plans = files.map((f) => {
    guard(
      f &&
        typeof f.path === 'string' &&
        typeof f.to === 'string' &&
        (operation === 'recycle' ? !f.to : !!f.to),
      '请列出源文件与目标文件',
    )
    const plan = prepareTransfer(loc, { operation, path: f.path, to: f.to })
    for (const name of [plan.src, plan.dest].filter(Boolean)) {
      const key = process.platform === 'linux' ? name : name.normalize('NFC').toLowerCase()
      guard(!paths.has(key), '同一批次中有重复的源文件或目标，不执行任何操作')
      paths.add(key)
    }
    return plan
  })
  const bytes = plans.reduce((total, p) => total + p.size, 0)
  const display = plans.map((plan, i) => [i + 1, plan.display].join('. ')).join('\n\n')
  guard(display.length < 22000, '路径过长，请分批操作')
  const reasonText = String(reason || '')
    .replace(/[\0-\x1f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .slice(0, 300)
  return {
    plans,
    bytes,
    display:
      '共 ' +
      plans.length +
      ' 项 · ' +
      bytes +
      ' 字节\n' +
      display +
      (reasonText ? '\n\n说明 ' + reasonText : ''),
  }
}
export async function commitGroup(loc, group, signal, onSuccess = () => {}) {
  signal.throwIfAborted()
  // Reject a stale preview before *any* change. Each file is also checked
  // again when its turn comes. A partial result is explicit, never replayed.
  for (const plan of group.plans) {
    const now = prepareTransfer(loc, plan.args)
    guard(
      plan.fingerprint === now.fingerprint && plan.src === now.src && plan.dest === now.dest,
      '确认后文件已变化，本批未执行',
    )
  }
  const completed = []
  for (const plan of group.plans) {
    try {
      const result = await commitTransfer(loc, plan, signal)
      completed.push({ path: loc.label(plan.src), ...result })
      onSuccess(plan, result)
    } catch (e) {
      signal.throwIfAborted()
      return {
        status: 'partial',
        completed,
        failed: loc.label(plan.src),
        reason: e instanceof DeskError ? e.message : '未核实此文件的结果，请检查原位置和目标位置',
        notAttempted: group.plans.length - completed.length - 1,
      }
    }
  }
  return { status: 'completed', completed }
}
export async function identifyDuplicates(loc, paths, signal) {
  guard(Array.isArray(paths) && paths.length >= 2 && paths.length <= 64, '请指定要核对的 2–64 个文件')
  const files = new Map()
  for (const path of paths) {
    const file = loc.resolve(path)
    const key = process.platform === 'linux' ? file : file.toLowerCase()
    if (!files.has(key)) files.set(key, { file, ...snapshot(file) })
  }
  const sizes = new Set(),
    maybe = new Set()
  for (const row of files.values()) {
    if (sizes.has(row.size)) maybe.add(row.size)
    sizes.add(row.size)
  }
  const groups = new Map()
  let hashed = 0
  for (const row of files.values()) {
    if (!maybe.has(row.size)) continue
    const key = await digest(row.file, row.fingerprint, signal)
    hashed++
    if (!groups.has(key)) groups.set(key, { bytes: row.size, paths: [] })
    groups.get(key).paths.push(loc.label(row.file))
  }
  for (const row of files.values())
    guard(
      snapshot(loc.resolve(row.file)).fingerprint === row.fingerprint,
      '核对时文件发生变化，请重新检查',
    )
  const duplicates = [...groups.values()].filter((g) => g.paths.length >= 2)
  return {
    checked: files.size,
    hashed,
    duplicates,
    duplicateBytes: duplicates.reduce((v, g) => v + g.bytes * (g.paths.length - 1), 0),
    changed: false,
  }
}
