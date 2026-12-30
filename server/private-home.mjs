import { basename, resolve } from 'node:path'
import { guard } from './guards.mjs'
import { protectDirectory } from './private-directory.mjs'

const allowed =
  /^(?:desktop\.ini|\.DS_Store|open\.html|empty|codex-logs|devices\.sqlite(?:-shm|-wal|-journal)?|device\.pem|connection\.json|plugins\.json|routing\.json|relay\.json|relay-private\.key|project\.json|db-recovery\.dpapi)$/

export function privateHome(dir) {
  guard(['owner', 'client'].includes(basename(resolve(dir))), '请使用工作台专用目录')
  protectDirectory(dir, allowed)
}
