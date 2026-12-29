import { release } from '../shared/release.mjs'
import { createServer } from 'node:http'
import { readFileSync, statSync } from 'node:fs'
import { join, extname } from 'node:path'
import { WebSocketServer } from 'ws'
import { Limiter } from './guards.mjs'
import { isIP } from 'node:net'

const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8',
}
mime['.mjs'] = mime['.js']
function allowedPath(path) {
  return /^\/(?:index\.html|mark\.svg|icon\.png|manifest\.webmanifest|assets\/[a-zA-Z0-9._-]+\.(?:m?js|css|png|svg|woff2))$/.test(
    path,
  )
}
export function httpService({
  port,
  dist,
  local = false,
  origin,
  handler,
  clientPort = 43793,
  launchId,
}) {
  const address = '127.0.0.1:' + port
  const rate = new Limiter()
  const wss = new WebSocketServer({
    noServer: true,
    clientTracking: true,
    maxPayload: 11 * 1024 * 1024,
    perMessageDeflate: false,
  })
  const hostValid = (req) =>
    req.headers.host === address ||
    (!local && origin().startsWith('https://') && req.headers.host === new URL(origin()).host)
  const site = createServer(
    { maxHeaderSize: 12288, requestTimeout: 12000, headersTimeout: 9000 },
    (req, res) => {
      const fail = (n) => {
        res.writeHead(n)
        res.end()
      }
      if (!hostValid(req)) return fail(421)
      if (!['GET', 'HEAD'].includes(req.method)) return fail(405)
      const raw = req.url.split('?')[0]
      const path = raw === '/' ? '/index.html' : raw
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self' ws://" +
          address +
          ' ' +
          (local ? '' : origin().replace(/^http/, 'ws')) +
          "; img-src 'self' data: blob:; frame-ancestors 'none'; object-src 'none'; form-action 'none'; base-uri 'none'; manifest-src 'self'; worker-src 'self' blob:",
      )
      res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
      res.setHeader('X-Frame-Options', 'DENY')
      res.setHeader('X-Content-Type-Options', 'nosniff')
      res.setHeader('Referrer-Policy', 'no-referrer')
      res.setHeader('Permissions-Policy', 'microphone=(), camera=(), geolocation=(), usb=(), payment=()')
      res.setHeader('Cache-Control', 'no-store')
      if (local && path === '/instance' && launchId) {
        res.setHeader('Content-Type', 'text/plain')
        res.setHeader('X-Relaydesk-Version', release)
        res.end(launchId)
        return
      }
      if (!allowedPath(path)) return fail(404)
      try {
        const file = join(dist, path.slice(1))
        if (!statSync(file).isFile()) return fail(404)
        const contents = readFileSync(file)
        res.setHeader('Content-Type', mime[extname(file)])
        res.setHeader('Content-Length', contents.length)
        if (path.startsWith('/assets/')) res.setHeader('Cache-Control', 'public,max-age=86400,immutable')
        res.end(req.method === 'HEAD' ? undefined : contents)
      } catch {
        return fail(404)
      }
    },
  )
  site.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy())
    const reject = () => {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
    }
    if (
      !hostValid(req) ||
      req.url !== (local ? '/local' : '/connect') ||
      req.socket.remoteAddress !== '127.0.0.1'
    )
      return reject()
    const from = req.headers.origin
    const self = 'http://' + address
    const ip = req.headers['cf-connecting-ip']
    const source = ip && isIP(ip) ? ip : req.headers.host === address ? 'local' : 'external'
    if (local) {
      if (from !== self || req.headers['x-forwarded-for'] || req.headers['cf-connecting-ip'])
        return reject()
    } else if (!(from === self || from === origin() || from === 'http://127.0.0.1:' + clientPort))
      return reject()
    if (wss.clients.size >= 40 || !rate.allow(source, 40, 60000) || !rate.allow('all', 180, 60000))
      return reject()
    wss.handleUpgrade(req, socket, head, (ws) => handler(ws, source))
  })
  site.on('clientError', (err, s) => s.destroy())
  site.maxConnections = 100
  return {
    site,
    wss,
    start: () =>
      new Promise((res, rej) => {
        site.once('error', rej)
        site.listen(port, '127.0.0.1', () => {
          site.off('error', rej)
          res()
        })
      }),
    close: () => {
      for (const ws of wss.clients) ws.terminate()
      wss.close()
      site.close()
      site.closeAllConnections()
    },
  }
}
