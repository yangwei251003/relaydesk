// Only the private host and administrative UI can create invitations or accept peers.
import nacl from 'tweetnacl'
import { b64, bytes, decodeAddress, ResilientBroadcast, SealedSocket } from './transport.mjs'
export { b64, bytes, decodeAddress, parseLink, connectRelay } from './transport.mjs'

export function makeLink(endpoint, code) {
  const u = new URL(endpoint)
  const params = new URLSearchParams(u.hash.slice(1))
  if (code) params.set('code', code)
  u.hash = params.toString()
  return u.href
}

export function serveRelay(address, privateKey, Socket, onPeer, onState) {
  const key = nacl.box.keyPair.fromSecretKey(privateKey)
  if (b64(key.publicKey) !== decodeAddress(address).host) throw Error('中继公钥不匹配')
  const broker = new ResilientBroadcast(address, Socket)
  const peers = new Map()
  const recent = new Map()
  let period = Date.now(),
    count = 0
  broker.on('open', () => onState(true))
  broker.on('retrying', (reason) => {
    onState(false, reason, true)
    for (const p of peers.values()) if (!p.direct) p.emit('recovering')
  })
  broker.on('restored', () => {
    onState(true)
    for (const p of peers.values()) p.recover()
  })
  broker.on('frame', (f) => {
    if (!f || typeof f.id !== 'string' || !/^[-\w]{43}$/.test(f.id)) return
    const current = peers.get(f.id)
    if (current) {
      current.receive(f)
      return
    }
    if (f.from !== 'hello' || peers.size >= 20 || recent.has(f.id)) return
    const now = Date.now()
    if (now - period > 60000) {
      period = now
      count = 0
    }
    if (++count > 45) return
    for (const [id, at] of recent) if (now - at > 180000) recent.delete(id)
    recent.set(f.id, now)
    const remote = bytes(f.id)
    if (b64(remote) !== f.id || remote.length !== 32) return
    const s = new SealedSocket(broker, true, key, remote, f.v === 2)
    peers.set(s.id, s)
    s.once('close', () => peers.delete(s.id))
    onPeer(s)
  })
  broker.on('close', (reason) => {
    for (const p of peers.values()) if (!p.direct) p.terminate()
    onState(false, reason)
  })
  return {
    reconnect: () => broker.transport.close('重新建立中继连接'),
    close: () => {
      for (const p of peers.values()) p.close()
      broker.close()
    },
  }
}
