// Lazily loaded after local authorization, never in a public web bundle.
export async function createPeer(stun) {
  const { RTCPeerConnection } = await import('werift')
  return new RTCPeerConnection({
    iceServers: process.env.RELAYDESK_STUN === 'off' ? [] : [{ urls: stun }],
    iceUseDefaultStunServer: false,
    iceUseTcp: false,
    iceStunGatherTimeout: 1800,
    iceUseIpv4: true,
    iceUseIpv6: true,
  })
}
