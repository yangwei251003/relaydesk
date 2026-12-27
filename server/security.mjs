import {
  createHash,
  randomBytes,
  timingSafeEqual,
  createPublicKey,
  verify,
  randomUUID,
} from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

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
export function keyId(pub) {
  guard(typeof pub === 'string' && /^[A-Za-z0-9_-]{122}$/.test(pub), '设备公钥无效')
  let key
  try {
    key = createPublicKey({ key: Buffer.from(pub, 'base64url'), format: 'der', type: 'spki' })
  } catch {}
  guard(
    key?.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1',
    '设备公钥无效',
  )
  return { id: sha(pub).slice(0, 32), key }
}
export function verifyLogin(p, challenge) {
  const { id, key } = keyId(p.pub)
  guard(
    typeof p.sig === 'string' &&
      p.sig.length === 86 &&
      verify(
        'sha256',
        Buffer.from('relaydesk/1/' + challenge + '/' + p.pub),
        { key, dsaEncoding: 'ieee-p1363' },
        Buffer.from(p.sig, 'base64url'),
      ),
    '设备签名错误',
  )
  return id
}
export function normalizeCode(v) {
  guard(typeof v === 'string' && v.length <= 64, '授权码无效或已过期')
  const value = v.replace(/[\s-]/g, '').toUpperCase()
  guard(/^[A-Z2-9]{20}$/.test(value), '授权码无效或已过期')
  return value
}
export function randomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  return [...randomBytes(20)]
    .map((b) => chars[b & 31])
    .join('')
    .match(/.{4}/g)
    .join('-')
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
export class Registry {
  constructor(file, now = Date.now) {
    this.now = now
    this.db = new DatabaseSync(file)
    this.db.exec(
      'PRAGMA journal_mode=WAL; PRAGMA busy_timeout=2000; PRAGMA secure_delete=ON;' +
        'CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY, name TEXT, kind TEXT, status TEXT, created INTEGER, seen INTEGER, until INTEGER, turns INTEGER DEFAULT 0, tokens INTEGER DEFAULT 0);' +
        'CREATE TABLE IF NOT EXISTS codes (hash TEXT PRIMARY KEY, expires INTEGER, days INTEGER);' +
        'CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY, time INTEGER, action TEXT, device TEXT);' +
        'CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY,v TEXT);',
    )
    this.db.exec("DELETE FROM devices WHERE status='pending'")
    this.hubId = this.get('hubId') || randomUUID()
    this.set('hubId', this.hubId)
  }
  get(k) {
    return this.db.prepare('SELECT v FROM settings WHERE k=?').get(k)?.v
  }
  set(k, v) {
    this.db.prepare('INSERT OR REPLACE INTO settings VALUES (?,?)').run(k, v)
  }
  record(action, device = '') {
    this.db
      .prepare('INSERT INTO audit(time,action,device) VALUES(?,?,?)')
      .run(this.now(), action, device)
    this.db.exec('DELETE FROM audit WHERE id <= (SELECT MAX(id) FROM audit)-300')
  }
  issue(days = 30, minutes = 10) {
    guard([1, 7, 30, 90].includes(days))
    guard([10, 30, 60].includes(minutes))
    const code = randomCode(),
      expires = this.now() + minutes * 60000
    this.db.exec('DELETE FROM codes')
    this.db.prepare('INSERT INTO codes VALUES(?,?,?)').run(sha(normalizeCode(code)), expires, days)
    this.record('生成授权码')
    return { code, expires, days }
  }
  cancelCode() {
    this.db.exec('DELETE FROM codes')
    this.record('作废授权码')
  }
  checkCode(code) {
    const row = this.db
      .prepare('SELECT 1 FROM codes WHERE hash=? AND expires>?')
      .get(sha(normalizeCode(code)), this.now())
    guard(row, '授权码无效或已过期')
  }
  request(id, name, kind, code) {
    name = cleanName(name)
    guard(['web', 'native'].includes(kind))
    const hash = sha(normalizeCode(code))
    const t = this.now()
    guard(!this.getDevice(id) || !this.allowed(id), '设备已配对，请重新连接')
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const row = this.db
        .prepare('DELETE FROM codes WHERE hash=? AND expires>? RETURNING days')
        .get(hash, t)
      guard(row, '授权码无效或已过期')
      this.db
        .prepare(
          "INSERT INTO devices(id,name,kind,status,created,seen,until) VALUES(?,?,?,'pending',?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,kind=excluded.kind,status='pending',created=excluded.created,seen=excluded.seen,until=excluded.until",
        )
        .run(id, name, kind, t, t, t + row.days * 86400000)
      this.record('申请配对', id)
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
    return this.getDevice(id)
  }
  allowed(id) {
    const d = this.getDevice(id)
    return !!d && d.status === 'active' && d.until > this.now()
  }
  getDevice(id) {
    return this.db.prepare('SELECT * FROM devices WHERE id=?').get(id)
  }
  touch(id) {
    this.db.prepare('UPDATE devices SET seen=? WHERE id=?').run(this.now(), id)
  }
  extend(id) {
    const now = this.now()
    const until = now + 90 * 86400000
    const update = this.db
      .prepare("UPDATE devices SET until=? WHERE id=? AND status='active' AND until>? AND until<?")
      .run(until, id, now, until - 86400000)
    guard(update.changes === 1, '只能为有效且剩余不足 89 天的设备延长授权')
    this.record('延长设备授权至 90 天', id)
    return until
  }
  countTurn(id) {
    this.db.prepare('UPDATE devices SET turns=turns+1 WHERE id=?').run(id)
  }
  usage(id, amount) {
    if (Number.isSafeInteger(amount) && amount > 0 && amount <= 50000000)
      this.db.prepare('UPDATE devices SET tokens=tokens+? WHERE id=?').run(amount, id)
  }
  transition(id, action) {
    const d = this.getDevice(id)
    guard(d, '找不到此设备')
    const rule = {
      approve: ['pending', 'active', '确认配对'],
      reject: ['pending', 'revoked', '拒绝配对'],
      pause: ['active', 'paused', '暂停设备'],
      resume: ['paused', 'active', '恢复设备'],
      revoke: ['active,paused,pending', 'revoked', '撤销授权'],
    }[action]
    guard(Array.isArray(rule) && rule[0].split(',').includes(d.status), '设备状态已变更')
    if (action === 'approve') guard(this.now() - d.created < 180000, '配对请求已过期')
    if (rule[1] === 'active') guard(d.until > this.now(), '授权已到期')
    this.db.prepare('UPDATE devices SET status=? WHERE id=?').run(rule[1], id)
    this.record(rule[2], id)
  }
  snapshot() {
    const devices = this.db
      .prepare(
        "SELECT * FROM devices WHERE status!='revoked' OR id IN (SELECT id FROM devices WHERE status='revoked' ORDER BY created DESC LIMIT 40) ORDER BY created DESC",
      )
      .all()
    return {
      devices: devices.map((d) => ({
        ...d,
        status: d.status !== 'revoked' && d.until <= this.now() ? 'expired' : d.status,
      })),
      audit: this.db.prepare('SELECT time,action,device FROM audit ORDER BY id DESC LIMIT 30').all(),
      codeExpiry:
        this.db.prepare('SELECT expires FROM codes WHERE expires>?').get(this.now())?.expires || 0,
    }
  }
  close() {
    this.db.close()
  }
}
