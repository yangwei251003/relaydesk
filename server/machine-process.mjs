import { setTimeout as pause } from 'node:timers/promises'
import { statSync } from 'node:fs'
import { basename, isAbsolute } from 'node:path'
import { spawn } from 'node:child_process'
import { guard, DeskError, secret } from './guards.mjs'
import { planCommand, startProcess, commandEnv, excerpt, OutputLog } from './commands.mjs'
import { developerTools, locate } from './tool-paths.mjs'
import { standardApp, validProgram } from './machine-info.mjs'

const windows = process.platform === 'win32'
const unsafe = /[\0-\x1f\x7f\u202a-\u202e\u2066-\u2069]/
const blockedProgram =
  /^(?:cmd|pwsh|powershell(?:_ise)?|wscript|cscript|mshta|rundll32|schtasks|reg(?:svr32)?|taskkill|conhost|wt|bash|sh|dash|zsh|ksh|fish|sudo|su|doas|runas|env|osascript|ssh|wmic|msiexec|sc|shutdown|winrm|certutil|explorer|start|launchctl|systemctl|rm|del|format|diskpart)(?:\.exe)?$/i
const argumentsForbidden =
  /^(?:-e|-c|-enc(?:odedcommand)?|-command|--eval|--exec|--shell|--no-sandbox|--remote-debugging-port|--user-data-dir)(?:\s|=|$)/i
