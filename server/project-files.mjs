// Only the authenticated local UI can open a project file externally.
// Model-proposed paths must pass the same checks as the file browser.
import { spawn, execFile } from 'node:child_process'
import { watch, openSync, readFileSync, closeSync, fstatSync, constants } from 'node:fs'
import { dirname, join, extname } from 'node:path'
import { safePath, safeComponent } from './workspace.mjs'
import { psBinary } from './environment.mjs'
import { commandEnv } from './commands.mjs'
import { guard, DeskError } from './guards.mjs'

const documentTypes = new Set(
  '.png .jpg .jpeg .gif .webp .bmp .pdf .docx .xlsx .pptx .odt .ods .odp .rtf .txt .mp4 .wav .mp3 .mov .m4a .webm'.split(
    ' ',
  ),
)
const media = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
}
const code =
  /^\.(?:m?[jt]sx?|cjs|[ch](?:pp)?|py|css|html?|xml|md|json|ya?ml|java|rs|go|sql|toml|log|csv|vue|svg|cs|php|sh|rb|kt|ini|dart|swift|ipynb|tex|scss|sass|less)$/i
export function projectItem(cwd, path) {
  const { target, info } = safePath(cwd, path)
  guard(info.isDirectory() || (info.isFile() && info.nlink === 1), '仅允许本机常规文件和文件夹')
  return { target, info }
}

export function previewItem(cwd, path) {
  const { target, info } = projectItem(cwd, path)
  const ext = extname(target).toLowerCase()
  const mime = media[ext]
  const base = {
    type: 'preview',
    path,
    size: info.size,
    scope: cwd,
    canOpen: documentTypes.has(ext) || code.test(ext) || info.isDirectory(),
  }
  if (info.isDirectory()) return { ...base, folder: true, text: '本机项目文件夹' }
  if (info.size > (mime ? 5 * 1024 * 1024 : 1500000))
    return { ...base, text: '文件较大，可在本机直接打开或定位到文件夹。' }
  const fd = openSync(target, constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
  try {
    const now = fstatSync(fd)
    guard(
      now.isFile() &&
        now.size === info.size &&
        now.ino === info.ino &&
        now.dev === info.dev &&
        now.nlink === 1,
      '文件已发生变更',
    )
    const content = readFileSync(fd)
    guard(content.length === now.size, '文件正在写入，请稍后再试')
    if (mime) return { ...base, mime, encoded: content.toString('base64'), text: '' }
    if (!content.includes(0))
      try {
        return { ...base, text: new TextDecoder('utf8', { fatal: true }).decode(content) }
      } catch {}
    return { ...base, text: '二进制文件，可在本机定位查看。' }
  } finally {
    closeSync(fd)
  }
}

export function launchPlan(cwd, path, action) {
  guard(action === 'open' || action === 'reveal', '无效的本机文件操作')
  const { target, info } = projectItem(cwd, path)
  if (action === 'reveal' || info.isDirectory())
    return { kind: 'folder', file: info.isDirectory() ? target : dirname(target) }
  const ext = extname(target).toLowerCase()
  guard(documentTypes.has(ext) || code.test(ext), '此文件类型只能定位，不直接运行')
  return { kind: code.test(ext) ? 'editor' : 'document', file: target }
}
export function openItem(cwd, path, action) {
  const plan = launchPlan(cwd, path, action)
  const win = process.platform === 'win32'
  const env = commandEnv()
  if (win && plan.kind === 'document') {
    // Windows handles only the fixed "open" verb for allowlisted data types.
    // Do not interpolate paths into a command or invoke scripts via association.
    const script =
      "$ErrorActionPreference='Stop'; $s=[Diagnostics.ProcessStartInfo]::new();$s.FileName=$env:RELAYDESK_DOCUMENT;$s.UseShellExecute=$true;$s.Verb='open';$null=[Diagnostics.Process]::Start($s)"
    return new Promise((resolve, reject) => {
      execFile(
        psBinary(),
        ['-NoProfile', '-NonInteractive', '-Command', script],
        {
          windowsHide: true,
          timeout: 12000,
          cwd: join(process.env.SystemRoot, 'System32'),
          env: {
            ...env,
            RELAYDESK_DOCUMENT: plan.file,
            PSModulePath: join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/Modules'),
          },
        },
        (e) => (e ? reject(new DeskError('请检查本机是否安装了可打开该文件的应用')) : resolve()),
      )
    })
  }
  if (!win && plan.kind === 'editor') throw new DeskError('请使用内置文本预览或打开所在文件夹')
  const file = win
    ? join(process.env.SystemRoot, plan.kind === 'folder' ? 'explorer.exe' : 'System32/notepad.exe')
    : process.platform === 'darwin'
      ? '/usr/bin/open'
      : '/usr/bin/xdg-open'
  return new Promise((resolve, reject) => {
    const child = spawn(file, [plan.file], {
      shell: false,
      env,
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
      cwd: win ? join(process.env.SystemRoot, 'System32') : '/',
    })
    child.on('error', () => reject(new DeskError('无法打开文件，请检查本机应用和权限')))
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
  })
}

// Watch only while a user-authorized command runs. The list stays local and
// can include files changed by another process at the same time.
export function trackOutputs(cwd, nested = true) {
  const paths = new Set()
  let watcher
  try {
    watcher = watch(
      cwd,
      {
        recursive: nested && (process.platform === 'win32' || process.platform === 'darwin'),
        persistent: false,
      },
      (_, p) => {
        if (!p || paths.size >= 100 || p.length > 600) return
        const parts = p.split(/[\\/]/)
        if (parts.every(safeComponent)) paths.add(parts.join('/'))
      },
    )
    watcher.on('error', () => watcher.close())
  } catch {}
  return () => {
    watcher?.close()
    const items = []
    for (const path of paths) {
      if (items.length >= 16) break
      try {
        const { info } = projectItem(cwd, path)
        if (info.isFile()) items.push(path)
      } catch {}
    }
    return items
  }
}
