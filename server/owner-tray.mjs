import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'

export function trayStatus(state) {
  const remote = ['online', 'fixed'].includes(state.network)
  const mode =
    state.problem || !state.plan ? 'offline' : !remote ? 'local' : state.standby ? 'idle' : 'ready'
  const online = state.devices.filter((d) => d.online).length
  const busy = state.devices.reduce((n, d) => n + (d.running || (d.active ? 1 : 0)), 0)
  const pending = state.devices.filter((d) => d.status === 'pending').length
  return [mode, online, busy, pending].join(' ')
}

export function ownerTray({ exe, getState, open, refresh, onStatus = () => {}, onExit = () => {} }) {
  if (process.platform !== 'win32' || !existsSync(exe)) return
  let child,
    closing = false,
    waiting,
    restarts = 0
  function update() {
    if (closing || !child?.stdin.writable) return
    const state = getState()
    // The administrator switched the service back to local-only. A
    // temporary outage uses 'starting' or 'failed' and is not an opt-out.
    if (state.network === 'local') child.stdin.write('cancel-recovery\n')
    child.stdin.write(trayStatus(state) + '\n')
  }
  function launch() {
    if (closing) return
    const p = (child = spawn(exe, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] }))
    p.stdin.on('error', () => {})
    p.on('error', () => {})
    let buffer = ''
    p.stdout.setEncoding('utf8')
    p.stdout.on('data', (s) => {
      buffer += s
      let at
      while ((at = buffer.indexOf('\n')) !== -1) {
        const command = buffer.slice(0, at).trim()
        buffer = buffer.slice(at + 1)
        if (closing || child !== p) continue
        if (command === 'open') open()
        else if (command === 'refresh') refresh()
        else if (/^visible (?:connecting|ready|local|idle|offline|stale) \d+ \d+ \d+$/.test(command))
          onStatus(command)
      }
      if (buffer.length > 256) buffer = ''
    })
    p.once('close', () => {
      if (child !== p) return
      child = undefined
      if (!closing && restarts++ < 3) waiting = setTimeout(launch, 3200)
      else onExit()
    })
    update()
  }
  launch()
  const timer = setInterval(update, 4000)
  timer.unref()
  return {
    update,
    close() {
      closing = true
      clearTimeout(waiting)
      clearInterval(timer)
      if (child?.stdin.writable) child.stdin.end('quit\n')
    },
  }
}
