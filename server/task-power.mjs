import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'

// A small companion is launched only for active work. Its request expires
// on completion, parent exit, battery power or missed keep-alive messages.
export function taskPower(exe, active, onChange = () => {}) {
  if (process.platform !== 'win32' || !existsSync(exe)) return
  let child,
    closed = false,
    next = 0
  const release = () => {
    const p = child
    child = undefined
    if (p?.stdin.writable) p.stdin.end('rest\n')
  }
  const check = () => {
    if (closed || !active()) {
      if (child) release()
      return
    }
    if (!child) {
      if (Date.now() < next) return
      let p
      try {
        p = child = spawn(exe, ['--task-power'], {
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'ignore'],
        })
      } catch {
        next = Date.now() + 60000
        return
      }
      p.stdin.on('error', () => {})
      p.on('error', () => {})
      p.stdout.setEncoding('utf8')
      p.stdout.on('data', (s) => {
        const state = s.trim()
        if (p === child && ['working-ac', 'unavailable', 'battery'].includes(state)) onChange(state)
      })
      p.on('close', () => {
        if (p !== child) return
        child = undefined
        next = Date.now() + 60000
      })
    }
    if (child.stdin.writable) child.stdin.write('working\n')
  }
  const timer = setInterval(check, 4000)
  timer.unref()
  return {
    check,
    close() {
      closed = true
      clearInterval(timer)
      release()
    },
  }
}
