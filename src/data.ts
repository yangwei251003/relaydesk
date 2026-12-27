import { openDB } from 'idb'
import type { Chat, Project, Extension } from './types'
const db = openDB('relaydesk-private-v1', 1, {
  upgrade(db) {
    for (const key of ['keys', 'chats', 'projects', 'skills']) db.createObjectStore(key)
  },
})
export const loadAll = async <T>(bucket: string): Promise<T[]> => (await db).getAll(bucket)
export const loadChat = async (id: string): Promise<Chat | undefined> => (await db).get('chats', id)
export const put = async (bucket: string, value: Chat | Project | Extension) =>
  (await db).put(bucket, value, value.id)
export const remove = async (bucket: string, id: string) => (await db).delete(bucket, id)
export function localGet<T>(key: string, initial: T): T {
  try {
    const raw = localStorage.getItem('rd:' + key)
    return raw ? (JSON.parse(raw) ?? initial) : initial
  } catch {
    return initial
  }
}
export function localSet(key: string, value: unknown) {
  try {
    localStorage.setItem('rd:' + key, JSON.stringify(value))
  } catch {
    /* Browser storage is optional. */
  }
}
function b64(buf: ArrayBuffer) {
  return btoa(String.fromCharCode(...new Uint8Array(buf)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '')
}
export async function signIn(hub: string, nonce: string) {
  if (!window.isSecureContext || !crypto.subtle) throw Error('请使用 HTTPS 安全网址打开工作台')
  if (!/^[a-f0-9-]{36}$/.test(hub) || !/^[\w-]{43}$/.test(nonce)) throw Error('连接请求不合法')
  const store = await db
  let pair = (await store.get('keys', hub)) as CryptoKeyPair | undefined
  if (!pair) {
    pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, [
      'sign',
      'verify',
    ])
    await store.put('keys', pair, hub)
  }
  const pub = b64(await crypto.subtle.exportKey('spki', pair.publicKey))
  const sig = b64(
    await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      pair.privateKey,
      new TextEncoder().encode('relaydesk/1/' + nonce + '/' + pub),
    ),
  )
  return { pub, sig }
}
export function deviceName() {
  const p = navigator.userAgent
  return /iPhone/.test(p)
    ? 'iPhone'
    : /iPad/.test(p)
      ? 'iPad'
      : /Android/.test(p)
        ? 'Android'
        : /Mac OS/.test(p)
          ? 'Mac'
          : /Windows/.test(p)
            ? 'Windows 电脑'
            : '我的设备'
}
export function cleanError(err: unknown) {
  return err instanceof Error
    ? err.name === 'AbortError'
      ? '已取消选择'
      : err.name === 'NotAllowedError'
        ? '未获得本机目录权限，请重新选择'
        : err.message
    : '操作未完成'
}
export function download(data: Blob, name: string) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(data)
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 10000)
}
export function timeAgo(value: number) {
  const elapsed = Math.max(0, Date.now() - value)
  if (elapsed < 60000) return '刚刚'
  if (elapsed < 3600000) return Math.floor(elapsed / 60000) + ' 分钟前'
  if (elapsed < 86400000) return Math.floor(elapsed / 3600000) + ' 小时前'
  if (elapsed < 604800000) return Math.floor(elapsed / 86400000) + ' 天前'
  return new Date(value).toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' })
}
