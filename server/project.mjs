import { join, relative, isAbsolute } from 'node:path'
import { homedir } from 'node:os'
import { MachineDirectory } from './machine-paths.mjs'
import {
  existsSync,
  statSync,
  lstatSync,
  realpathSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
} from 'node:fs'
import { validateFolder, blocked, localEnvironment } from './environment.mjs'
import { invalidName } from '../shared/paths.mjs'
import { guard, DeskError } from './guards.mjs'

export const projectsRoot = () => join(homedir(), 'Relaydesk Projects')
// Local quick-create skips the shell folder picker and network locations.
export function localProjectBase() {
  const dir = projectsRoot()
  try {
    mkdirSync(dir, { mode: 0o700 })
  } catch (e) {
    if (e.code !== 'EEXIST') throw new DeskError('无法在用户目录创建项目，请指定其他本机目录')
  }
  guard(!lstatSync(dir).isSymbolicLink() && statSync(dir).isDirectory(), '默认位置不是可用的本机文件夹')
  const base = validateFolder(dir)
  guard(!relative(realpathSync(homedir()), join(base, '..')), '默认项目位置已变更')
  return base
}

export function computerScratch() {
  const base = localProjectBase()
  const dir = join(base, '本机任务')
  if (!existsSync(dir)) mkdirSync(dir, { mode: 0o700 })
  guard(
    !lstatSync(dir).isSymbolicLink() && relative(dir, realpathSync.native(dir)) === '',
    '默认工作位置已更换',
  )
  return validateFolder(dir)
}

const projectTools = [
  ['package.json', 'Node.js', ['node']],
  ['pnpm-lock.yaml', 'pnpm', ['pnpm']],
  ['bun.lock', 'Bun', ['bun']],
  ['yarn.lock', 'Yarn', ['yarn']],
  ['pyproject.toml', 'Python', ['python', 'python3']],
  ['requirements.txt', 'Python', ['python', 'python3']],
  ['Cargo.toml', 'Rust', ['cargo']],
  ['go.mod', 'Go', ['go']],
  ['pom.xml', 'Java', ['java']],
  ['gradlew', 'Gradle', ['java']],
  ['CMakeLists.txt', 'CMake', ['cmake']],
  ['Dockerfile', 'Docker', ['docker']],
  ['compose.yaml', 'Docker', ['docker']],
  ['.git', 'Git', ['git']],
  ['Gemfile', 'Ruby', ['ruby']],
  ['composer.json', 'PHP', ['php']],
  ['pubspec.yaml', 'Dart / Flutter', ['dart', 'flutter']],
]
export function projectMarkers(root) {
  return projectTools.map(([marker]) => marker).filter((name) => existsSync(join(root, name)))
}
export function describeProject(root, selected = projectMarkers(root)) {
  const env = localEnvironment(root)
  const detected = new Map()
  for (const [marker, name, alternatives] of projectTools) {
    if (!selected.includes(marker)) continue
    const tool = alternatives.find((x) => env.tools.includes(x))
    detected.set(name, { name, marker, tool: tool || '', hint: alternatives.join(' / ') })
  }
  return { ...env, project: [...detected.values()] }
}

// Authenticated local UI only. The network protocol never routes to this helper.
// No edits, shell, arbitrary flag selection or recursive overwrite are exposed.
export function createEntry(root, item) {
  const cwd = root instanceof MachineDirectory ? root.check() : validateFolder(root)
  const { path, folder, content } = item
  guard(
    typeof path === 'string' && path.length <= 600 && typeof folder === 'boolean',
    '请确认项目相对路径',
  )
  const parts = path.split('/')
  guard(
    parts.length <= 24 &&
      parts.every(
        (s) =>
          s &&
          s.length <= 200 &&
          s !== '.' &&
          s !== '..' &&
          !blocked.test(s) &&
          !invalidName.test(s) &&
          !/[\\:\x00-\x1f*?"<>|]|[ .]$/.test(s) &&
          !/^(?:con|nul|prn|aux|com\d|lpt\d)(?:\.|$)/i.test(s),
      ),
    '不能创建此路径或敏感文件',
  )
  guard(
    folder ||
      (typeof content === 'string' && !content.includes('\x00') && Buffer.byteLength(content) <= 500000),
    '仅支持 500 KB 内的文本',
  )
  if (root instanceof MachineDirectory) root.child(path, true, true)
  let at = cwd
  const end = parts.pop()
  for (const name of parts) {
    const f = join(at, name)
    if (!existsSync(f)) mkdirSync(f, { mode: 0o700 })
    guard(!lstatSync(f).isSymbolicLink() && statSync(f).isDirectory(), '不能通过链接或文件建立子目录')
    const next = realpathSync(f),
      rel = relative(cwd, next)
    guard(
      rel &&
        !isAbsolute(rel) &&
        !rel.startsWith('..') &&
        !rel.split(/[\\/]/).some((x) => blocked.test(x)),
      '目录不在项目内',
    )
    at = next
  }
  const file = join(at, end)
  try {
    if (folder) {
      mkdirSync(file, { mode: 0o700 })
      guard(lstatSync(file).isDirectory(), '目录创建失败')
    } else {
      writeFileSync(file, content, { flag: 'wx', mode: 0o600, encoding: 'utf8' })
      guard(readFileSync(file, 'utf8') === content, '写入后校验失败')
    }
  } catch (e) {
    if (e.code === 'EEXIST') throw new DeskError('同名文件或目录已存在，未覆盖')
    throw e
  }
  return path
}
