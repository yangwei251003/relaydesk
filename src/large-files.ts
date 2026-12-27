import type { DataFile } from './types'

// Only the files attached to the current turn are addressable. No paths,
// URLs or arbitrary reads of the attachment database are accepted.
export function describeFiles(files: DataFile[], supportChunks: boolean) {
  let remaining = 125000
  const content = new Map<string, DataFile>()
  const outbound = files.map((f, index) => {
    if (f.kind === 'image') return { name: f.name, kind: f.kind, data: f.data }
    const budget = Math.max(2000, Math.floor(remaining / Math.max(1, files.length - index)))
    const size = f.data.length
    if (size <= budget || !supportChunks) {
      if (size > 130000) throw Error('大文档按需读取需要连接新版主机并在副机使用')
      remaining -= size
      return { name: f.name, kind: f.kind, data: f.data }
    }
    const key = 'file-' + (index + 1)
    content.set(key, f)
    const data = f.data.slice(0, Math.min(5500, budget))
    remaining -= data.length
    return { name: f.name, kind: f.kind, data, key, length: size }
  })
  if (new Blob([JSON.stringify(outbound)]).size > 8_700_000)
    throw Error('本轮图片内容仍过大，请减少图片数量后再试')
  return { content, outbound }
}

export function attachmentChunk(files: Map<string, DataFile>, args: Record<string, unknown>) {
  const { key, offset, query } = args
  const file = typeof key === 'string' ? files.get(key) : undefined
  if (
    !file ||
    file.kind !== 'text' ||
    typeof offset !== 'number' ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset > file.data.length ||
    typeof query !== 'string' ||
    query.length > 400 ||
    Object.keys(args).length !== 3
  )
    throw Error('附件或读取范围无效，请使用本轮文件编号')
  const found = query ? file.data.indexOf(query, offset) : offset
  if (found < 0) return { key, length: file.data.length, match: null, nextOffset: null }
  const start = query ? Math.max(0, found - 600) : found
  // Preserve JSON structure even when a file contains many control characters.
  let end = Math.min(file.data.length, start + 32000)
  let body = file.data.slice(start, end)
  while (JSON.stringify(body).length > 80000) {
    end = start + Math.floor((end - start) / 2)
    body = file.data.slice(start, end)
  }
  return {
    key,
    offset: start,
    length: file.data.length,
    match: query ? found : undefined,
    nextOffset: end < file.data.length ? end : null,
    text: body,
  }
}
