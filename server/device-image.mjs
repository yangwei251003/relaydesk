// Only the loopback desktop UI can request a local save. The remote task
// transport has no access to this channel or to the current project handle.
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { validateFolder } from './environment.mjs'
import { guard, safeMessage } from './guards.mjs'

const cap = 32 * 1024 * 1024
export class ImageWriter {
  constructor(session) {
    this.session = session
  }
  cancel() {
    clearTimeout(this.timer)
    this.active = undefined
  }
  async part(m) {
    const s = this.session
    const { id, part, total, name, scope, data, auto } = m
    guard(typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id))
    const reply = (error) => s.emit({ type: 'imageSaved', id, error })
    if (this.active && this.active.id !== id) return reply('请等待上一张图片保存完成')
    if (this.active?.writing) return
    try {
      guard(
        typeof name === 'string' &&
          /^ImageGen-\d{4}-\d{2}-\d{2}-[0-9a-f]{8}-[0-9a-f]\.png$/.test(name) &&
          typeof auto === 'boolean' &&
          typeof scope === 'string' &&
          Number.isInteger(part) &&
          Number.isInteger(total) &&
          total >= 1 &&
          total <= 43 &&
          part >= 0 &&
          part < total &&
          typeof data === 'string' &&
          data.length > 0 &&
          data.length <= 1048576 &&
          data.length % 4 === 0 &&
          (part === total - 1 || data.length === 1048576),
        '无效的图片分段',
      )
      if (!this.active && part === 0) this.active = { id, total, name, scope, auto, parts: [], size: 0 }
      const a = this.active
      guard(
        a &&
          a.parts.length === part &&
          a.name === name &&
          a.total === total &&
          a.scope === scope &&
          a.auto === auto,
        '保存请求与原图不匹配',
      )
      const allowed = () =>
        this.active === a &&
        s.alive &&
        (s.owner || s.linked) &&
        !s.choosing &&
        s.cwd === scope &&
        (!auto || (!s.owner && s.trusted === scope && s.queued?.image && s.queued.active))
      guard(allowed(), '项目或授权已更改')
      clearTimeout(this.timer)
      const bytes = Buffer.from(data, 'base64')
      a.size += bytes.length
      guard(
        a.size <= cap &&
          bytes.toString('base64') === data &&
          (part === total - 1 || bytes.length === 786432),
        '无效的图片数据',
      )
      a.parts.push(bytes)
      if (part + 1 !== total) {
        this.timer = setTimeout(() => {
          if (this.active === a) this.cancel()
        }, 24000)
        this.timer.unref?.()
        return
      }
      a.writing = true
      const png = Buffer.concat(a.parts)
      a.parts = []
      guard(
        png.length >= 45 &&
          png.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' &&
          png.subarray(12, 16).toString() === 'IHDR' &&
          png.readUInt32BE(16) * png.readUInt32BE(20) <= 32000000 &&
          png.subarray(-8, -4).toString() === 'IEND',
        '没有收到完整的 PNG 图片',
      )
      const path = join(scope, name)
      guard(validateFolder(scope) === scope && allowed(), '请重新打开项目')
      await writeFile(path, png, { flag: 'wx', mode: 0o600 })
      guard(
        validateFolder(scope) === scope && allowed() && (await readFile(path)).equals(png),
        '项目保存未能核实，请查看文件夹',
      )
      reply()
    } catch (e) {
      reply(e.code === 'EEXIST' ? '已有同名图片，未覆盖' : safeMessage(e))
    }
    if (this.active?.id === id) this.cancel()
  }
}
