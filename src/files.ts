import type { Project, TreeEntry, Proposal, DataFile, Extension } from './types'
import { download } from './data'
import { zipSync } from 'fflate'
import { sensitive as ignored, invalidName } from '../shared/paths.mjs'
export { ignored }
export const canPick = typeof (window as any).showDirectoryPicker === 'function'
export function parts(path: string, root = false) {
  if (path === '' && root) return []
  if (typeof path !== 'string' || path.length > 600) throw Error('相对路径无效')
  const fields = path.split('/')
  if (
    fields.length > 24 ||
    fields.some(
      (x) => !x || x === '.' || x === '..' || x.length > 200 || invalidName.test(x) || ignored.test(x),
    )
  )
    throw Error('请使用项目内的相对路径。系统目录和敏感文件已过滤')
  return fields
}
export async function selectDisk(name?: string): Promise<Project> {
  const root: FileSystemDirectoryHandle = await (window as any).showDirectoryPicker({
    mode: 'readwrite',
    id: 'relaydesk-project',
  })
  let folder = root
  if (name) {
    if (parts(name).length !== 1) throw Error('请输入单个文件夹名')
    folder = await root.getDirectoryHandle(name, { create: true })
  }
  if (ignored.test(folder.name)) throw Error('请选用项目文件夹')
  return { kind: 'disk', name: folder.name, id: crypto.randomUUID(), folder }
}
export async function privateProject(name: string): Promise<Project> {
  if (parts(name).length !== 1) throw Error('请输入单个文件夹名')
  if (!navigator.storage?.getDirectory)
    throw Error('此浏览器没有可用的本地存储，请使用最新版 Chrome 或 Edge')
  const data = await navigator.storage.getDirectory()
  const id = crypto.randomUUID()
  const folder = await data.getDirectoryHandle(id, { create: true })
  return { id, name, kind: 'private', folder }
}
export async function importFolder(files: File[]) {
  if (!files.length) throw Error('未选择文件')
  const name = files[0].webkitRelativePath.split('/')[0]
  if (!name) throw Error('此浏览器未提供文件夹路径')
  const candidates: { segments: string[]; file: File }[] = []
  const dirs = new Set<string>()
  let total = 0
  for (const f of files) {
    const raw = f.webkitRelativePath.split('/')
    if (raw.shift() !== name) throw Error('请一次选择一个文件夹')
    if (raw.some((s) => ignored.test(s))) continue
    const segments = parts(raw.join('/'))
    for (let j = 1; j < segments.length; j++) dirs.add(segments.slice(0, j).join('/'))
    total += f.size
    if (candidates.length + dirs.size >= 1500 || candidates.length >= 1400 || total > 30 * 1024 * 1024)
      throw Error('导入副本限 1400 个文件、1500 个条目和 30 MB。大型项目请用副机工作台')
    candidates.push({ segments, file: f })
  }
  if (!candidates.length) throw Error('未找到可导入的项目文件')
  const project = await privateProject(name)
  try {
    for (const { segments, file } of candidates) {
      const fn = segments.pop()!
      const folder = await walk(project.folder!, segments, true)
      const handle = await folder.getFileHandle(fn, { create: true })
      const stream = await handle.createWritable()
      try {
        await stream.write(file)
        await stream.close()
      } catch (e) {
        await stream.abort().catch(() => {})
        throw e
      }
      if ((await handle.getFile()).size !== file.size) throw Error('导入文件大小不匹配')
    }
  } catch (e) {
    const root = await navigator.storage.getDirectory()
    await root.removeEntry(project.id, { recursive: true }).catch(() => {})
    throw e
  }
  return { project, count: candidates.length, skipped: files.length - candidates.length }
}
export async function canRead(project: Project, ask = false) {
  if (project.kind === 'private' || project.kind === 'native') return true
  const dir = project.folder as any
  if (!dir) return false
  const options = { mode: 'readwrite' }
  if ((await dir.queryPermission(options)) === 'granted') return true
  return ask && (await dir.requestPermission(options)) === 'granted'
}
async function walk(
  root: FileSystemDirectoryHandle,
  segments: string[],
  create = false,
  allowed: () => boolean = () => true,
) {
  let cur = root
  for (const p of segments) {
    if (!allowed()) throw Error('本次写入已取消')
    cur = await cur.getDirectoryHandle(p, { create })
  }
  return cur
}
export async function list(
  root: FileSystemDirectoryHandle,
  path = '',
  limit = 400,
): Promise<TreeEntry[]> {
  const entries: TreeEntry[] = []
  const d = await walk(root, parts(path, true))
  for await (const [name, h] of (d as any).entries()) {
    if (ignored.test(name)) continue
    entries.push({ name, dir: h.kind === 'directory' })
    if (entries.length === limit) break
  }
  return entries.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, 'zh-CN'))
}
export async function fileAt(root: FileSystemDirectoryHandle, path: string) {
  const p = parts(path),
    name = p.pop()!
  return (await (await walk(root, p)).getFileHandle(name)).getFile()
}
export async function read(root: FileSystemDirectoryHandle, path: string, limit = 600000) {
  const f = await fileAt(root, path)
  if (f.size > limit) throw Error('文件超过可读取大小')
  const s = new TextDecoder('utf-8', { fatal: true }).decode(await f.arrayBuffer())
  if (s.includes('\x00')) throw Error('暂不支持二进制文件')
  return s
}
async function previous(root: FileSystemDirectoryHandle, path: string) {
  try {
    return await read(root, path)
  } catch (e) {
    if ((e as Error).name === 'NotFoundError') return null
    throw e
  }
}
export async function prepare(
  root: FileSystemDirectoryHandle,
  tool: string,
  args: any,
): Promise<Proposal> {
  const { path } = args
  parts(path)
  if (tool === 'make_folder') return { folder: true, path, previous: null, next: '' }
  const old = await previous(root, path)
  let next: string
  if (tool === 'write_file') next = args.content
  else if (tool === 'replace_text') {
    if (old === null) throw Error('文件不存在')
    if (
      typeof args.before !== 'string' ||
      !args.before ||
      typeof args.after !== 'string' ||
      old.split(args.before).length !== 2
    )
      throw Error('替换位置未唯一匹配，请先重新读取')
    next = old.replace(args.before, () => args.after)
  } else throw Error('不支持该操作')
  if (typeof next !== 'string' || next.length > 500000 || next.includes('\x00'))
    throw Error('只能写入 50 万字符以内的 UTF-8 文本')
  return { path, previous: old, next, folder: false }
}
export async function commit(
  root: FileSystemDirectoryHandle,
  p: Proposal,
  allowed: () => boolean = () => true,
) {
  const check = () => {
    if (!allowed()) throw Error('本次写入已取消，项目或授权已变更')
  }
  check()
  const segments = parts(p.path)
  if (p.folder) {
    await walk(root, segments, true, allowed)
    return
  }
  if ((await previous(root, p.path)) !== p.previous)
    throw Error('文件已在外部变化，已取消覆盖。请刷新后再试')
  const name = segments.pop()!,
    dir = await walk(root, segments, true, allowed)
  check()
  const h = await dir.getFileHandle(name, { create: true })
  check()
  const stream = await h.createWritable()
  try {
    check()
    await stream.write(p.next)
    check()
    await stream.close()
  } catch (e) {
    await stream.abort().catch(() => {})
    throw e
  }
  if ((await read(root, p.path, 2000000)) !== p.next) throw Error('写入后校验不一致，请检查本机文件')
}
async function scan(root: FileSystemDirectoryHandle, cb: (path: string) => Promise<void>, max = 400) {
  let n = 0,
    limited = false
  async function visit(base: string, depth: number) {
    if (depth > 24) {
      limited = true
      return
    }
    for (const e of await list(root, base, max + 1)) {
      if (n++ >= max) {
        limited = true
        return
      }
      const path = (base ? base + '/' : '') + e.name
      if (e.dir) await visit(path, depth + 1)
      else await cb(path)
    }
  }
  await visit('', 0)
  return limited
}
export async function inspect(root: FileSystemDirectoryHandle, tool: string, a: any) {
  if (tool === 'project_tree') return await list(root, a.path)
  if (tool === 'read_file') {
    const text = await read(root, a.path)
    const offset = Number.isSafeInteger(a.offset) && a.offset >= 0 ? a.offset : 0
    return { offset, length: text.length, text: text.slice(offset, offset + 36000) }
  }
  if (
    tool === 'find_text' &&
    typeof a.query === 'string' &&
    a.query.length > 0 &&
    a.query.length <= 180
  ) {
    const hits: string[] = []
    const limited = await scan(root, async (path) => {
      if (hits.length >= 40) return
      try {
        const data = await read(root, path, 180000)
        for (const [i, s] of data.split('\n').entries()) {
          if (s.toLowerCase().includes(a.query.toLowerCase()))
            hits.push(path + ':' + (i + 1) + ' ' + s.trim().slice(0, 240))
          if (hits.length >= 40) break
        }
      } catch {
        /* Non-text files are skipped. */
      }
    })
    return { hits, limited: limited || hits.length >= 40 }
  }
  throw Error('不支持该工具或搜索词无效')
}
export async function projectZip(project: Project) {
  const root = project.folder!
  const pack: Record<string, Uint8Array> = Object.create(null)
  let bytes = 0
  const limited = await scan(
    root,
    async (path) => {
      const file = await fileAt(root, path)
      bytes += file.size
      if (bytes > 30 * 1024 * 1024) throw Error('项目导出上限为 30 MB')
      pack[path] = new Uint8Array(await file.arrayBuffer())
    },
    1500,
  )
  if (limited) throw Error('超过 1500 项，请改用本机目录')
  if (!Object.keys(pack).length) throw Error('项目里还没有可以导出的文件')
  const buffer = zipSync(pack, { level: 3 })
  download(new Blob([new Uint8Array(buffer)], { type: 'application/zip' }), project.name + '.zip')
}
function toBase64(file: Blob): Promise<string> {
  return new Promise((res, rej) => {
    const r = new FileReader()
    r.onload = () => res(String(r.result))
    r.onerror = () => rej(Error('文件读取失败'))
    r.readAsDataURL(file)
  })
}
async function modelImage(f: File, limit: number) {
  if (f.size <= Math.min(limit, 460000)) return f
  const bitmap = await createImageBitmap(f)
  try {
    if (!bitmap.width || !bitmap.height) throw Error('图片尺寸无效')
    const pixels = bitmap.width * bitmap.height
    const noisy = f.size / pixels > (f.type === 'image/png' ? 1.3 : 0.58)
    // A high-entropy source will not fit a small per-image budget at full
    // resolution. Prefer a single bounded resize over several full encodes.
    let scale = Math.min(
      1,
      1800 / Math.max(bitmap.width, bitmap.height),
      noisy ? Math.sqrt(limit / (pixels * 0.82)) : 1,
    )
    const canvas = document.createElement('canvas')
    for (let i = 0; i < 5; i++) {
      canvas.width = Math.max(1, Math.round(bitmap.width * scale))
      canvas.height = Math.max(1, Math.round(bitmap.height * scale))
      const ctx = canvas.getContext('2d')
      if (!ctx) throw Error('图片处理不可用，请换一张较小的图片')
      ctx.fillStyle = 'white'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      const compressed = await new Promise<Blob | null>((cb) =>
        canvas.toBlob(cb, 'image/webp', i === 0 ? 0.84 : i === 1 ? 0.76 : 0.72),
      )
      if (!compressed) break
      if (compressed.size <= limit) return compressed.size < f.size ? compressed : f
      scale *= Math.min(0.9, Math.sqrt(limit / compressed.size) * 1.03)
    }
    if (f.size > limit) throw Error('图片压缩后仍过大，请分批添加')
    return f
  } finally {
    bitmap.close()
  }
}

