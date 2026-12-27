import type { Wire } from './types'
import { retain, getSource } from './attachments'

export type Generated = {
  id: string
  name: string
  width: number
  height: number
  size: number
  temporary?: boolean
  path?: string
}
const temporary = new Map<string, { file: File; chat: string }>()
export async function generatedFile(id: string) {
  return temporary.get(id)?.file || (await getSource(id))
}
export function forgetGenerated(chat?: string) {
  for (const [key, x] of temporary) if (!chat || x.chat === chat) temporary.delete(key)
}
export class ImageReceiver {
  private chunks: Uint8Array<ArrayBuffer>[] = []
  private total = 0
  private size = 0
  private closed = false
  constructor(
    readonly chat: string,
    readonly keep: boolean,
  ) {}
  cancel() {
    this.closed = true
    this.chunks = []
  }
  async accept(m: Wire): Promise<Generated | undefined> {
    if (
      this.closed ||
      !Number.isInteger(m.part) ||
      !Number.isInteger(m.total) ||
      m.part !== this.chunks.length ||
      m.total < 1 ||
      m.total > 43 ||
      m.part >= m.total ||
      (this.total && this.total !== m.total) ||
      typeof m.data !== 'string' ||
      !m.data.length ||
      m.data.length > 1048576 ||
      m.data.length % 4 ||
      (m.part < m.total - 1 && m.data.length !== 1048576)
    )
      throw Error('图片分段不完整，请检查连接')
    this.total = m.total
    const data = atob(m.data)
    const bytes = new Uint8Array(data.length)
    for (let i = 0; i < bytes.length; i++) bytes[i] = data.charCodeAt(i)
    this.size += bytes.length
    if (this.size > 32 * 1024 * 1024) throw Error('图片超过 32 MB，未保存')
    this.chunks.push(bytes)
    if (this.chunks.length < this.total) return
    this.closed = true
    const id = crypto.randomUUID()
    const name = 'ImageGen-' + new Date().toISOString().slice(0, 10) + '-' + id.slice(0, 10) + '.png'
    const file = new File(this.chunks, name, { type: 'image/png' })
    const first = new DataView(this.chunks[0].buffer as ArrayBuffer)
    this.chunks = []
    if (
      first.byteLength < 32 ||
      first.getUint32(0) !== 0x89504e47 ||
      first.getUint32(4) !== 0x0d0a1a0a ||
      first.getUint32(16) * first.getUint32(20) > 32000000
    )
      throw Error('主机没有返回有效 PNG')
    const decoded = await createImageBitmap(file)
    const info: Generated = { id, name, width: decoded.width, height: decoded.height, size: file.size }
    decoded.close()
    if (this.keep) {
      try {
        await retain(this.chat, [{ name, id, source: file, kind: 'image', size: file.size, data: '' }])
        return info
      } catch {
        /* Preserve the image in memory for a manual download. */
      }
    }
    info.temporary = true
    while (temporary.size >= 12) temporary.delete(temporary.keys().next().value!)
    temporary.set(id, { file, chat: this.chat })
    return info
  }
}
export async function savePng(root: FileSystemDirectoryHandle, img: Generated, allowed: () => boolean) {
  if (!/^ImageGen-[\d-]+-[a-f0-9-]+\.png$/.test(img.name)) throw Error('文件名无效')
  const file = await generatedFile(img.id)
  if (file.type !== 'image/png' || file.name !== img.name) throw Error('原始图片不可用')
  try {
    await root.getFileHandle(img.name)
    throw Error('已有同名文件，未覆盖')
  } catch (e) {
    if ((e as Error).name !== 'NotFoundError') throw e
  }
  if (!allowed()) throw Error('当前项目或授权已更改')
  const handle = await root.getFileHandle(img.name, { create: true })
  const stream = await handle.createWritable()
  try {
    if (!allowed() || (await handle.getFile()).size !== 0) throw Error('当前项目或文件已更改')
    await stream.write(file)
    if (!allowed()) throw Error('已停止写入')
    await stream.close()
  } catch (e) {
    await stream.abort().catch(() => {})
    throw e
  }
  if ((await handle.getFile()).size !== file.size) throw Error('项目中的图片大小不匹配')
}
