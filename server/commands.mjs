// Commands are proposals. Only a single-use decision from the authenticated
// loopback UI can give an already-resolved invocation to executeCommand().
import { spawn, execFile } from 'node:child_process'
import { delimiter, join, isAbsolute, relative, dirname, basename } from 'node:path'
import { accessSync, constants, realpathSync, statSync } from 'node:fs'
import { validateFolder, blocked } from './codex.mjs'
import { guard, DeskError } from './security.mjs'
const windows = process.platform === 'win32'
const tools = new Set([
  'node',
  'python',
  'python3',
  'npm',
  'pnpm',
  'yarn',
  'bun',
  'go',
  'cargo',
  'java',
  'javac',
  'dotnet',
  'cmake',
  'ruby',
  'php',
  'dart',
  'flutter',
  'uv',
  'rustc',
  'gcc',
  'clang',
  'make',
  'git',
  'deno',
  'gradle',
  'mvn',
  'tsc',
  'pytest',
])
const shellFlags =
  /^(?:-[ce]|-enc|-command|--eval|--print|--exec|--shell|--config-env|--upload-pack|--exec-path|--git-dir|--work-tree|--output|--ext-diff|--textconv|--no-index|--paginate|--no-sandbox)(?:[= ]|$)/i
const unsafe = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/
function inside(root, file) {
  const r = relative(root, file)
  return !isAbsolute(r) && r !== '..' && !r.startsWith('../') && !r.startsWith('..\\')
}
export function locate(name, cwd) {
  const dirs = [
    ...new Set(
      (process.env.PATH || '').split(delimiter).filter((d) => isAbsolute(d) && !/^[/\\]{2}/.test(d)),
    ),
  ]
  if (name === 'node') dirs.push(dirname(process.execPath))
  for (const dir of dirs) {
    for (const ext of windows ? ['.exe', '.cmd', '.bat'] : ['']) {
      try {
        const file = realpathSync(join(dir, name + ext))
        if (inside(cwd, file) || !statSync(file).isFile()) continue
        accessSync(file, constants.X_OK)
        return file
      } catch {}
    }
  }
  throw new DeskError('这台电脑的 PATH 中找不到 ' + name + '，请检查工具是否安装')
}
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
        !shellFlags.test(x) &&
        !/^-[ce].+/.test(x) &&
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
export async function executeCommand(plan, signal, onProgress = () => {}) {
  signal.throwIfAborted()
  const again = planCommand(plan.cwd, { program: plan.program, args: plan.original })
  guard(again.display === plan.display, '执行程序已改变，请重新确认')
  return new Promise((resolve, reject) => {
    const p = spawn(plan.exe, plan.args, {
      cwd: plan.cwd,
      shell: false,
      windowsHide: true,
      detached: !windows,
      env: commandEnv(),
      windowsVerbatimArguments: windows && basename(plan.exe).toLowerCase() === 'cmd.exe',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let output = '',
      timedOut = false,
      count = 0,
      last = 0
    const stop = () => stopTree(p)
    const timer = setTimeout(
      () => {
        timedOut = true
        stop()
      },
      15 * 60 * 1000,
    )
    signal.addEventListener('abort', stop, { once: true })
    for (const stream of [p.stdout, p.stderr]) {
      stream.setEncoding('utf8')
      stream.on('data', (part) => {
        count += part.length
        output = (output + part).slice(-48000)
        if (!signal.aborted && Date.now() - last > 900) {
          onProgress(count)
          last = Date.now()
        }
      })
    }
    const clean = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', stop)
    }
    p.once('error', () => {
      clean()
      reject(new DeskError('程序启动失败，请检查本机可执行文件和权限'))
    })
    p.once('close', (code) => {
      clean()
      if (signal.aborted) {
        reject(new DeskError('已中断本机程序'))
        return
      }
      resolve({
        code: code ?? -1,
        output:
          (timedOut ? '已达到 15 分钟单条命令时限。\n' : '') +
          (count > output.length ? '[仅显示末尾输出]\n' : '') +
          redactOutput(output, plan.cwd),
      })
    })
  })
}
