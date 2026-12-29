import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { realpathSync, existsSync } from 'node:fs'
import { resolve, join, relative, isAbsolute } from 'node:path'
import { guard, DeskError, sha } from './guards.mjs'
import { commandEnv, locate } from './commands.mjs'
import { blocked, validateFolder } from './environment.mjs'
const execute = promisify(execFile)
const flags = [
  '--no-pager',
  '--no-optional-locks',
  '--literal-pathspecs',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.untrackedCache=false',
  '-c',
  'color.ui=false',
]
async function git(cwd, args) {
  const env = { ...commandEnv(), GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' }
  const file = locate('git', cwd)
  guard(process.platform !== 'win32' || /\.exe$/i.test(file), '请安装 Git for Windows')
  try {
    const { stdout } = await execute(file, [...flags, ...args], {
      cwd,
      env,
      timeout: 6000,
      windowsHide: true,
      encoding: 'utf8',
      maxBuffer: 1500000,
    })
    return stdout
  } catch (e) {
    throw new DeskError(
      e.code === 'ENOENT'
        ? '本机未找到 Git'
        : e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
          ? '变更过大，请在本机 Git 中查看'
          : '无法读取 Git 状态，请检查项目权限',
    )
  }
}
function allowed(path) {
  return (
    typeof path === 'string' &&
    path.length > 0 &&
    path.length < 900 &&
    !path.includes('\x00') &&
    !isAbsolute(path) &&
    !path.split(/[\\/]/).some((x) => !x || x === '..' || x === '.' || blocked.test(x))
  )
}
export async function status(cwd) {
  validateFolder(cwd)
  if (!existsSync(join(cwd, '.git'))) return { repo: false, branch: '', changes: [] }
  const root = realpathSync((await git(cwd, ['rev-parse', '--show-toplevel'])).trim())
  guard(!relative(cwd, root), '请打开仓库根目录')
  const parts = (
    await git(cwd, [
      'status',
      '--porcelain=v1',
      '--branch',
      '--ignore-submodules=all',
      '--untracked-files=normal',
      '-z',
    ])
  ).split('\x00')
  const branch = parts
    .shift()
    .replace(/^## (?:No commits yet on |Initial commit on )?/, '')
    .split('...')[0]
  const changes = []
  let hidden = 0
  for (let i = 0; i < parts.length; i++) {
    if (!parts[i]) continue
    const state = parts[i].slice(0, 2),
      path = parts[i].slice(3)
    if (/[RC]/.test(state)) i++
    const isDir = path.endsWith('/')
    if (!allowed(isDir ? path.slice(0, -1) : path) || changes.length >= 250) {
      hidden++
      continue
    }
    changes.push({ path, state: state.trim(), isDir })
  }
  return { repo: true, branch, changes, hidden }
}
export async function gitDiff(cwd, file) {
  guard(allowed(file), '变更路径无效')
  const current = await status(cwd)
  const entry = current.changes.find((x) => x.path === file && !x.isDir)
  guard(entry, '文件变更已失效，请刷新')
  if (entry.state === '??') return '此文件尚未被 Git 跟踪，请在文件列表中预览。'
  const args = [
    'diff',
    '--no-ext-diff',
    '--no-textconv',
    '--no-color',
    '--no-renames',
    '--ignore-submodules=all',
  ]
  const staged = await git(cwd, [...args, '--cached', '--', file])
  const work = await git(cwd, [...args, '--', file])
  const text = (staged ? '已暂存\n' + staged : '') + (work ? '\n工作区\n' + work : '')
  return text.length > 240000
    ? text.slice(0, 240000) + '\n…仅显示前 240,000 个字符'
    : text || '没有可预览的文本差异'
}

// Local review for a Git change. Only run the known Git on PATH before the
// user confirms. Do not invoke an arbitrary executable supplied by the turn.
const gitChanges = new Set([
  'add',
  'rm',
  'mv',
  'commit',
  'push',
  'pull',
  'fetch',
  'switch',
  'branch',
  'checkout',
  'merge',
  'reset',
  'restore',
  'rebase',
  'revert',
  'cherry-pick',
  'clean',
  'tag',
  'stash',
  'apply',
  'am',
])
export async function reviewGit(plan, signal) {
  if (!/^git(?:\.exe)?$/i.test(plan.program) || !gitChanges.has(plan.args[0])) return
  if (!existsSync(join(plan.cwd, '.git')) || plan.exe !== locate('git', plan.cwd)) return
  const read = async () => {
    signal.throwIfAborted()
    const state = await status(plan.cwd)
    const entries = await git(plan.cwd, [
      'status',
      '--porcelain=v2',
      '--branch',
      '--ignore-submodules=all',
      '--untracked-files=normal',
      '-z',
    ])
    signal.throwIfAborted()
    const oid = entries.match(/(?:^|\0)# branch\.oid ([a-f0-9]{40,64})\0/)?.[1]
    return { state, oid, version: sha(entries) }
  }
  const before = await read()
  const { state, oid } = before
  const shown = state.changes.slice(0, 12)
  const more = state.changes.length - shown.length + state.hidden
  const summary = (val) =>
    val.state.branch +
    ' · ' +
    (val.oid?.slice(0, 12) || '尚无提交') +
    ' · ' +
    val.state.changes.length +
    ' 项可见变更'
  const preview = [
    '当前分支 ' + summary(before),
    ...shown.map((x) => x.state + ' ' + JSON.stringify(x.path)),
    ...(more ? ['另有 ' + more + ' 项未展示'] : []),
  ].join('\n')
  return {
    preview,
    async run(execute) {
      const current = await read()
      guard(current.version === before.version, '分支、暂存区或工作区状态已变化，请先重新检查')
      const result = await execute()
      if (result.state === 'running' || result.state === 'starting')
        return { ...result, gitCheck: 'still_running' }
      signal.throwIfAborted()
      let after
      try {
        after = await read()
      } catch {
        signal.throwIfAborted()
        return {
          ...result,
          gitCheck: 'unavailable',
          note: '本次命令已执行，未能读回仓库状态。请先核对，不要自动重试。',
        }
      }
      return {
        ...result,
        gitCheck: {
          before: summary(before),
          after: summary(after),
          localHeadChanged: oid !== after.oid,
          remoteVerified: false,
        },
      }
    },
  }
}
