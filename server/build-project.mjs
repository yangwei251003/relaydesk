// Build adapters for native projects. Detect formats from the selected file.
// Build-only invocations never request a flash, debugger or hardware session.
import { basename, dirname, join } from 'node:path'
import { readdirSync, lstatSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { machinePlan } from './machine-process.mjs'
import { guard, DeskError, secret, sha } from './guards.mjs'
import { redactOutput, excerpt } from './commands.mjs'
import { safePath, readChecked } from './workspace.mjs'
import { validMachinePart } from './machine-paths.mjs'

function read(loc, file) {
  const { root, path } = loc.file(file)
  const { target, info } = safePath(root, path)
  return readChecked(target, info, 5 * 1024 * 1024)
}
function field(source, regex) {
  return [
    ...new Set([...source.matchAll(regex)].map((m) => m[1].trim()).filter((t) => t && t.length <= 120)),
  ].slice(0, 32)
}
const safeTarget = /^[\p{L}\p{N}_.+][\p{L}\p{N}_. +()-]{0,89}$/u
function describe(loc, file) {
  const name = basename(file)
  const text = read(loc, file)
  const info = { file: loc.label(file), targets: [], devices: [], signature: sha(text) }
  if (/\.uvprojx?$/i.test(name)) {
    const targets = field(text, /<TargetName>\s*([^<]{1,136})<\/TargetName>/gi)
    const devices = field(text, /<Device>\s*([^<]{1,136})<\/Device>/gi)
    return {
      ...info,
      kind: 'Keil µVision',
      program: 'UV4',
      targets,
      devices,
      toolchain: field(text, /<ToolsetName>\s*([^<]{1,136})<\/ToolsetName>/gi),
    }
  }
  if (name === '.cproject' || name === '.project') {
    const root = dirname(file)
    const descriptor = read(loc, join(root, '.project'))
    const config = read(loc, join(root, '.cproject'))
    const project = descriptor
      .match(/<projectDescription[^>]*>\s*<name>\s*([^<]+)<\/name>/i)?.[1]
      ?.trim()
    const targets = field(config, /<configuration\b[^>]*\bname="([^"]{1,120})"/g)
    const devices = field(config, /\bvalue="(STM32[A-Za-z0-9_-]+)"/g)
    return {
      ...info,
      signature: sha(descriptor + '\0' + config),
      kind: 'STM32CubeIDE / Eclipse CDT',
      program: 'stm32cubeidec',
      project,
      targets,
      devices,
    }
  }
  if (name === 'CMakeCache.txt') return { ...info, kind: 'CMake', program: 'cmake' }
  if (/^makefile$/i.test(name)) return { ...info, kind: 'Make', program: 'make' }
  if (/\.(?:sln|slnx|csproj|fsproj|vbproj)$/i.test(name))
    return { ...info, kind: '.NET', program: 'dotnet' }
  throw new DeskError('请选择 .uvprojx、.cproject、CMakeCache.txt、Makefile 或 .NET 工程文件')
}
const artifact = /\.(?:elf|hex|bin|axf|exe|dll|a|lib|map|o|obj|out)$/i
function artifacts(loc, cwd) {
  const files = new Map(),
    queue = [[cwd, 0]]
  let visited = 0
  while (queue.length && visited < 3500) {
    const [folder, depth] = queue.shift()
    let entries
    try {
      entries = readdirSync(loc.resolve(folder), { withFileTypes: true })
    } catch {
      continue
    }
    for (const e of entries) {
      if (++visited > 3500) break
      if (!validMachinePart(e.name) || e.isSymbolicLink()) continue
      const file = join(folder, e.name)
      if (e.isDirectory() && depth < 3 && queue.length < 120) queue.push([file, depth + 1])
      if (!e.isFile() || !artifact.test(e.name)) continue
      try {
        const s = lstatSync(loc.resolve(file))
        files.set(file, { at: s.mtimeMs, bytes: s.size, ino: s.ino })
      } catch {}
    }
  }
  return { files, limited: visited >= 3500 || !!queue.length }
}
const priority = (file) =>
  /\.(?:hex|elf|bin|axf|exe|dll|out)$/i.test(file) ? 0 : /\.(?:o|obj)$/i.test(file) ? 2 : 1
