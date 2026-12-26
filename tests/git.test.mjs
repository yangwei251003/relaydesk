import test from 'node:test'
import assert from 'node:assert/strict'
import { join, dirname, basename, resolve } from 'node:path'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, symlinkSync } from 'node:fs'
import { createEntry, describeProject } from '../server/project.mjs'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { status, gitDiff } from '../server/git.mjs'
import { readLocal } from '../server/native.mjs'

test('Git panel is local, hides common secrets and previews staged, unstaged and deleted files', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'relaydesk-git-'))
  t.after(() => {
    if (dirname(dir) === resolve(tmpdir()) && basename(dir).startsWith('relaydesk-git-'))
      rmSync(dir, { recursive: true, force: true, maxRetries: 4 })
  })
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: dir,
      windowsHide: true,
      stdio: 'pipe',
      env: {
        ...process.env,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
      },
    })
  const write = (path, text) => writeFileSync(join(dir, path), text)
  assert.equal((await status(dir)).repo, false)
  git('init', '--quiet', '--initial-branch=desk')
  const file = '报告 [v1].txt'
  write(file, 'begin\n')
  write('old.md', 'gone\n')
  git('add', '--', file, 'old.md')
  git(
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    'base',
  )
  write(file, 'stage\n')
  git('add', '--', file)
  write(file, 'working\n')
  git('rm', '-q', 'old.md')
  write('draft.txt', 'local note')
  write('.env.local', 'fixture')
  mkdirSync(join(dir, 'child'))
  const r = await status(dir)
  assert.equal(r.branch, 'desk')
  assert.equal(r.changes.length, 3)
  assert.equal(r.hidden, 1)
  assert(!JSON.stringify(r).includes('.env'))
  assert.match(await gitDiff(dir, file), /\+stage[\s\S]+\+working/)
  assert.match(await gitDiff(dir, 'old.md'), /-gone/)
  assert.equal(readLocal(dir, 'draft.txt'), 'local note')
  assert.equal((await status(join(dir, 'child'))).repo, false)
  for (const path of ['.env.local', '../x', '*.txt', 'no.txt', '/absolute', 'child/../old.md'])
    await assert.rejects(() => gitDiff(dir, path))
})
test('native project creation cannot overwrite files or follow a junction, detects tool markers without executing them', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'relaydesk-folder-'))
  const cwd = join(base, 'project')
  mkdirSync(cwd)
  t.after(() => {
    if (dirname(base) === resolve(tmpdir()) && basename(base).startsWith('relaydesk-folder-'))
      rmSync(base, { recursive: true, force: true, maxRetries: 3 })
  })
  const add = (path, content = 'text', folder = false) => createEntry(cwd, { path, content, folder })
  add('src/note.txt')
  add('sample/folder', '', true)
  assert.equal(readLocal(cwd, 'src/note.txt'), 'text')
  assert.throws(() => add('src/note.txt', 'overwrite'))
  assert.equal(readLocal(cwd, 'src/note.txt'), 'text')
  for (const f of [
    '../escape.txt',
    'C:/note.txt',
    '.env',
    '.ssh/id_rsa',
    '.git/HEAD',
    'aux.txt',
    'folder./private',
    'file:stream',
  ])
    assert.throws(() => add(f))
  symlinkSync(base, join(cwd, 'outside'), process.platform === 'win32' ? 'junction' : 'dir')
  assert.throws(() => add('outside/escape.txt'))
  assert(!existsSync(join(base, 'escape.txt')))
  add('package.json', 'fixture')
  add('pyproject.toml', 'fixture')
  assert.deepEqual(
    describeProject(cwd).project.map((x) => x.name),
    ['Node.js', 'Python'],
  )
})
