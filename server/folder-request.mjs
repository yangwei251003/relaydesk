import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { DeskError, guard } from './guards.mjs'

export function folderRequest(m, signal) {
  guard(['browseFolders', 'folder'].includes(m.type))
  guard(
    typeof (m.path ?? '') === 'string' &&
      (m.path || '').length <= 2048 &&
      (m.newName === undefined || (typeof m.newName === 'string' && m.newName.length <= 160)),
    '请检查文件夹路径和名称',
  )
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) =>
      /^(?:SystemRoot|WINDIR|USERPROFILE|HOME|HOMEDRIVE|HOMEPATH|LOCALAPPDATA|RELAYDESK_HOME|TEMP|TMP|LANG)$/i.test(
        k,
      ),
    ),
  )
  const entry = fileURLToPath(new URL('folder-task.mjs', import.meta.url))
  return new Promise((resolve, reject) => {
    const child = execFile(
      process.execPath,
      [entry],
      { env, signal, timeout: 6500, windowsHide: true, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8' },
      (err, out) => {
        if (err)
          return reject(
            new DeskError(
              signal?.aborted
                ? '已取消读取目录'
                : err.killed
                  ? '读取目录超时，请检查磁盘是否可用或换一个位置'
                  : '无法读取本机目录，请重新选择',
            ),
          )
        try {
          const value = JSON.parse(out)
          if (value.reason) reject(new DeskError(value.reason))
          else resolve(value.result)
        } catch {
          reject(new DeskError('没有收到目录信息，请重新选择'))
        }
      },
    )
    child.stdin.on('error', () => {})
    child.stdin.end(
      JSON.stringify({ type: m.type, path: m.path || '', quick: m.quick === true, newName: m.newName }),
    )
  })
}
