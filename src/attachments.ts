import { openDB } from 'idb'
import type { DataFile } from './types'

// Separate IndexedDB prevents binary content from being cloned on every
// streamed token or while rendering a large chat history.
let assetDB: ReturnType<typeof openDB> | undefined
function assets() {
  if (!assetDB)
    assetDB = openDB('relaydesk-device-files-v1', 1, {
      upgrade(db) {
        const s = db.createObjectStore('attachments', { keyPath: 'id' })
        s.createIndex('chat', 'chat')
      },
    })
  return assetDB
}
export async function retain(chat: string, items: DataFile[]) {
  const db = await assets()
  const tx = db.transaction('attachments', 'readwrite')
  const all = items
    .filter((f) => f.id && f.source)
    .map((f) => tx.store.put({ id: f.id, chat, source: f.source }))
  await Promise.all([...all, tx.done])
}
export async function getSource(id: string): Promise<File> {
  const found = await (await assets()).get('attachments', id)
  if (!found?.source) throw Error('此浏览器没有保留原附件，请重新选择文件')
  return found.source
}
export async function removeSources(chat: string) {
  const db = await assets()
  const tx = db.transaction('attachments', 'readwrite')
  let c = await tx.store.index('chat').openKeyCursor(chat)
  while (c) {
    await tx.store.delete(c.primaryKey)
    c = await c.continue()
  }
  await tx.done
}
export async function clearSources() {
  await (await assets()).clear('attachments')
}
