import { attach } from './files'

// The browser already has PDF.js, OOXML parsing and image decoding. Keep the
// original bytes on this device and return only the requested part to the turn.
export async function localDocument(a: {
  name: string
  encoded: string
  mime: string
  offset: number
  page: number
}) {
  const bytes = Uint8Array.from(atob(a.encoded), (x) => x.charCodeAt(0))
  let file = new File([bytes], a.name, { type: a.mime })
  let pages: number | undefined
  if (a.page) {
    const pdf = await import('pdfjs-dist')
    pdf.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default
    const task = pdf.getDocument({ data: bytes, useWorkerFetch: false })
    try {
      const doc = await task.promise
      pages = doc.numPages
      if (a.page < 1 || a.page > doc.numPages) throw Error('页码不在文件内，共 ' + pages + ' 页')
      const page = await doc.getPage(a.page)
      const size = page.getViewport({ scale: 1 })
      const viewport = page.getViewport({ scale: Math.min(2, 1800 / Math.max(size.width, size.height)) })
      const canvas = document.createElement('canvas')
      canvas.width = Math.ceil(viewport.width)
      canvas.height = Math.ceil(viewport.height)
      await page.render({ canvas, viewport }).promise
      const image = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
      if (!image) throw Error('PDF 页面渲染失败')
      file = new File([image], 'page-' + a.page + '.png', { type: 'image/png' })
      page.cleanup()
    } finally {
      await task.destroy()
    }
  }
  const result = await attach(file, 2_000_000)
  if (result.kind === 'image') {
    return {
      text: JSON.stringify({ name: a.name, kind: 'image', page: a.page || undefined, pages }),
      image: result.data,
    }
  }
  const offset = a.offset
  if (offset > result.data.length) throw Error('读取位置超过文档长度')
  return {
    text: JSON.stringify({
      name: a.name,
      kind: 'extractedText',
      length: result.data.length,
      content: result.data.slice(offset, offset + 40000),
      nextOffset: offset + 40000 < result.data.length ? offset + 40000 : null,
    }),
  }
}
