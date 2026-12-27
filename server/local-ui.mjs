import { readFileSync, writeFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { secret } from './guards.mjs'
import { httpService } from './http.mjs'

// Local UI tokens are generated on this computer, never shipped in a build.
export async function serveLocal({ dir, dist, port, Session, sessionOptions, afterStop, query = '' }) {
  const token = secret()
  const localOrigin = 'http://127.0.0.1:' + port
  const launchId = secret(18)
  const url = localOrigin + '/#local=' + token + query + '&instance=' + launchId
  const startFile = join(dir, 'open.html')
  const sessions = new Set()
  let stopping = false
  const stop = async () => {
    if (stopping) return
    stopping = true
    for (const s of sessions) s.dispose()
    priv.close()
    try {
      if (readFileSync(startFile, 'utf8').includes(launchId)) unlinkSync(startFile)
    } catch {}
    afterStop?.()
  }
  const opts = { ...sessionOptions, port, secret: token, shutdown: () => setTimeout(stop, 80) }
  const priv = httpService({
    port,
    dist,
    local: true,
    launchId,
    origin: () => localOrigin,
    handler: (ws) => {
      const session = new Session(ws, opts)
      sessions.add(session)
      ws.once('close', () => sessions.delete(session))
    },
  })
  try {
    await priv.start()
    writeFileSync(
      startFile,
      '<!DOCTYPE html><html lang="zh"><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>Relaydesk</title><meta http-equiv="refresh" content="0; url=' +
        url +
        '"><a rel="noreferrer" href="' +
        url +
        '">打开本机工作台</a></html>',
      { mode: 0o600 },
    )
  } catch (e) {
    await stop()
    throw e
  }
  return { url, startFile, localOrigin, priv, stop, sessions }
}
