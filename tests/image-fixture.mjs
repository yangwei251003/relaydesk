import { FakeRpc } from './fixture.mjs'
import { imageOptions } from '../server/image-job.mjs'
import { crc32, deflateSync } from 'node:zlib'

function int(n) {
  const b = Buffer.alloc(4)
  b.writeUInt32BE(n)
  return b
}
function chunk(name, body) {
  const data = Buffer.concat([Buffer.from(name), body])
  return Buffer.concat([int(body.length), data, int(crc32(data))])
}
// A valid, deterministic multi-frame image with no dependency on a remote model.
export function samplePng() {
  const w = 640,
    h = 640
  const row = w * 3 + 1
  const scan = Buffer.alloc(row * h)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const pos = y * row + 1 + 3 * x
      scan[pos] = 42 + Math.floor(x / 6)
      scan[pos + 1] = 97 + Math.floor(y / 6)
      scan[pos + 2] = 180
    }
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.concat([int(w), int(h), Buffer.from([8, 2, 0, 0, 0])])),
    chunk('IDAT', deflateSync(scan, { level: 0 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}
export class Renderer extends FakeRpc {
  constructor() {
    super()
    const args = imageOptions({})
    this.config = {
      features: Object.fromEntries(
        args.flatMap((arg, i) => (arg === '--disable' ? [[args[i + 1], false]] : [])),
      ),
      skills: { include_instructions: false },
      project_doc_max_bytes: 0,
      web_search: 'disabled',
    }
  }
  async call(method, params) {
    this.calls.push({ method, params })
    switch (method) {
      case 'config/read':
        return { config: this.config }
      case 'thread/start':
        return {
          thread: { id: 'raster', environments: [] },
          modelProvider: 'openai',
          sandbox: { type: 'readOnly' },
          approvalPolicy: 'never',
          runtimeWorkspaceRoots: [],
        }
      case 'mcpServerStatus/list':
        return { data: this.servers || [] }
      case 'turn/start':
        this.input = params.input
        return { turn: { id: 'image' } }
      case 'thread/read':
        return { thread: { id: 'raster', status: { type: this.state || 'active' } } }
      case 'turn/interrupt':
        this.cancelled = true
        return {}
      default:
        throw Error(method)
    }
  }
  event(method, params = {}, id) {
    this.emit('event', { id, method, params: { threadId: 'raster', turnId: 'image', ...params } })
  }
  paint(bytes = samplePng(), done = true) {
    this.event('item/started', { item: { type: 'imageGeneration' } })
    this.event('thread/tokenUsage/updated', { tokenUsage: { total: { totalTokens: 256 } } })
    this.event('item/completed', { item: { type: 'agentMessage', text: 'PRIVATE MODEL OUTPUT' } })
    this.event('item/completed', {
      item: {
        type: 'imageGeneration',
        id: 'sample',
        status: 'completed',
        result: bytes.toString('base64'),
        savedPath: 'UNSHARED_PATH',
      },
    })
    if (done) this.event('turn/completed', { turn: { status: 'completed', id: 'image' } })
  }
}
export class ImageRpc extends FakeRpc {
  constructor() {
    super()
    this.models[0].imageGeneration = true
  }
  renderer = new Renderer()
  async imageProcess() {
    return this.renderer
  }
}
