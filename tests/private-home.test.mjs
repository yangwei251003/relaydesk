import test from 'node:test'
import assert from 'node:assert/strict'
import { dirname, basename, resolve, join } from 'node:path'
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  statSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { privateHome } from '../server/private-home.mjs'
function fixture(t) {
  const base = mkdtempSync(join(tmpdir(), 'relaydesk-state-'))
  t.after(() => {
    if (dirname(base) === resolve(tmpdir()) && basename(base).startsWith('relaydesk-state-'))
      rmSync(base, { recursive: true, force: true, maxRetries: 4 })
  })
  return base
}
test('private state directory protects pre-existing launch files and tolerates repeat startups', (t) => {
  const root = fixture(t),
    dir = join(root, 'owner')
  const mode = statSync(root).mode
  mkdirSync(dir)
  writeFileSync(join(dir, 'open.html'), 'fixture')
  privateHome(dir)
  privateHome(dir)
  assert.equal(readFileSync(join(dir, 'open.html'), 'utf8'), 'fixture')
  assert.equal(statSync(root).mode, mode)
  if (process.platform !== 'win32') assert.equal(statSync(dir).mode & 0o777, 0o700)
})
test('unrelated folders and junctions are rejected without changing their target', (t) => {
  const root = fixture(t),
    dir = join(root, 'client'),
    alias = join(root, 'owner')
  mkdirSync(dir)
  writeFileSync(join(dir, 'work.txt'), 'preserve')
  const mode = statSync(dir).mode
  symlinkSync(dir, alias, process.platform === 'win32' ? 'junction' : 'dir')
  assert.throws(() => privateHome(root))
  assert.throws(() => privateHome(dir))
  assert.throws(() => privateHome(alias))
  assert.equal(readFileSync(join(dir, 'work.txt'), 'utf8'), 'preserve')
  assert.equal(statSync(dir).mode, mode)
})
