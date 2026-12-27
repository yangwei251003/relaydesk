import { EventEmitter, once } from 'node:events'
import { createServer } from 'node:net'

// Use the OS allocator, which knows about Windows virtual network exclusions.
export async function loopbackPorts(count = 2) {
  const sockets = Array.from({ length: count }, () => createServer())
  try {
    await Promise.all(
      sockets.map((s) => {
        s.listen(0, '127.0.0.1')
        return once(s, 'listening')
      }),
    )
    return sockets.map((s) => s.address().port)
  } finally {
    await Promise.all(sockets.map((s) => new Promise((resolve) => s.close(resolve))))
  }
}
export class FakeRpc extends EventEmitter {
  account = { identity: 'one-person', plan: 'test' }
  models = [{ id: 'fixture', default: true, effort: 'low', efforts: ['low'], images: true }]
  calls = []
  async ready() {
    return this
  }
  async refresh() {
    return this.account
  }
  async usage() {
    return []
  }
  async call(method, params) {
    this.calls.push({ method, params })
    switch (method) {
      case 'thread/start':
        return {
          thread: { id: 'test' },
          modelProvider: 'openai',
          isolatedDynamicTools: true,
          sandbox: { type: 'readOnly' },
        }
      case 'turn/start':
        return { turn: { id: 'run' } }
      case 'thread/read':
        return { thread: { id: params.threadId, status: { type: 'active' } } }
      case 'turn/steer':
        return { turnId: params.expectedTurnId }
      case 'turn/interrupt':
        this.emit('event', {
          method: 'turn/completed',
          params: { threadId: 'test', turn: { id: 'run', status: 'interrupted' } },
        })
        break
    }
    return {}
  }
  close() {
    this.emit('closed')
  }
  send() {}
}