// Share the model-input budget between the largest images first. Originals
// remain on this device. Do not pay for a second conversion if everything fits.
export async function fitImages(files: DataFile[]) {
  const images = files.filter((f) => f.kind === 'image').sort((a, b) => a.size - b.size)
  const replacements = new Map<string, DataFile>()
  let budget = 5_500_000
  if (images.reduce((n, x) => n + x.size, 0) <= budget) return replacements
  for (const [i, f] of images.entries()) {
    const allowance = Math.floor(budget / (images.length - i))
    if (f.size <= allowance) {
      budget -= f.size
      continue
    }
    if (!f.source || !f.id) throw Error('请重新选择原始图片')
    const blob = await modelImage(f.source, allowance)
    budget -= blob.size
    replacements.set(f.id, { ...f, data: await toBase64(blob), size: blob.size })
  }
  return replacements
}
export async function attach(f: File, imageLimit = 5 * 1024 * 1024): Promise<DataFile> {
  if (ignored.test(f.name)) throw Error('已过滤敏感文件 ' + f.name)
  if (f.name.length > 180 || /[\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(f.name))
    throw Error('请缩短或更换附件名称')
  if (/\.(?:docx|pptx|xlsx)$/i.test(f.name)) {
    const { officeText } = await import('./office')
    return { name: f.name, kind: 'text', data: await officeText(f), size: f.size }
  }
  if (/^image\/(jpeg|png|webp)$/.test(f.type)) {
    if (f.size > 64 * 1024 * 1024) throw Error('请选择 64 MB 以内的图片')
    const blob = await modelImage(f, imageLimit)
    return { name: f.name, kind: 'image', data: await toBase64(blob), size: blob.size }
  }
  if (f.type === 'application/pdf' || /\.pdf$/i.test(f.name)) {
    if (f.size > 128 * 1024 * 1024) throw Error('PDF 最大 128 MB')
    const pdf = await import('pdfjs-dist')
    pdf.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default
    const task = pdf.getDocument({ data: new Uint8Array(await f.arrayBuffer()), useWorkerFetch: false })
    const d = await task.promise
    try {
      let data = ''
      if (d.numPages > 1200) throw Error('单份 PDF 最多 1200 页')
      for (let i = 1; i <= d.numPages; i++) {
        const p = await d.getPage(i),
          t = await p.getTextContent()
        data += '\n第 ' + i + ' 页\n' + t.items.map((x) => ('str' in x ? x.str : '')).join(' ')
        p.cleanup()
        if (i % 10 === 0) await new Promise((r) => setTimeout(r, 0))
        if (data.length > 16_000_000) throw Error('PDF 正文超过 1600 万字')
      }
      if (!data.replace(/第 \d+ 页|\s/g, '')) throw Error('没有提取到 PDF 文字，请使用页面截图')
      return { name: f.name, kind: 'text', data, size: f.size }
    } finally {
      await task.destroy()
    }
  }
  if (f.size > 64 * 1024 * 1024) throw Error('文本文件最大 64 MB')
  let data
  try {
    data = new TextDecoder('utf-8', { fatal: true }).decode(await f.arrayBuffer())
  } catch {
    throw Error('请上传 UTF-8 文本、代码、PDF、Office 文档或图片')
  }
  if (data.includes('\x00')) throw Error('不支持二进制文件')
  return { name: f.name, kind: 'text', data, size: f.size }
}
export async function loadSkill(f: File): Promise<Extension> {
  if (!/\.md$/i.test(f.name) || f.size > 18000) throw Error('请选择 18 KB 以内的 SKILL.md')
  const raw = await f.text()
  if (!raw.trim()) throw Error('技能文件不能为空')
  const front = raw.match(/^---\r?\n([\s\S]+?)\r?\n---/m)?.[1] || ''
  const name = front.match(/^name:\s*(.+)$/m)?.[1]?.trim() || f.name.replace(/\.md$/i, '')
  const description = front.match(/^description:\s*(.+)$/m)?.[1]?.trim() || '本机导入的指令文件'
  return {
    id: crypto.randomUUID(),
    name: name.slice(0, 80),
    description: description.slice(0, 240),
    enabled: true,
    kind: 'skill',
    instruction: raw,
    local: true,
  }
}
