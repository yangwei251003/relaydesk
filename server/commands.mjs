// Command execution requires local approval or a locally trusted project
// session. Project and executable checks apply in both modes.
import { spawn, execFile } from 'node:child_process'
import { join, dirname, basename } from 'node:path'
import { realpathSync } from 'node:fs'
import { developerTools, locate, inside } from './tool-paths.mjs'
export { locate }
import { validateFolder, blocked } from './environment.mjs'
import { guard, DeskError } from './guards.mjs'
const windows = process.platform === 'win32'
const tools = new Set(developerTools)
const compilers = /^(?:gcc|g\+\+|clang(?:\+\+)?|arm-none-eabi-(?:gcc|g\+\+)|armclang|armcc)$/
const shellFlags =
  /^(?:-[ce]|-enc|-command|--eval|--print|--exec|--shell|--config-env|--upload-pack|--exec-path|--git-dir|--work-tree|--output|--ext-diff|--textconv|--no-index|--paginate|--no-sandbox)(?:[= ]|$)/i
const unsafe = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/
export function planCommand(cwd, a) {
  guard(
    validateFolder(cwd) === cwd && tools.has(a?.program) && Array.isArray(a.args) && a.args.length <= 64,
    '仅可申请本机已有的开发工具，不支持任意 Shell',
  )
  guard(
    a.args.every(
      (x) =>
        typeof x === 'string' &&
        x.length <= 600 &&
        !unsafe.test(x) &&
        ((x === '-c' && (compilers.test(a.program) || a.program === 'ffmpeg')) ||
          (!shellFlags.test(x) &&
            (!/^(?:python(?:3)?|py|node|bun|deno|ruby|php|perl|git|npm|yarn|pnpm)$/.test(a.program) ||
              !/^-[ce].+/.test(x)))) &&
        !/(?:^|[=:@])(?:[\\/]|[A-Za-z]:|~[\\/])/.test(x) &&
        !x.split(/[\\/=]/).some((p) => p === '..' || blocked.test(p)),
    ) && a.args.join(' ').length <= 4200,
    '请使用可检查的项目相对路径，不能申请内联脚本或敏感路径',
  )
  if (['node', 'bun'].includes(a.program))
    guard(
      !a.args.some((x) =>
        /^(?:-p|-pe|--input-type|--import|--require|-r|--experimental-loader|--inspect)/.test(x),
      ),
      '不能申请内联脚本或调试服务',
    )
  if (a.program === 'git') {
    guard(
      [
        '--version',
        'version',
        'status',
        'diff',
        'log',
        'show',
        'branch',
        'ls-files',
        'rev-parse',
        'describe',
        'shortlog',
      ].includes(a.args[0]),
      '仅可查看 Git 状态、历史和差异',
    )
    if (['--version', 'version'].includes(a.args[0])) guard(a.args.length === 1, '请单独查询 Git 版本')
    if (a.args[0] === 'branch') guard(a.args.length === 1, '仅可列出分支')
  }
  const file = locate(a.program, cwd)
  let exe = file,
    args = a.args.slice()
  if (windows && /\.(bat|cmd)$/i.test(file)) {
    // Prefer Node's JS entrypoint over cmd.exe. Reject other batch wrappers
    // unless every token is a simple argument, without shell metacharacters.
    if (a.program === 'npm') {
      const cli = realpathSync(join(dirname(file), 'node_modules', 'npm', 'bin', 'npm-cli.js'))
      guard(!inside(cwd, cli))
      exe = locate('node', cwd)
      args = [cli, ...args]
    } else {
      guard(
        !/["%&|<>^!()]/.test(file) && args.every((x) => /^[\p{L}\p{N}_\-./:@=+]+$/u.test(x)),
        '批处理参数不安全，已阻止',
      )
      exe = join(process.env.SystemRoot, 'System32', 'cmd.exe')
      args = ['/d', '/v:off', '/s', '/c', '""' + file + '" ' + args.join(' ') + '"']
    }
  }
  const display = [exe, ...args].map((v) => JSON.stringify(v)).join(' ')
  return { cwd, file, program: a.program, original: a.args.slice(), exe, args, display }
}

export function commandEnv() {
  const env = {}
  const allowed =
    /^(?:PATH|PATHEXT|SystemRoot|WINDIR|SystemDrive|ComSpec|HOMEDRIVE|HOMEPATH|HOME|USERPROFILE|TEMP|TMP|TMPDIR|ProgramFiles(?:\(x86\))?|ProgramData|APPDATA|LOCALAPPDATA|LANG|LC_ALL|USER|USERNAME|JAVA_HOME|GOROOT|GOPATH|CARGO_HOME|RUSTUP_HOME|VIRTUAL_ENV|ANDROID_HOME|DOTNET_ROOT|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS)$/i
  for (const [k, v] of Object.entries(process.env)) if (allowed.test(k)) env[k] = v
  return {
    ...env,
    NO_COLOR: '1',
    CI: '1',
    PYTHONUTF8: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_PAGER: 'cat',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: windows ? 'NUL' : '/dev/null',
  }
}
export function stopTree(p) {
  if (!p.pid || p.exitCode !== null || p.signalCode) return
  if (windows) {
    execFile(
      join(process.env.SystemRoot, 'System32/taskkill.exe'),
      ['/pid', String(p.pid), '/t', '/f'],
      { windowsHide: true, timeout: 4000 },
      (err) => {
        if (err && !p.killed) p.kill()
      },
    )
  } else {
    try {
      process.kill(-p.pid, 'SIGKILL')
    } catch {
      p.kill()
    }
  }
}
export function redactOutput(text, cwd) {
  const home = process.env.USERPROFILE || process.env.HOME
  if (cwd) text = text.replaceAll(cwd, '.')
  if (home) text = text.replaceAll(home, '~')
  return text
    .replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '')
    .replace(/\x00/g, '')
    .replace(
      /(?:authorization\s*[:=]\s*(?:bearer\s+)?|(?:token|password|secret|api[_-]?key)\s*[:=]\s*)[^\s,;]+/gi,
      '[已隐藏敏感内容]',
    )
    .replace(/\b(?:sk-|gh[pousr]_|github_pat_|AKIA|sb_secret_)[a-zA-Z0-9_-]{10,}\b/g, '[已隐藏密钥]')
    .replace(
      /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/g,
      '[已隐藏私钥]',
    )
}
// The log is private to this tab. Keep the beginning and end on overflow
// rather than silently losing the first compiler diagnostic.
const MAX_LOG = 4 * 1024 * 1024
const TAIL = 64 * 1024
export function excerpt(text, limit) {
  if (text.length <= limit) return text
  const n = Math.floor(limit / 2)
  return text.slice(0, n) + '\n… [中间内容已省略，请按位置读取日志] …\n' + text.slice(-n)
}
export class OutputLog {
  first = ''
  tail = ''
  count = 0
  constructor(cwd) {
    this.cwd = cwd
  }
  get limited() {
    return this.count > this.first.length + this.tail.length
  }
  append(part) {
    this.count += part.length
    const take = Math.min(MAX_LOG - this.first.length, part.length)
    if (take > 0) this.first += part.slice(0, take)
    if (take < part.length) this.tail = (this.tail + part.slice(take)).slice(-TAIL)
  }
  text() {
    const gap = this.count - this.first.length - this.tail.length
    return redactOutput(
      this.first + (gap > 0 ? '\n… [超出日志容量，省略 ' + gap + ' 个字符] …\n' : '') + this.tail,
      this.cwd,
    )
  }
  page(offset = 0, query = '') {
    const text = this.text()
    guard(
      Number.isSafeInteger(offset) &&
        offset >= 0 &&
        offset <= text.length &&
        typeof query === 'string' &&
        query.length <= 180,
      '日志位置或关键词无效',
    )
    const found = query ? text.indexOf(query, offset) : offset
    const start = found < 0 ? text.length : found
    const end = start + 24000
    return {
      offset: found,
      length: text.length,
      rawLength: this.count,
      content: text.slice(start, end),
      nextOffset: end < text.length ? end : null,
      limited: this.limited,
    }
  }
}
export function startProcess(
  plan,
  signal,
  { interactive = false, onProgress = () => {}, log = new OutputLog(plan.cwd) } = {},
) {
  signal.throwIfAborted()
  const again = plan.recheck
    ? plan.recheck()
    : planCommand(plan.cwd, { program: plan.program, args: plan.original })
  guard(
    again.display === plan.display && again.cwd === plan.cwd && again.identity === plan.identity,
    '执行程序已改变，请重新确认',
  )
  const p = spawn(plan.exe, plan.args, {
    cwd: plan.cwd,
    shell: false,
    windowsHide: true,
    detached: !windows,
    env: commandEnv(),
    windowsVerbatimArguments: windows && basename(plan.exe).toLowerCase() === 'cmd.exe',
    stdio: [interactive ? 'pipe' : 'ignore', 'pipe', 'pipe'],
  })
  let last = 0
  const job = {
    log,
    state: 'starting',
    code: null,
    interactive,
    stop() {
      if (!['starting', 'running'].includes(job.state)) return
      job.state = 'stopping'
      p.stdin?.destroy()
      stopTree(p)
    },
    write(value, end = false) {
      guard(interactive && job.state === 'running' && p.stdin?.writable, '该进程没有可写入的标准输入')
      guard(
        typeof value === 'string' && value.length <= 4096 && !/[\0\x1b]/.test(value),
        '请输入 4096 个字符内的普通文本',
      )
      guard(p.stdin.writableLength < 65536, '程序尚未读取上一次输入，请稍后重试')
      if (end) {
        p.stdin.end(value)
        job.interactive = false
      } else p.stdin.write(value)
    },
  }
  p.stdin?.on('error', () => {
    job.interactive = false
  })
  signal.addEventListener('abort', job.stop, { once: true })
  for (const stream of [p.stdout, p.stderr]) {
    stream.setEncoding('utf8')
    stream.on('data', (part) => {
      log.append(part)
      if (!signal.aborted && Date.now() - last > 900) {
        last = Date.now()
        onProgress(log.count, log.text().slice(-3000))
      }
    })
  }
  job.started = new Promise((resolve) => {
    p.once('spawn', () => {
      if (job.state === 'starting') job.state = 'running'
      resolve(true)
    })
    p.once('error', () => resolve(false))
  })
  job.done = new Promise((resolve) => {
    p.once('error', () => {
      job.state = 'failed'
    })
    p.once('close', (code) => {
      signal.removeEventListener('abort', job.stop)
      job.state =
        job.state === 'stopping' || signal.aborted
          ? 'stopped'
          : job.state === 'failed'
            ? 'failed'
            : 'exited'
      job.interactive = false
      job.code = code ?? -1
      resolve({ code: job.code, output: excerpt(log.text(), 48000) })
    })
  })
  return job
}
export async function executeCommand(plan, signal, onProgress = () => {}, log) {
  const job = startProcess(plan, signal, { onProgress, log })
  const result = await job.done
  guard(!signal.aborted, '已中断本机程序')
  guard(job.state !== 'failed', '程序启动失败，请检查本机可执行文件和权限')
  return result
}
