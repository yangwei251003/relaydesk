import { EventEmitter } from 'node:events'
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
