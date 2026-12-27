// A fixed, offline smoke test for the authenticated local user. It does not
// import the selected project or accept a program, filename or code to run.
import { randomUUID } from 'node:crypto'
import {
  openSync,
  writeFileSync,
  readFileSync,
  closeSync,
  fstatSync,
  lstatSync,
  unlinkSync,
  existsSync,
} from 'node:fs'
import { platform, arch } from 'node:os'
import { strict as assert } from 'node:assert'
const marker = randomUUID()
const file = '.relaydesk-test-' + marker + '.tmp'
const fd = openSync(file, 'wx', 0o600)
const info = fstatSync(fd)
try {
  writeFileSync(fd, marker)
} finally {
  closeSync(fd)
}
try {
  assert.equal(readFileSync(file, 'utf8'), marker)
} finally {
  const current = lstatSync(file)
  if (current.isFile() && current.dev === info.dev && current.ino === info.ino && current.nlink === 1)
    unlinkSync(file)
}
assert(!existsSync(file))
console.log(
  JSON.stringify({ os: platform(), arch: arch(), runtime: process.version, cwd: process.cwd() }),
)