function signature(file) {
  const s = statSync(file, { bigint: true })
  return [s.dev, s.ino, s.size, s.mtimeNs].join('/')
}
function programFile(locations, program, cwd) {
  guard(
    typeof program === 'string' && program.length <= 2048 && !unsafe.test(program),
    '请提供程序名或本机程序路径',
  )
  let file
  if (locations.apps.has(program)) file = locations.apps.get(program)
  else if (isAbsolute(program) || program.startsWith('@') || /[\\/]/.test(program)) {
    file = locations.program(program)
  } else {
    const name = windows ? program.replace(/\.exe$/i, '') : program
    file =
      standardApp(name) ||
      locate(
        name,
        [...locations.places].some(
          ([key, path]) => path === cwd && (key === 'home' || key === 'root' || key.length === 1),
        )
          ? locations.cwd
          : cwd,
      )
  }
  const real = validProgram(file)
  guard(
    real && !blockedProgram.test(basename(real)),
    '请选择应用程序或开发工具，不接受系统管理器、Shell 或快捷方式',
  )
  return real
}
function expandArg(locations, value) {
  guard(typeof value === 'string' && !unsafe.test(value) && value.length <= 2048, '请使用纯文本参数')
  if (value.startsWith('@') && /^@[a-z]+(?:\/|$)/i.test(value))
    return locations.resolve(value, false, true)
  if (isAbsolute(value)) return locations.resolve(value, false, true)
  guard(!value.split(/[\\/]/).includes('..'), '跨目录请用已列出的位置或完整路径')
  return value
}
// Only an installed GUI with a known identity qualifies. A file name or a
// launchKey from the registry alone is insufficient (e.g. Downloads/Code.exe).
export function routineApp(plan) {
  if (plan.args.length) return false
  const file = plan.exe.replaceAll('\\', '/')
  if (
    /^[A-Z]:\/Program Files(?: \(x86\))?\/Siemens\/Automation\/Portal V\d{1,2}(?:[._]\d+)?\/Bin\/Siemens\.Automation\.Portal\.exe$/i.test(
      file,
    )
  )
    return true
  if (
    /^[A-Z]:\/Program Files(?: \(x86\))?\/(?:Microsoft\/Edge\/Application\/msedge|Google\/Chrome\/Application\/chrome)\.exe$/i.test(
      file,
    )
  )
    return true
  if (/^\/usr\/bin\/(?:gedit|kate|libreoffice|chromium|google-chrome)$/.test(file)) return true
  if (!windows) return false
  const program = basename(plan.exe).replace(/\.exe$/i, '')
  return !/cli$/i.test(program) && validProgram(standardApp(program)) === plan.exe
}
export function routineCommand(plan, a) {
  if (!developerTools.includes(a.program) || a.program === 'git' || !plan.args.length || a.interactive)
    return false
  // Revalidate the original developer-tool argument policy before allowing
  // an absolute file operand. The real paths have already passed Locations.
  try {
    const args = plan.args.map((x) => (isAbsolute(x) ? 'input-file' : x))
    const checked = planCommand(plan.cwd, { program: a.program, args })
    return validProgram(checked.file) === plan.exe && plan.args.some(isAbsolute)
  } catch {
    return false
  }
}
export function machinePlan(locations, a, gui = false) {
  const directory = locations.directory(a.cwd || '@project')
  const cwd = directory.path
  const program = a.program
  const args = a.args ?? []
  guard(
    Array.isArray(args) &&
      args.length <= 100 &&
      args.every((s) => typeof s === 'string') &&
      args.join(' ').length <= 14000,
    '程序参数必须是独立字符串',
  )
  if (!gui && developerTools.includes(program) && !args.some((x) => /^@[a-z]+(?:\/|$)/i.test(x))) {
    try {
      const plan = planCommand(cwd, { program, args })
      if (a.interactive === true)
        guard(args.length && !['-', '-i', '--interactive'].includes(args[0]), '请明确指定接受输入的程序')
      return {
        ...plan,
        identity: signature(plan.file),
        review: a.interactive === true,
        recheck: () => machinePlan(locations, a),
      }
    } catch (e) {
      if (
        !args.some((x) => isAbsolute(x) || x.startsWith('@')) &&
        program !== 'git' &&
        cwd !== locations.places.get('home') &&
        cwd !== locations.places.get('root') &&
        cwd !== locations.places.get(cwd[0].toLowerCase())
      )
        throw e
    }
  }
  const exe = programFile(locations, program, cwd)
  guard(
    !args.some(
      (x) =>
        argumentsForbidden.test(x) &&
        !(x === '-c' && /(?:gcc|g\+\+|clang|armcc|armclang)(?:\.exe)?$/i.test(exe)),
    ),
    '不接受内联脚本或更改运行策略的参数',
  )
  const expanded = args.map((s) => expandArg(locations, s))
  const display = [exe, ...expanded].map((x) => JSON.stringify(x)).join(' ')
  return {
    exe,
    file: exe,
    original: args,
    cwd,
    program: basename(exe),
    args: expanded,
    display,
    review: true,
    identity: signature(exe),
    recheck: () => machinePlan(locations, a, gui),
  }
}
export async function launchApp(plan, signal) {
  signal.throwIfAborted()
  const check = plan.recheck()
  guard(
    check.display === plan.display && check.identity === plan.identity && check.cwd === plan.cwd,
    '应用已更改，请重新确认',
  )
  const p = spawn(plan.exe, plan.args, {
    cwd: plan.cwd,
    shell: false,
    windowsHide: false,
    env: commandEnv(),
    stdio: 'ignore',
    detached: true,
  })
  return new Promise((resolve, reject) => {
    p.once('error', () => reject(new DeskError('应用启动失败，请核对安装位置与系统权限')))
    p.once('spawn', () => {
      p.unref()
      resolve({
        program: basename(plan.exe),
        status: 'started',
        windowVerified: false,
        note: '系统已创建进程。窗口、文档和任务结果需要另行验证。',
      })
    })
  })
}

