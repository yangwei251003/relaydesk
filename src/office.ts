import { unzipSync } from 'fflate'

// Extract plain text only. No macros, embedded objects, external links,
// automatic formula evaluation or upload of the Office container.
function parse(bytes: Uint8Array) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw Error('无法读取带有额外实体声明的文档')
  const doc = new DOMParser().parseFromString(text, 'application/xml')
  if (doc.querySelector('parsererror')) throw Error('Office 文档格式有误')
  return doc
}
const elements = (node: Document | Element, name: string) =>
  Array.from(node.getElementsByTagNameNS('*', name))
const runs = (node: Element) =>
  elements(node, 't')
    .map((x) => x.textContent || '')
    .join('')
const limit = 8_000_000
export async function officeText(file: File) {
  if (file.size > 128 * 1024 * 1024) throw Error('Office 文件最大 128 MB')
  const format = file.name.toLowerCase().split('.').pop()
  const match =
    format === 'docx'
      ? /^word\/document\.xml$/
      : format === 'pptx'
        ? /^ppt\/slides\/slide\d+\.xml$/
        : /^xl\/(?:sharedStrings|worksheets\/sheet\d+)\.xml$/
  let count = 0,
    bytes = 0
  const files = unzipSync(new Uint8Array(await file.arrayBuffer()), {
    filter: (entry) => {
      if (!match.test(entry.name)) return false
      bytes += entry.originalSize
      if (++count > 800 || entry.originalSize > 24_000_000 || bytes > 64_000_000)
        throw Error('文档展开后过大，请拆分文件')
      return true
    },
  })
  let data = ''
  function append(line: string) {
    data += line + '\n'
    if (data.length > limit) throw Error('文档文字超过 800 万字，请拆分文件')
  }
  const shared = files['xl/sharedStrings.xml']
    ? elements(parse(files['xl/sharedStrings.xml']), 'si').map(runs)
    : []
  const paths = Object.keys(files)
    .filter((x) => x !== 'xl/sharedStrings.xml')
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
  for (const path of paths) {
    const doc = parse(files[path])
    if (format === 'xlsx') {
      append('工作表 ' + path.match(/\d+/)?.[0])
      for (const row of elements(doc, 'row')) {
        const values = []
        let length = 0
        for (const c of elements(row, 'c')) {
          const type = c.getAttribute('t')
          const stored = elements(c, 'v')[0]?.textContent || ''
          const value =
            type === 's' ? shared[Number(stored)] || '' : type === 'inlineStr' ? runs(c) : stored
          if (!value) continue
          length += value.length
          if (length > limit) throw Error('表格内容过多，请拆分文件')
          values.push((c.getAttribute('r') || '') + ' ' + value)
        }
        if (values.length) append(values.join('\t'))
      }
    } else {
      if (format === 'pptx') append('幻灯片 ' + path.match(/\d+/)?.[0])
      for (const p of elements(doc, 'p')) {
        const value = runs(p)
        if (value.trim()) append(value)
      }
    }
  }
  if (!data.trim() || !data.replace(/^(工作表|幻灯片) \d+$/gm, '').trim())
    throw Error('未提取到正文，如需识别图片请添加截图')
  return data.trim()
}
