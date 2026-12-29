import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { readFileSync, writeFileSync } from 'node:fs'
import { launchDesk } from '../scripts/launch-ui.mjs'
import { makeRoot } from './computer-fixture.mjs'
import { release } from '../shared/release.mjs'

test('launcher does not silently open or replace another release', async (t) => {
  assert.equal(JSON.parse(readFileSync('package.json')).version, release)
  const fx = makeRoot()
  const page = join(fx.project, 'open.html')
  const instance = '0123456789abcdefghijklmn'
  writeFileSync(page, '<a href="/?instance=' + instance + '">open</a>')
  let version
  const server = createServer((req, res) => {
    if (version) res.setHeader('X-Relaydesk-Version', version)
    res.end(instance)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const prev = process.exitCode
  process.argv.push('--no-open')
  t.after(() => {
    process.exitCode = prev
    process.argv.pop()
    server.close()
    fx.cleanup()
  })
  const launch = () =>
    launchDesk({
      mode: 'client',
      base: fx.project,
      caption: '测试',
      port: server.address().port,
      page,
      findExecutable() {
        throw Error('must not start another server')
      },
    })
  for (version of [undefined, '1.2.0', release]) {
    process.exitCode = 0
    await launch()
    assert.equal(process.exitCode, version === release ? 0 : 4)
  }
})
