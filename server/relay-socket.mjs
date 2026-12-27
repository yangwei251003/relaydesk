import { globalAgent } from 'node:https'
import { WebSocket } from 'ws'

// ws supplies its own createConnection function. Without an explicit agent,
// that function can skip Node's --use-env-proxy policy for secure upgrades.
// Only the external relay uses this adapter. Loopback and WebRTC stay separate.
export class RelaySocket extends WebSocket {
  constructor(url) {
    if (new URL(url).protocol !== 'wss:') throw Error('中继需要安全连接')
    super(url, {
      agent: globalAgent,
      followRedirects: false,
      handshakeTimeout: 10000,
      maxPayload: 512 * 1024,
      perMessageDeflate: false,
    })
  }
}