export function buildPlan(loc, a) {
  guard(['inspect', 'build'].includes(a.operation), '请选择 inspect 或 build')
  const file = loc.resolve(a.path),
    cwd = dirname(file)
  const info = describe(loc, file)
  const { signature, ...details } = info
  const view = { ...details, flash: 'not_requested', debug: 'not_started' }
  if (a.operation === 'inspect') return { view }
  let target = String(a.target || '').trim()
  guard(
    !target || (safeTarget.test(target) && target !== '.' && target !== '..'),
    '请提供明确的构建目标名称',
  )
  if (info.targets.length) {
    if (!target && info.targets.length === 1) target = info.targets[0]
    guard(
      safeTarget.test(target) && info.targets.includes(target),
      '请用 inspect 列出工程目标并明确指定其中一个',
    )
  }
  const args = [],
    program = a.program || info.program
  guard(
    !/^(?:clean|distclean|uninstall|install|flash|program|erase|upload|deploy|reset|burn|download|debug|clean-all)$/i.test(
      target,
    ),
    '此处只允许构建目标',
  )
  let log, workspace
  switch (info.program) {
    case 'UV4': {
      log = join(cwd, 'relaydesk-build-' + secret(9) + '.log')
      args.push('-b', basename(file))
      if (target) args.push('-t', target)
      args.push('-o', basename(log))
      break
    }
    case 'stm32cubeidec': {
      guard(
        info.project && safeTarget.test(info.project) && target,
        '请选择工程配置，例如 Debug 或 Release',
      )
      const escape = (s) => s.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&')
      workspace = loc.resolve('@home/Relaydesk Projects/IDE-' + secret(10), true, true)
      args.push(
        '-nosplash',
        '-application',
        'org.eclipse.cdt.managedbuilder.core.headlessbuild',
        '-data',
        workspace,
        '-import',
        cwd,
        '-build',
        escape(info.project) + '/' + escape(target),
      )
      break
    }
    case 'cmake':
      args.push('--build', '.')
      if (target) args.push('--target', target)
      break
    case 'make':
      args.push('-f', basename(file))
      if (target) args.push(target)
      break
    case 'dotnet':
      args.push('build', basename(file))
      if (target) args.push('--configuration', target)
      break
  }
  const plan = machinePlan(loc, { program, cwd, args })
  const names = {
    UV4: /^uv4(?:\.exe)?$/i,
    stm32cubeidec: /^stm32cubeidec?(?:\.exe)?$/i,
    cmake: /^cmake(?:\.exe)?$/i,
    make: /^(?:(?:mingw32-|g)?make)(?:\.exe)?$/i,
    dotnet: /^dotnet(?:\.exe)?$/i,
  }
  guard(names[info.program].test(basename(plan.exe)), '程序名称与选择的工程类型不匹配，请确认工具路径')
  return {
    plan,
    view: { ...view, target },
    async run(turn, signal) {
      signal.throwIfAborted()
      guard(describe(loc, file).signature === signature, '工程配置已改变，请重新核对')
      if (log) guard(!existsSync(log), '日志路径已存在')
      if (workspace) {
        guard(!existsSync(workspace), '工作区已存在，请重新选择')
        mkdirSync(workspace, { recursive: true, mode: 0o700 })
        guard(loc.directory(workspace).path === workspace)
      }
      const before = artifacts(loc, cwd)
      const result = await turn.processes.start(plan, {})
      signal.throwIfAborted()
      let logFile,
        diagnostics = result.output
      if (log && existsSync(log)) {
        try {
          const verified = loc.resolve(log)
          const info = lstatSync(verified)
          if (info.isFile() && info.nlink === 1 && info.size <= 8 * 1024 * 1024) {
            const buffer = readFileSync(verified)
            let text = buffer.toString('utf8')
            if (text.includes('\ufffd')) text = new TextDecoder('gb18030').decode(buffer)
            diagnostics = redactOutput(text, cwd)
            logFile = loc.label(verified)
          }
        } catch {}
      }
      const after = artifacts(loc, cwd)
      const fresh = [...after.files]
        .filter(([file, data]) => {
          const prev = before.files.get(file)
          return !prev || data.at !== prev.at || data.bytes !== prev.bytes || data.ino !== prev.ino
        })
        .sort(([a], [b]) => priority(a) - priority(b))
      const paths = fresh.slice(0, 16).map(([p]) => p)
      if (logFile) paths.push(log)
      if (paths.length) turn.emit({ type: 'localOutputs', paths })
      const status =
        result.exitCode === 0
          ? 'completed'
          : info.program === 'UV4' && result.exitCode === 1
            ? 'warnings'
            : 'failed'
      const errors = diagnostics
        .split(/\r?\n/)
        .filter((line) => /\berror\b|\bfatal\b|错误|失败/i.test(line))
        .slice(0, 18)
        .map((line) => line.slice(0, 450))
      return {
        ...view,
        target,
        status,
        exitCode: result.exitCode,
        id: result.id,
        errors,
        output: excerpt(diagnostics, 22000),
        logFile,
        workspace: workspace ? loc.label(workspace) : undefined,
        artifacts: fresh.slice(0, 16).map(([p, v]) => ({ path: loc.label(p), bytes: v.bytes })),
        limited: before.limited || after.limited || fresh.length > 16,
        note: '只核对退出码、日志与工程内有限范围的产物变化。未验证固件、烧录、调试器连接或实物状态。',
      }
    },
  }
}
