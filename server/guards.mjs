import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

export class DeskError extends Error {}
export function guard(ok, message = '请求格式不正确') {
  if (!ok) throw new DeskError(message)
}
export const sha = (v) => createHash('sha256').update(v).digest('hex')
export const secret = (n = 32) => randomBytes(n).toString('base64url')
export const same = (a, b) =>
  typeof a === 'string' &&
  typeof b === 'string' &&
  a.length <= 512 &&
  b.length <= 512 &&
  timingSafeEqual(Buffer.from(sha(a), 'hex'), Buffer.from(sha(b), 'hex'))
export const safeMessage = (e) => (e instanceof DeskError ? e.message : '操作未完成，请检查连接后再试')
export function cleanName(s) {
  guard(
    typeof s === 'string' && /^[\p{L}\p{M}\p{N} ·_.()（）-]{1,36}$/u.test(s.trim()),
    '设备名限 1–36 个字，请使用字母、汉字、数字或短横线',
  )
  return s.trim()
}
export class Limiter {
  buckets = new Map()
  allow(k, max, interval, now = Date.now()) {
    const b = this.buckets.get(k)
    if (b && b.until > now) return ++b.count <= max
    if (this.buckets.size >= 4000) {
      for (const [key, value] of this.buckets) if (value.until <= now) this.buckets.delete(key)
      if (this.buckets.size >= 4000) return false
    }
    this.buckets.set(k, { count: 1, until: now + interval })
    return true
  }
}
