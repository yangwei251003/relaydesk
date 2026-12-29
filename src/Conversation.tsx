import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import Markdown from 'react-markdown'
import gfm from 'remark-gfm'
import { createPatch } from 'diff'
import {
  Check,
  ChevronRight,
  FileCheck,
  FolderPlus,
  Terminal,
  ShieldCheck,
  CheckCircle2,
  Circle,
  Info,
  ArrowDown,
} from 'lucide-react'
import { CopyButton, FileIcon, Modal, Logo, spin } from './visual'
import { GeneratedImage } from './GeneratedImage'
import type { Message } from './types'
import type { Desk } from './useDesk'

function CodeBlock({ children }: { children?: ReactNode }) {
  const r = useRef<HTMLPreElement>(null)
  const [text, set] = useState('')
  useEffect(() => set(r.current?.innerText || ''), [children])
  return (
    <div className="codeblock">
      <div>
        <span>代码</span>
        <CopyButton text={text} />
      </div>
      <pre ref={r}>{children}</pre>
    </div>
  )
}
export function Patch({ diff }: { diff: string }) {
  // File name is already shown in Unicode in the change card.
  if (diff.startsWith('Index: ') && diff.includes('\n@@ ')) diff = diff.slice(diff.indexOf('\n@@ ') + 1)
  return (
    <pre className="patch">
      {diff
        .split('\n')
        .slice(0, 1500)
        .map((s, i) => (
          <span
            key={i}
            className={
              s.startsWith('@@') ? 'hunk' : s.startsWith('+') ? 'add' : s.startsWith('-') ? 'del' : ''
            }
          >
            {s || ' '}
            {'\n'}
          </span>
        ))}
      {diff.split('\n').length > 1500 && '仅预览前 1500 行'}
    </pre>
  )
}
function LocalResult({ d, path, compact = false }: { d: Desk; path: string; compact?: boolean }) {
  return (
    <div className={'local-result' + (compact ? ' compact-actions' : '')}>
      {!compact && (
        <button title={path} onClick={() => d.showFile(path)}>
          <FileIcon name={path} />
          <span>{path}</span>
        </button>
      )}
      <button onClick={() => d.showFile(path)}>预览</button>
      {d.native && (
        <>
          <button onClick={() => d.openItem(path, 'open')}>打开文件</button>
          <button onClick={() => d.openItem(path, 'reveal')}>打开所在文件夹</button>
        </>
      )}
    </div>
  )
}
function Bubble({ item, open, d }: { item: Message; open: (id: string) => void; d: Desk }) {
  if (item.generated) return <GeneratedImage key={item.generated.id} img={item.generated} d={d} />
  if (item.role === 'user')
    return (
      <div className="user-block">
        {item.steer && <small className="steer-note">已补充到运行中的任务</small>}
        {!!item.files?.length && (
          <div className="attachments">
            {item.files.map((f, i) =>
              f.id ? (
                <button type="button" key={i} title="查看本地附件" onClick={() => open(f.id!)}>
                  <FileIcon name={f.name} />
                  <span>{f.name}</span>
                </button>
              ) : (
                <span className="tag" key={i}>
                  <FileIcon name={f.name} />
                  {f.name}
                </span>
              ),
            )}
          </div>
        )}
        <div className="user-msg">{item.text}</div>
      </div>
    )
  if (item.role === 'event')
    return (
      <div className="activity">
        <Info size={15} />
        {item.text}
      </div>
    )
  if (item.role === 'activity') {
    if (item.undo)
      return (
        <div className="activity">
          {item.text}
          {d.computer && (
            <button
              className="restore-file"
              disabled={d.busy}
              onClick={() =>
                d.ensure(
                  '恢复原文件？',
                  '保留同名文件，不会覆盖。将从恢复目录还原已核对的副本。',
                  '恢复',
                  () => d.send({ type: 'restoreFile', scope: d.project?.path, ...item.undo }),
                )
              }
            >
              恢复文件
            </button>
          )}
        </div>
      )
    if (item.command)
      return (
        <details className="run-command">
          <summary>
            <Terminal size={15} />
            <code>
              {item.command.replace(
                /^"?[^"\r\n]*?(?:powershell|pwsh)(?:\.exe)?"?\s+(?:-NoProfile\s+)?-Command\s+/i,
                '',
              )}
            </code>
            <small>
              {item.code === 0 ? '成功' : item.code == null ? '结束' : '退出码 ' + item.code}
            </small>
          </summary>
          <pre>
            {(item.cwd ? item.cwd + '\n' : '') + item.command + '\n\n' + (item.output || '无输出')}
          </pre>
          {d.native && item.logId && (
            <button className="log-open" onClick={() => d.readLog(item.logId!)}>
              分段查看日志
            </button>
          )}
        </details>
      )
    if (item.outputs)
      return (
        <div className="local-results">
          <small>{item.text}</small>
          {item.outputs.map((path) => (
            <LocalResult d={d} key={path} path={path} />
          ))}
        </div>
      )
    if (item.changes)
      return (
        <div className="task-changes">
          {item.changes.map((f, i) =>
            f.folder ? (
              <div key={i} className="folder-output">
                <FolderPlus size={16} />
                <span>{f.path}</span>
                {d.native && d.project && d.role === 'client' && (
                  <button onClick={() => d.openItem(f.path, 'open')}>打开文件夹</button>
                )}
              </div>
            ) : (
              <div key={i}>
                <details>
                  <summary>
                    <FileCheck size={15} />
                    <span>{f.path}</span>
                    <ChevronRight size={14} />
                  </summary>
                  {f.diff ? <Patch diff={f.diff} /> : <p>已应用更改</p>}
                </details>
                {!!d.project && d.role !== 'owner' && <LocalResult d={d} path={f.path} compact />}
              </div>
            ),
          )}
        </div>
      )
    if (item.steps)
      return (
        <div className="steps">
          {item.steps.map((s, i) => (
            <div key={i}>
              {s.status === 'completed' ? (
                <CheckCircle2 />
              ) : s.status === 'inProgress' ? (
                spin
              ) : (
                <Circle />
              )}
              {s.step}
            </div>
          ))}
        </div>
      )
    return (
      <div className="activity">
        <Check size={14} />
        {item.text}
      </div>
    )
  }
  return (
    <div className="answer">
      <Markdown
        remarkPlugins={[gfm]}
        components={{
          a: ({ href, children }) =>
            href && /^https?:\/\//i.test(href) ? (
              <a href={href} target="_blank" rel="noreferrer noopener">
                {children}
              </a>
            ) : d.project && href && !/^(?:\/|#|[a-z]+:)/i.test(href) && !href.includes('..') ? (
              <button
                className="local-path"
                onClick={() => {
                  try {
                    void d.showFile(decodeURIComponent(href.split('#')[0]).replace(/^\.\//, ''))
                  } catch {
                    d.notify('文件链接格式有误')
                  }
                }}
              >
                {children}
              </button>
            ) : (
              <span>{children}</span>
            ),
          img: ({ alt }) => <span>{alt || '图片'}</span>,
          pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
          table: ({ children }) => (
            <div className="table-wrap">
              <table>{children}</table>
            </div>
          ),
        }}
      >
        {item.text}
      </Markdown>
      <div className="answer-actions">
        <CopyButton text={item.text} />
      </div>
    </div>
  )
}
function Duration({ start }: { start: number }) {
  const [v, set] = useState(0)
  useEffect(() => {
    const t = setInterval(() => set(Math.floor((Date.now() - start) / 1000)), 1000)
    return () => clearInterval(t)
  }, [start])
  return (
    <span className="duration">
      {v >= 60 ? Math.floor(v / 60) + '分 ' : ''}
      {v % 60}秒
    </span>
  )
}
export function Conversation({ d }: { d: Desk }) {
  const ref = useRef<HTMLDivElement>(null)
  const thread = useRef<HTMLDivElement>(null)
  const [down, setDown] = useState(false)
  const atEnd = useRef(true)
  const scroll = () => {
    const el = ref.current
    if (el) {
      el.scrollTop = el.scrollHeight
      atEnd.current = true
      setDown(false)
    }
  }
  useLayoutEffect(() => {
    scroll()
  }, [d.chat?.id])
  useLayoutEffect(() => {
    if (atEnd.current) scroll()
  }, [d.chat?.messages, d.busy, d.phase, d.recovery, d.queue])
  useLayoutEffect(() => {
    // The composer, queue and delayed previews can all resize independently.
    // Leave the user's reading position alone when they scroll up.
    const el = ref.current
    if (!el || !thread.current) return
    const resize = new ResizeObserver(() => {
      if (atEnd.current && el.clientHeight) el.scrollTop = el.scrollHeight
    })
    resize.observe(el)
    resize.observe(thread.current)
    return () => resize.disconnect()
  }, [])
  return (
    <section
      className="conversation"
      ref={ref}
      onScroll={() => {
        const el = ref.current!
        if (!el.clientHeight) return
        atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 90
        setDown(!atEnd.current)
      }}
    >
      <div className="thread" ref={thread}>
        {d.chat?.messages.map((m, i) => (
          <Bubble key={i} item={m} open={d.viewAttachment} d={d} />
        ))}
        {d.busy && d.liveLog && (
          <div className="live-output">
            <button className="log-open" onClick={() => d.readLog(d.liveLog!.id)}>
              <Terminal size={13} /> {d.liveLog.program} · 已收到 {d.liveLog.count.toLocaleString()}{' '}
              个字符
            </button>
            <pre>{d.liveLog.tail.slice(-1200)}</pre>
          </div>
        )}
        {d.busy && (
          <div className="activity thinking" aria-live="polite">
            <Logo size={18} />
            <span>{d.busyText}</span>
            <Duration start={d.clock} />
            <button type="button" className="inspect-run" onClick={d.checkTask}>
              检查进度
            </button>
          </div>
        )}
        {d.busy && (d.phase || d.recovery) && (
          <div className="progress-hint" role="status">
            {d.recovery || d.phase}
          </div>
        )}
        {!d.busy && d.chat?.unconfirmed && (
          <div className="progress-hint incomplete-turn" role="status">
            上一轮未收到结束回执。请先检查原窗口、文件或终端输出。工作台不会自动重跑。
          </div>
        )}
        {!d.busy && !!d.chat?.usage && (
          <div className="usage">本地统计 · {d.chat.usage.toLocaleString()} Tokens</div>
        )}
      </div>
      {down && (
        <button
          className={d.busy ? 'jump icon follow-run' : 'jump icon'}
          title="滚动到底部"
          onClick={scroll}
        >
          {d.busy && (d.recovery ? '正在恢复连接' : '查看当前进度')}
          <ArrowDown size={16} />
        </button>
      )}
    </section>
  )
}
export function ApprovalDialog({ d }: { d: Desk }) {
  const a = d.approval!,
    p = a.proposal
  const [answers, set] = useState<Record<string, { answers: string[] }>>({})
  const [all, show] = useState(false)
  const [sending, setSending] = useState(false)
  const submit = (ok: boolean) => {
    if (sending) return
    setSending(true)
    void d.answer(ok, ok ? answers : {})
  }
  const canEnable =
    d.canTrust && !d.trusted && d.chat?.mode === 'agent' && (p || (d.native && a.kind === 'approval'))
  const missing = a.questions?.some((q) => q.required && !answers[q.id]?.answers[0]?.trim())
  const diff = p && !p.folder ? createPatch(p.path, p.previous || '', p.next) : ''
  return (
    <Modal
      title={
        p
          ? p.folder
            ? '确认创建文件夹'
            : p.previous === null
              ? '确认新建文件'
              : '审阅更改'
          : a.kind === 'approval'
            ? '本机操作需要确认'
            : a.kind === 'plugin'
              ? '确认插件请求'
              : a.kind === 'network'
                ? '允许当前任务联网？'
                : 'Codex 有问题需要你回答'
      }
      close={() => submit(false)}
      wide={!!p && !p.folder}
    >
      <div className="modal-body approval">
        {p ? (
          <>
            <div className="row path">
              {p.folder ? <FolderPlus size={19} /> : <FileCheck size={19} />}
              {p.path}
            </div>
            {!p.folder && (
              <>
                {all ? <pre className="text-preview">{p.next}</pre> : <Patch diff={diff} />}
                <button className="text-button" onClick={() => show(!all)}>
                  {all ? '查看差异' : '查看完整新内容'}
                </button>
              </>
            )}
            <p className="hint">仅修改当前设备上的「{d.project?.name}」。写入后会读回文件核对内容。</p>
          </>
        ) : a.kind === 'approval' ? (
          <>
            <p>{a.reason}</p>
            <pre className="text-preview">{a.command || '文件写入申请'}</pre>
            {a.cwd && <p className="hint">运行目录 {a.cwd}</p>}
            {a.network && <p>访问地址 {a.network}</p>}
            <p className="warning">仅允许你信任的命令和操作。选择「允许一次」只对当前操作有效。</p>
          </>
        ) : a.kind === 'network' ? (
          <>
            <p>{a.reason}</p>
            <p className="hint">{a.cwd}</p>
            <p className="warning">
              此授权适用于当前轮次的网络访问，直到该轮结束。不会授予额外的文件系统权限。
            </p>
          </>
        ) : (
          <>
            {a.kind === 'plugin' && (
              <>
                <strong>{a.server}</strong>
                <p>{a.reason}</p>
                <p className="warning">
                  仅确认你主动发起的操作。填写的内容会发给这个插件，请勿输入密码或密钥。
                </p>
              </>
            )}
            {a.questions?.map((q) => (
              <label className="field" key={q.id}>
                {q.question}
                {q.help && <small>{q.help}</small>}
                {q.options?.map((opt) => (
                  <button
                    key={opt.label}
                    className="secondary"
                    title={opt.description}
                    onClick={() => set((x) => ({ ...x, [q.id]: { answers: [opt.label] } }))}
                  >
                    {opt.label}
                  </button>
                ))}
                <input
                  autoComplete="off"
                  maxLength={2048}
                  type={['integer', 'number'].includes(q.type || '') ? 'number' : 'text'}
                  value={answers[q.id]?.answers[0] || ''}
                  onChange={(e) => set((x) => ({ ...x, [q.id]: { answers: [e.target.value] } }))}
                />
              </label>
            ))}
          </>
        )}
        {canEnable && (
          <p className="hint trust-hint">
            {d.native
              ? '完全访问会自动运行后续代码、命令和选中的插件，程序可能联网并访问项目外文件。'
              : '完全访问会自动应用此项目后续的文件和代码修改。'}
            仅限本窗口，切换项目或断开后失效。
          </p>
        )}
      </div>
      <footer className="actions" style={{ flexWrap: 'wrap' }}>
        <button className="secondary" onClick={() => submit(false)}>
          拒绝
        </button>
        {canEnable && (
          <button className="secondary" disabled={sending} onClick={d.acceptAndTrust}>
            <ShieldCheck size={16} />
            允许并开启完全访问
          </button>
        )}
        <button className="primary" disabled={sending || missing} onClick={() => submit(true)}>
          <ShieldCheck size={16} />
          {p
            ? '应用更改'
            : a.kind === 'approval'
              ? '允许一次'
              : a.kind === 'plugin'
                ? '确认提交'
                : a.kind === 'network'
                  ? '允许本轮联网'
                  : '提交回答'}
        </button>
      </footer>
    </Modal>
  )
}