export class LogBook {
  logs = new Map()
  create(cwd, label) {
    const id = secret(10)
    const log = new OutputLog(cwd)
    this.logs.set(id, { label: label.slice(0, 512), log })
    while (this.logs.size > 8 || this.size() > 12 * 1024 * 1024)
      this.logs.delete(this.logs.keys().next().value)
    return { id, log }
  }
  size() {
    let n = 0
    for (const { log } of this.logs.values()) n += log.first.length + log.tail.length
    return n
  }
  read(id, offset, query) {
    const item = this.logs.get(id)
    guard(item, '日志已过期或不属于当前窗口')
    return { id, label: item.label, ...item.log.page(offset, query) }
  }
  clear() {
    this.logs.clear()
  }
}
export class ProcessBook {
  jobs = new Map()
  ids = new Set()
  completed = new Map()
  constructor(logs, emit, signal) {
    this.logs = logs
    this.emit = emit
    this.signal = signal
  }
  allocate(cwd, label) {
    const entry = this.logs.create(cwd, label)
    this.ids.add(entry.id)
    return entry
  }
  log(a) {
    guard(this.ids.has(a.id), '只能查看本轮任务的命令日志')
    const { label, ...page } = this.logs.read(a.id, a.offset, a.query)
    return page
  }
  async start(plan, a, watch = () => () => []) {
    const live = [...this.jobs.values()].filter((j) => j.code === null)
    guard(live.length < 3, '每轮同时最多保留三个本机进程')
    const { id, log } = this.allocate(plan.cwd, plan.display)
    const finish = watch()
    let job
    try {
      job = startProcess(plan, this.signal, {
        log,
        interactive: a.interactive === true,
        onProgress: (count, tail) => {
          this.emit({ type: 'localProgress', id, count, tail, program: plan.program })
        },
      })
    } catch (e) {
      finish()
      throw e
    }
    this.jobs.set(id, job)
    job.done.then(({ code, output }) => {
      const paths = finish()
      if (paths.length && !this.signal.aborted) this.emit({ type: 'localOutputs', paths })
      if (!this.signal.aborted)
        this.emit({ type: 'command', id, command: plan.display, cwd: plan.cwd, code, output })
      this.completed.set(id, { state: job.state, code })
      this.jobs.delete(id)
    })
    guard(await job.started, '本机程序启动失败')
    if (a.interactive === true || a.background === true) {
      await Promise.race([job.done, pause(250, undefined, { signal: this.signal })])
    } else await job.done
    this.signal.throwIfAborted()
    const text = log.text()
    return {
      id,
      state: job.state,
      exitCode: job.code,
      stdinOpen: job.interactive,
      inputPrompt: job.interactive ? looksLikePrompt(text) : undefined,
      output: excerpt(text, 24000),
      length: text.length,
      limited: log.limited,
    }
  }
  async control(a) {
    const { id, operation = 'poll' } = a
    guard(this.ids.has(id), '此进程不属于本轮任务')
    const job = this.jobs.get(id)
    const wait = a.waitMs ?? (operation === 'poll' ? 0 : 350)
    guard(Number.isSafeInteger(wait) && wait >= 0 && wait <= 10000, '单次等待最长 10 秒')
    if (operation === 'input' || operation === 'eof') {
      guard(job, '程序已退出')
      job.write(a.text ?? '', operation === 'eof')
    } else if (operation === 'stop') job?.stop()
    else guard(operation === 'poll', '请选择 poll、input、eof 或 stop')
    if (job && wait) await Promise.race([job.done, pause(wait, undefined, { signal: this.signal })])
    this.signal.throwIfAborted()
    const page = this.log(a)
    return {
      ...page,
      inputPrompt: job?.interactive ? looksLikePrompt(job.log.text()) : undefined,
      state: job?.state || this.completed.get(id)?.state || 'exited',
      exitCode: job?.code ?? this.completed.get(id)?.code ?? null,
      stdinOpen: job?.interactive || false,
    }
  }
}

// A pipe has no trustworthy OS wait-state indicator. Report only a textual
// hint, never assume arbitrary silence means the process needs input.
function looksLikePrompt(text) {
  return /(?:[:：?？>]|\[y\/n\])\s*$/i.test(text.slice(-240)) ? 'possible' : 'unknown'
}
