import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { basename, dirname } from 'node:path'
import { lstatSync } from 'node:fs'
import { guard, DeskError } from './guards.mjs'
import { locate } from './tool-paths.mjs'
import { commandEnv, redactOutput } from './commands.mjs'
const exec = promisify(execFile)
const sensitive =
  /(?:credentials?|cookies?|passwords?|logins?|oauth|tokens?|secrets?|keychain|vault|payments?|private[-_ ]?key)/i
// Only a static reader is executed. It reads an existing file as bytes into
// an isolated Python interpreter. SQLite itself never opens the source path.
const reader = String.raw`
import json, sys, sqlite3, re, math
filename, table, offset, action=sys.argv[1:]
offset=int(offset)
if not hasattr(sqlite3.Connection,'deserialize'): sys.exit(88)
with open(filename,'rb') as f:
    raw=f.read(64*1024*1024+1)
if len(raw)>64*1024*1024 or not raw.startswith(b'SQLite format 3\x00'): sys.exit(89)
db=sqlite3.connect(':memory:')
db.deserialize(raw)
db.execute('PRAGMA trusted_schema=OFF')
db.execute('PRAGMA query_only=ON')
if hasattr(db,'setlimit'):
    db.setlimit(sqlite3.SQLITE_LIMIT_LENGTH,4*1024*1024)
    db.setlimit(sqlite3.SQLITE_LIMIT_SQL_LENGTH,1024*1024)
def hidden(v):
    return len(v)>150 or bool(re.search(r'[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]|pass(?:word|wd)|pwd|credential|cookie|login|oauth|token|secret|authenticat|vault|keychain|payment|api[_ -]?key|private[_ -]?key|密码|密钥|验证码',v,re.I))
def quote(v):return '"'+v.replace('"','""')+'"'
def clean(v):
    if isinstance(v,bytes):return '[BLOB '+str(len(v))+']'
    if isinstance(v,str):return v[:160]+('…' if len(v)>160 else '')
    if (isinstance(v,int) and abs(v)>2**53-1) or (isinstance(v,float) and not math.isfinite(v)):return str(v)
    return v
names=sorted([r[1] for r in db.execute('PRAGMA main.table_list') if r[0]=='main' and r[2]=='table' and not r[1].startswith('sqlite_') and not hidden(r[1])])
result={'offset':offset,'readOnly':True,'filtered':True}
if action=='tables':
    result['tables']=names[offset:offset+60]
    result['nextOffset']=offset+60 if len(names)>offset+60 else None
else:
    if table not in names:sys.exit(90)
    cols=[x for x in db.execute('select name,type,"notnull",pk from pragma_table_info(?)',(table,)) if not hidden(x[0])]
    result['table']=table
    if action=='columns':
        result['columns']=[{'name':x[0],'type':str(x[1])[:40],'notNull':bool(x[2]),'key':x[3]} for x in cols[offset:offset+40]]
        result['nextOffset']=offset+40 if len(cols)>offset+40 else None
    elif action=='sample':
        if not cols:sys.exit(90)
        columns=[x[0] for x in cols[:12]]
        result['columns']=columns
        result['moreColumns']=len(cols)>12
        q='SELECT '+','.join(map(quote,columns))+' FROM main.'+quote(table)+' LIMIT 11 OFFSET ?'
        rows=db.execute(q,(offset,)).fetchall()
        result['rows']=[[clean(x) for x in row] for row in rows[:10]]
        result['nextOffset']=offset+10 if len(rows)>10 else None
db.close()
print(json.dumps(result,ensure_ascii=True,allow_nan=False))
`
function fingerprint(loc, file) {
  guard(loc.resolve(file) === file, '数据源位置已更改')
  const s = lstatSync(file, { bigint: true })
  guard(s.isFile() && s.size > 0 && s.size <= 67108864n, '仅支持 64 MiB 以内的独立 SQLite 数据库')
  for (const suffix of ['-wal', '-shm', '-journal']) {
    guard(
      !lstatSync(file + suffix, { throwIfNoEntry: false }),
      '数据库正在使用或有独立日志。请关闭写入程序并提供一致的独立备份。',
    )
  }
  return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join('/')
}
function python(cwd) {
  for (const name of process.platform === 'win32' ? ['python', 'python3'] : ['python3', 'python']) {
    try {
      const file = locate(name, cwd)
      if (process.platform !== 'win32' || /\.exe$/i.test(file)) return file
    } catch {}
  }
  throw new DeskError('只读数据库检查需要可用的 Python 3.11+ 和 sqlite3 模块')
}
export function databasePlan(loc, a) {
  const path = loc.resolve(a.path),
    table = a.table ?? '',
    offset = a.offset ?? 0,
    action = a.operation
  guard(
    /\.(?:sqlite3?|db|db3)$/i.test(path) && !sensitive.test(basename(path)),
    '请指定普通的本机 SQLite 文件',
  )
  guard(
    ['tables', 'columns', 'sample'].includes(action) &&
      Number.isSafeInteger(offset) &&
      offset >= 0 &&
      offset <= 1000000,
    '请选择表、字段或记录，起点为非负整数',
  )
  guard(
    typeof table === 'string' &&
      table.length <= 150 &&
      !/[\0-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(table) &&
      (action === 'tables' ? !table : !!table && !sensitive.test(table)),
    '请先查询普通数据表，再使用完整表名',
  )
  const origin = fingerprint(loc, path)
  const exe = python(loc.cwd)
  return {
    path,
    table,
    offset,
    display:
      path +
      '\n表 ' +
      JSON.stringify(table) +
      '，从第 ' +
      (offset + 1) +
      ' 条开始查看最多 10 条记录\n只读程序 ' +
      exe,
    async read(signal) {
      signal.throwIfAborted()
      guard(
        origin === fingerprint(loc, path) && python(loc.cwd) === exe,
        '文件或解释器已更改，请重新检查',
      )
      let data
      try {
        const { stdout } = await exec(
          exe,
          ['-I', '-S', '-c', reader, path, table, String(offset), action],
          {
            shell: false,
            windowsHide: true,
            cwd: dirname(exe),
            env: commandEnv(),
            timeout: 10000,
            signal,
            maxBuffer: 512 * 1024,
            encoding: 'utf8',
          },
        )
        data = JSON.parse(stdout, (_k, v) => (typeof v === 'string' ? redactOutput(v) : v))
      } catch (e) {
        signal.throwIfAborted()
        if (e.code === 88) throw new DeskError('需要带 sqlite3.deserialize 的 Python 3.11+')
        if (e.code === 90) throw new DeskError('数据表不存在、受保护或没有可显示的列')
        throw new DeskError(
          '不能读取此独立 SQLite 文件。请提供关闭写入且可用的备份，核对 Python 3.11+ 环境。',
        )
      }
      guard(origin === fingerprint(loc, path), '读取期间数据库发生变化，已丢弃本次结果')
      return { path: loc.label(path), ...data }
    },
  }
}
