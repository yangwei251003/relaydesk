// WebRTC is negotiated only inside an authenticated paired connection.
// No TURN, audio, camera, device capture or persistent listening port.
const stun = 'stun:stun.cloudflare.com:3478'
function makeBrowser() {
  return new RTCPeerConnection({ iceServers: [{ urls: stun }] })
}

function description(pc) {
  if (pc.iceGatheringState === 'complete') return Promise.resolve(pc.localDescription.sdp)
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      pc.onicegatheringstatechange = null
      resolve(pc.localDescription?.sdp || '')
    }
    const timer = setTimeout(done, 2200)
    pc.onicegatheringstatechange = () => {
      if (pc.iceGatheringState === 'complete') done()
    }
  })
}
function valid(s) {
  if (typeof s !== 'string' || s.length > 15000 || s.includes('\0')) return false
  const media = s.match(/^m=.*$/gm) || []
  return (
    media.length === 1 &&
    /^m=application \d+ UDP\/DTLS\/SCTP webrtc-datachannel/.test(media[0]) &&
    /^a=fingerprint:sha-256 /im.test(s) &&
    /^a=ice-ufrag:/m.test(s) &&
    /^a=ice-pwd:/m.test(s) &&
    (s.match(/^a=candidate:/gm) || []).length <= 40
  )
}
export class DirectLink {
  constructor({ host, signal, open, frame, end, create }) {
    this.host = host
    this.signal = signal
    this.open = open
    this.frame = frame
    this.end = end
    this.create = create || makeBrowser
    this.timeout = setTimeout(() => this.close(), 25000)
    if (!host) this.start().catch(() => this.close())
  }
  async start(sdp) {
    if (this.closed || this.begin) return
    this.begin = true
    const pc = await this.create(stun)
    if (this.closed) {
      await pc.close()
      return
    }
    this.pc = pc
    pc.onconnectionstatechange = () => {
      if (['failed', 'closed'].includes(pc.connectionState)) this.close()
      else if (pc.connectionState === 'disconnected') {
        clearTimeout(this.lost)
        this.lost = setTimeout(() => this.close(), 3200)
      } else if (pc.connectionState === 'connected') clearTimeout(this.lost)
    }
    if (this.host) {
      pc.ondatachannel = (e) => this.attach(e.channel)
      await pc.setRemoteDescription({ type: 'offer', sdp })
      await pc.setLocalDescription(await pc.createAnswer())
    } else {
      this.attach(pc.createDataChannel('relaydesk', { ordered: true }))
      await pc.setLocalDescription(await pc.createOffer())
    }
    const local = await description(pc)
    if (this.closed) return
    if (!valid(local)) throw Error('WebRTC unsupported')
    this.signal(local)
  }
  async accept(sdp) {
    if (this.closed || this.signalled || !valid(sdp)) return
    this.signalled = true
    try {
      if (this.host) await this.start(sdp)
      else await this.pc.setRemoteDescription({ type: 'answer', sdp })
    } catch {
      this.close()
    }
  }
  attach(channel) {
    if (this.closed || this.channel || channel.label !== 'relaydesk') {
      channel.close()
      return
    }
    this.channel = channel
    channel.onclose = () => this.close()
    channel.onerror = () => this.close()
    channel.onmessage = ({ data }) => {
      if (this.closed || typeof data !== 'string' || data.length > 80000) return
      try {
        this.frame(JSON.parse(data))
      } catch {}
    }
    const ready = () => {
      if (this.closed || this.ready) return
      this.ready = true
      clearTimeout(this.timeout)
      this.open()
    }
    channel.onopen = ready
    if (channel.readyState === 'open') ready()
  }
  post(frame) {
    if (!this.ready || this.closed || this.channel?.readyState !== 'open') return false
    try {
      this.channel.send(JSON.stringify(frame))
      return true
    } catch {
      this.close()
      return false
    }
  }
  close() {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.timeout)
    clearTimeout(this.lost)
    this.end()
    try {
      this.channel?.close()
    } catch {}
    try {
      Promise.resolve(this.pc?.close()).catch(() => {})
    } catch {}
  }
}
