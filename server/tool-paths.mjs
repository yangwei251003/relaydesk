// Discovery and launch deliberately share both candidate order and eligibility.
// Resolve PATH outside a project. The bundled runtime is trusted by identity,
// even if the user opens the parent directory of the portable application.
import { constants, accessSync, realpathSync, statSync } from 'node:fs'
import { access, realpath, stat } from 'node:fs/promises'
import { delimiter, isAbsolute, join, relative } from 'node:path'
import { DeskError, guard } from './guards.mjs'

const win = process.platform === 'win32'
export const developerTools = [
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
  'g++',
  'clang',
  'clang++',
  'make',
  'git',
  'deno',
  'gradle',
  'mvn',
  'tsc',
  'pytest',
  'ninja',
  'arm-none-eabi-gcc',
  'arm-none-eabi-g++',
  'arm-none-eabi-size',
  'arm-none-eabi-objcopy',
  'armclang',
  'armcc',
  'ffmpeg',
  'ffprobe',
]
export const detectedTools = [
  ...developerTools,
  'docker',
  'pwsh',
  ...(win ? ['powershell', 'wsl', 'code', 'UV4', 'STM32CubeIDE', 'STM32_Programmer_CLI'] : ['bash']),
]
export function inside(root, file) {
  const r = relative(root, file)
  return !isAbsolute(r) && r !== '..' && !r.startsWith('../') && !r.startsWith('..\\')
}
const runtime = realpathSync.native(process.execPath)
const fromProject = (name, cwd, file) =>
  !!cwd && inside(cwd, file) && !(name === 'node' && file === runtime)
export function* candidates(name) {
  guard(typeof name === 'string' && /^[\w+.-]{1,80}$/.test(name) && !name.startsWith('.'), '程序名无效')
  const dirs = new Set(
    (process.env.PATH || '')
      .split(delimiter)
      .map((d) => d.replace(/^"(.*)"$/, '$1'))
      .filter(
        (d) =>
          isAbsolute(d) &&
          !/^[/\\]{2}/.test(d) &&
          !(win && /[\\/]Microsoft[\\/]WindowsApps[\\/]?$/i.test(d)),
      ),
  )
  for (const dir of dirs)
    for (const ext of win ? ['.exe', '.cmd', '.bat'] : ['']) yield join(dir, name + ext)
  if (name === 'node') yield runtime
  if (win && name === 'powershell')
    yield join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
}
export function locate(name, cwd) {
  for (const raw of candidates(name)) {
    try {
      const file = realpathSync.native(raw)
      if (fromProject(name, cwd, file) || !statSync(file).isFile()) continue
      accessSync(file, constants.X_OK)
      return file
    } catch {}
  }
  throw new DeskError('未在可用 PATH 中找到 ' + name + '，请检查安装位置或选择程序文件')
}
export function source(name, file) {
  return name === 'node' && file === runtime ? '工作台运行时' : 'PATH'
}
export async function discoverTools() {
  const matches = new Map()
  let index = 0
  async function worker() {
    while (index < detectedTools.length) {
      const name = detectedTools[index++]
      for (const raw of candidates(name)) {
        try {
          const file = await realpath(raw)
          if (!(await stat(file)).isFile()) continue
          await access(file, constants.X_OK)
          matches.set(name, file)
          break
        } catch {}
      }
    }
  }
  await Promise.all(Array.from({ length: 6 }, worker))
  return matches
}
export function toolsFor(matches, cwd) {
  return detectedTools.filter(
    (name) => matches.has(name) && (!fromProject(name, cwd, matches.get(name)) || name === 'node'),
  )
}
