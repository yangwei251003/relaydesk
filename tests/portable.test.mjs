import test from 'node:test'
import assert from 'node:assert/strict'
import { resolve, join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, writeFileSync, unlinkSync, rmdirSync, realpathSync } from 'node:fs'
import { PortableSkills, guidanceText } from '../server/portable-skills.mjs'
import { Registry, sha } from '../server/security.mjs'

const body =
  'Instructions for this fixture only. Compare both columns and identify differences before showing the summary.'
test('host instructions are opt-in and scoped to the precise reviewed Markdown version', (t) => {
  const folder = realpathSync.native(mkdtempSync(join(resolve(tmpdir()), 'relaydesk-guidance-')))
  const file = join(folder, 'SKILL.md')
  const db = new Registry(':memory:')
  t.after(() => {
    db.close()
    unlinkSync(file)
    rmdirSync(folder)
  })
  const initial = body + '\n## References\nhttps://example.invalid/info'
  writeFileSync(file, initial)
  const discover = () => ({
    entries: [{ id: '1', enabled: true, name: 'Review Columns' }],
    bindings: new Map([['1', { file, digest: sha(initial) }]]),
  })
  const owner = new PortableSkills(db, discover)
  assert.deepEqual(owner.list(), [])
  const [choice] = owner.scan()
  assert.equal(choice.enabled, false)
  assert.equal(owner.read(choice.id), body)
  const task = { prompt: 'compare', portable: [choice.id] }
  assert.throws(() => owner.apply(task))
  assert.throws(() => owner.select('unknown', true))
  owner.select(choice.id, true)
  assert.equal(owner.list()[0].enabled, true)
  assert(!JSON.stringify(owner.list()).includes(body))
  assert(!JSON.stringify(owner.list()).includes(file))
  assert(!db.get('portable-skills-v1').includes(file))
  assert.equal(owner.apply(task).skill, body)
  assert.equal(owner.apply({ prompt: 'do something else' }).skill, undefined)
  const reopened = new PortableSkills(db, discover)
  assert.equal(reopened.apply(task).skill, body)
  assert.throws(() => reopened.apply({ portable: [choice.id, choice.id] }))
  reopened.select(choice.id, false)
  assert.throws(() => reopened.apply(task))
  writeFileSync(file, body + ' changed')
  assert.throws(() => owner.apply(task))
  assert.throws(() => reopened.select(choice.id, true))
  assert.deepEqual(new PortableSkills(db, discover).list(), [])
})
test('incompatible instructions and common sensitive fields do not enter the catalog', () => {
  for (const bad of [
    'authorization: example',
    'example@invalid.example',
    'https://example.invalid',
    'C:/example/private',
    '~/.codex/',
    './scripts/action.sh',
    'references/guide.md',
    'node_modules/index.js',
    'private key',
    'api_key=test',
    'token=example',
    '环境变量密码',
    '/home/example',
    '\0',
  ])
    assert.throws(() => guidanceText(body + '\n' + bad))
  assert.throws(() => guidanceText('too short'))
  assert.throws(() => guidanceText('file '.repeat(4000)))
})
