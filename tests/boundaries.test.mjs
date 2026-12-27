import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  existsSync,
  symlinkSync,
  writeFileSync,
  realpathSync,
} from 'node:fs'
import { folderRequest } from '../server/folder-request.mjs'
import { checkClientCode } from '../scripts/client-files.mjs'

test('Directory selection supports Unicode and cancellation, never opens a linked or private path', async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'desk-choose-')))
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }))
  const project = join(root, '工作')
  const target = join(root, 'other')
  mkdirSync(project)
  mkdirSync(target)
  mkdirSync(join(project, '.codex'))
  mkdirSync(join(project, '一号'))
  symlinkSync(target, join(project, 'shortcut'), process.platform === 'win32' ? 'junction' : 'dir')
  const list = await folderRequest({ type: 'browseFolders', path: project })
  assert.deepEqual(
    list.entries.map((x) => x.name),
    ['一号'],
  )
  assert(list.selectable && list.canCreate)
  await assert.rejects(folderRequest({ type: 'folder', path: join(project, 'shortcut') }))
  await assert.rejects(folderRequest({ type: 'folder', path: join(project, '.codex') }))
  for (const name of ['../no', '..\\no', 'a/b', '.env', '..', 'CON', 'x:alt']) {
    await assert.rejects(folderRequest({ type: 'folder', newName: name, path: project }))
  }
  assert(!existsSync(join(root, 'no')))
  const opened = await folderRequest({ type: 'folder', path: project, newName: '三下乡' })
  assert.equal(opened.path, join(project, '三下乡'))
  writeFileSync(join(opened.path, 'work.txt'), 'ok')
  await assert.rejects(folderRequest({ type: 'folder', path: project, newName: '三下乡' }))
  assert.equal(readFileSync(join(opened.path, 'work.txt'), 'utf8'), 'ok')
  const ctl = new AbortController()
  const pending = folderRequest({ type: 'browseFolders', path: project }, ctl.signal)
  ctl.abort()
  await assert.rejects(pending, /取消/)
})
test('Public packaging rejects management actions, host constructors and imports of non-device modules', () => {
  for (const value of [
    'newCode',
    'prepareInvite',
    'showInvite',
    'inviteShown',
    'registerAdmin',
    'startHost',
    'class Registry',
    'new OwnerSession()',
    'new CodexProcess()',
    'serveRelay',
    'makeLink',
    '确认是我的设备',
    '生成授权码',
    '主机工作台.exe',
    'devices.sqlite',
  ]) {
    assert.throws(() => checkClientCode('dist/assets/index-x.js', Buffer.from(value)))
  }
  assert.throws(() =>
    checkClientCode('server/native.mjs', Buffer.from("import { Hub } from './hub.mjs'")),
  )
  assert.throws(() =>
    checkClientCode('server/native.mjs', Buffer.from("await import('./security.mjs')")),
  )
  checkClientCode('server/native.mjs', Buffer.from("import { guard } from './guards.mjs'"))
})
