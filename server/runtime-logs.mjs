// One directory per app-server. Clean up only this process's generated
// diagnostic files on exit. Never walk, truncate or rotate shared CLI logs.
import { join, relative } from 'node:path'
import { mkdtempSync, lstatSync, realpathSync, readdirSync, unlinkSync, rmdirSync } from 'node:fs'
import { guard } from './security.mjs'

export function temporaryLogs(parent) {
  const root = realpathSync.native(parent)
  guard(!lstatSync(parent).isSymbolicLink(), '诊断目录不能使用链接')
  const path = mkdtempSync(join(root, 'session-'))
  const created = lstatSync(path)
  function cleanup() {
    try {
      const info = lstatSync(path)
      if (
        info.isSymbolicLink() ||
        !info.isDirectory() ||
        info.dev !== created.dev ||
        info.ino !== created.ino ||
        relative(path, realpathSync.native(path)) !== ''
      )
        return
      for (const entry of readdirSync(path, { withFileTypes: true })) {
        if (!entry.isFile() || !/^logs_\d+\.sqlite(?:-wal|-shm|-journal)?$/.test(entry.name)) continue
        const file = join(path, entry.name)
        const stat = lstatSync(file)
        if (stat.isFile() && stat.nlink === 1) unlinkSync(file)
      }
      rmdirSync(path)
    } catch {
      // A crash, unknown file or held lock can leave diagnostics behind.
    }
  }
  return { path, cleanup }
}
