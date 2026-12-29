import { placeName } from './Computer'
import { useEffect, useState, useRef, type ReactNode } from 'react'
import {
  Archive,
  ArrowUp,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  FilePlus2,
  Files,
  Folder,
  FolderClosed,
  FolderOpen,
  FolderPlus,
  GitBranch,
  ImagePlus,
  Keyboard,
  Layers,
  LockKeyhole,
  Monitor,
  PanelLeft,
  PanelRight,
  Paperclip,
  Pencil,
  Pin,
  Plus,
  Puzzle,
  RefreshCw,
  Search,
  Settings2,
  ShieldCheck,
  Square,
  SquarePen,
  Terminal,
  Trash2,
  X,
  Download,
  FileSearch2,
  BookOpen,
  MessageSquare,
  Link2,
  LayoutGrid,
} from 'lucide-react'
import { useDesk, type Desk } from './useDesk'
import { FileIcon, Hero, Logo, spin } from './visual'
import type { Chat, Mode, TreeEntry } from './types'
import { modes, efforts } from './options'
import { timeAgo, cleanError } from './data'
import { projectZip } from './files'
import { Conversation, ApprovalDialog } from './Conversation'
import { Dialogs } from './Dialogs'

import type { Pane } from './Workspaces'
export function App({ pane }: { pane: Pane }) {
  const d = useDesk(pane)
  const [online, setOnline] = useState(navigator.onLine)
  useEffect(() => {
    const update = () => setOnline(navigator.onLine)
    window.addEventListener('online', update)
    window.addEventListener('offline', update)
    return () => {
      window.removeEventListener('online', update)
      window.removeEventListener('offline', update)
    }
  }, [])
  if (!pane.visible) return null
  return (
    <div
      className={
        'app ' +
        (d.prefs.collapsed ? 'closed ' : '') +
        (d.mobile ? 'mobile ' : '') +
        (d.showFiles ? 'previewing' : '')
      }
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault()
          d.setDrag(true)
        }
      }}
      onDrop={(e) => {
        e.preventDefault()
        d.setDrag(false)
        void d.attach([...e.dataTransfer.files])
      }}
    >
      {d.mobile && <div className="dim" onClick={() => d.setMobile(false)} />}
      <Sidebar d={d} />
      <main className={'work ' + (d.chat ? 'in-chat' : 'new-chat')}>
        <header className="topbar">
          <button
            className="icon sidebar-open"
            title="展开侧栏"
            aria-label="展开侧栏"
            onClick={() => {
              d.config({ collapsed: false })
              if (window.innerWidth <= 780) d.setMobile(true)
            }}
          >
            <PanelLeft />
          </button>
          <button className="breadcrumb" onClick={() => d.modal('project')}>
            <FolderClosed size={16} />
            <strong>{d.project?.name || '选择项目'}</strong>
            <ChevronDown size={14} />
          </button>
          {d.chat && (
            <>
              <span className="slash">/</span>
              <span className="crumb-title">{d.chat.title}</span>
            </>
          )}
          <div className="stretch" />
          {!online ? (
            <span className="muted">网络已断开</span>
          ) : (
            !!d.recovery && (
              <span className="muted" role="status">
                正在恢复连接
              </span>
            )
          )}
          {d.connected && d.parallel && (
            <>
              <button
                className="icon"
                aria-label="并行新对话"
                title="并行新对话 · Ctrl Alt T"
                onClick={d.newTab}
              >
                <SquarePen size={17} />
              </button>
              <button
                className="icon pop-window"
                aria-label="在新窗口打开"
                title="在新窗口打开"
                onClick={d.openWindow}
              >
                <ArrowUpRight size={17} />
              </button>
            </>
          )}
          {__HOST_UI__ && d.role === 'owner' ? (
            <button className="top-link" title="管理设备" onClick={() => d.modal('admin')}>
              <Monitor size={16} />
              <span>设备管理</span>
              {!!d.pendingCount && <b className="count">{d.pendingCount}</b>}
            </button>
          ) : !d.connected ? (
            <button className="primary compact" onClick={() => d.modal('connect')}>
              {d.status === 'connecting' ? spin : <Link2 size={15} />}
              {d.status === 'pending'
                ? '等待确认'
                : d.retrying
                  ? '正在重连'
                  : d.status === 'connecting'
                    ? '连接中'
                    : '连接主机'}
            </button>
          ) : (
            <button className="top-link" title="连接信息" onClick={() => d.modal('device')}>
              <span className="dot on" />
              <span>
                {d.device?.name || '已连接'}
                {d.route === 'direct' ? ' · 直连' : d.route === 'relay' ? ' · 中继' : ''}
              </span>
            </button>
          )}
          {d.project && (
            <button
              className="icon"
              title="项目记忆"
              aria-label="项目记忆"
              onClick={() => d.modal('memory')}
            >
              <BookOpen size={17} />
            </button>
          )}
          <i className="divider" />
          <button
            className={'icon ' + (d.showFiles ? 'selected' : '')}
            title="项目文件"
            aria-label="项目文件"
            onClick={() => (d.project ? d.setShowFiles(!d.showFiles) : d.modal('project'))}
          >
            <PanelRight size={18} />
          </button>
        </header>
        {d.chat ? (
          <Conversation d={d} />
        ) : (
          <section className="welcome">
            <Hero />
            <h1>{d.project ? '接下来做什么？' : '今天想做点什么？'}</h1>
            <div className="place-choices">
              <button className="project-invite" onClick={() => d.modal('project')}>
                <FolderOpen size={17} />
                <span>{d.project?.name || '打开本机项目'}</span>
                <ChevronDown size={15} />
              </button>
              {d.canComputer && (
                <button className="project-invite" onClick={() => d.modal('computer')}>
                  <Monitor size={16} />
                  {d.computer ? '本机访问已开启' : '使用这台电脑'}
                  <ChevronRight size={14} />
                </button>
              )}
            </div>
          </section>
        )}
        <div className="write-area">
          {(!!d.queue.length || d.steering) && <Queue d={d} />}
          <Composer d={d} />
          {!d.chat ? (
            <div className="prompts">
              <button
                onClick={() =>
                  suggest(
                    d,
                    '请帮我了解这个项目。先梳理目录、技术栈和程序入口，再列出本机启动步骤。',
                    'ask',
                  )
                }
              >
                <BookOpen />
                了解项目
              </button>
              <button
                onClick={() =>
                  suggest(
                    d,
                    '请检查这个项目中的潜在问题，按影响排序，给出对应文件和修复建议。',
                    'review',
                  )
                }
              >
                <FileSearch2 />
                审查代码
              </button>
              <button
                onClick={() =>
                  suggest(
                    d,
                    '帮我规划一个新功能，先列出需要确认的需求、实现步骤和验收标准。\\n\\n功能是：'.replaceAll(
                      '\\n',
                      '\n',
                    ),
                    'plan',
                  )
                }
              >
                <Layers />
                规划功能
              </button>
            </div>
          ) : (
            <div className="footnote">
              {d.native
                ? (__HOST_UI__ && d.role === 'owner' ? '主机 Codex · ' : '本机执行 · ') +
                  (d.mode === 'agent'
                    ? d.computer
                      ? '本机访问'
                      : d.trusted
                        ? '完全访问'
                        : '项目写入'
                    : '只读模式')
                : d.mode !== 'agent'
                  ? '当前设备保存对话 · 只读模式'
                  : d.trusted
                    ? '当前设备保存对话 · 项目内修改自动审批'
                    : '当前设备保存对话 · 文件修改需要确认'}
            </div>
          )}
        </div>
        {!d.chat && (
          <footer className="statusbar">
            <button onClick={() => d.modal('device')}>
              <Monitor size={14} />
              {__HOST_UI__ && d.role === 'owner'
                ? '主机 Codex'
                : d.native
                  ? '副机工作台'
                  : '浏览器工作区'}
              <ChevronDown size={12} />
            </button>
            <span className="side-rule"></span>
            <button onClick={() => (d.canTrust ? d.changeAccess() : d.modal('settings'))}>
              <ShieldCheck size={14} />
              {d.mode === 'agent'
                ? d.computer
                  ? '本机访问'
                  : d.trusted
                    ? '完全访问'
                    : '按需审批'
                : '只读'}
            </button>
            <div className="stretch" />
            <button title="快捷键" onClick={() => d.modal('shortcuts')}>
              <Keyboard size={16} />
            </button>
          </footer>
        )}
      </main>
      {d.showFiles && d.project && <FilesPane d={d} />}
      {d.dialog && <Dialogs d={d} />}
      {d.approval && <ApprovalDialog d={d} key={d.approval.id} />}
      {d.toast && !d.dialog && !d.approval && (
        <div className="toast" role="status">
          {d.toast}
        </div>
      )}
      {d.drag && (
        <div className="dropzone" onDragLeave={() => d.setDrag(false)}>
          <Paperclip size={30} />
          松开以添加附件
        </div>
      )}
    </div>
  )
}
function suggest(d: Desk, prompt: string, mode: Mode) {
  d.setMode(mode)
  d.setDraft(prompt)
  d.composer.current?.focus()
}
function Sidebar({ d }: { d: Desk }) {
  const [menu, setMenu] = useState('')
  const visible = d.chats
    .filter((c) => !!c.archived === d.archived)
    .sort((a, b) => b.updated - a.updated)
  const list = (a: Chat[]) =>
    a.map((c) => (
      <div key={c.id} className={'side-row chatrow ' + (c.id === d.chat?.id ? 'chosen' : '')}>
        <button className="side-button" title={c.title} onClick={() => d.openChat(c)}>
          {c.pinned ? (
            <Pin size={14} />
          ) : c.id === d.chat?.id && d.busy ? (
            spin
          ) : (
            <MessageSquare size={14} />
          )}
          <span>{c.title}</span>
          <em>
            {timeAgo(c.updated).replace(' 分钟前', 'm').replace(' 小时前', 'h').replace(' 天前', 'd')}
          </em>
        </button>
        <button
          className="icon small more"
          title="对话选项"
          aria-label="对话选项"
          disabled={d.busy}
          onClick={() => setMenu(menu === c.id ? '' : c.id)}
        >
          <Ellipsis size={16} />
        </button>
        {menu === c.id && (
          <Popup onClose={() => setMenu('')} cls="side-pop">
            <button onClick={() => d.beginRename(c)}>
              <Pencil />
              重命名
            </button>
            <button onClick={() => void d.editChat(c.id, { pinned: !c.pinned })}>
              <Pin />
              {c.pinned ? '取消置顶' : '置顶'}
            </button>
            <button
              onClick={() => {
                void d.editChat(c.id, { archived: !c.archived }).then((ok) => {
                  if (ok && c.id === d.chat?.id) d.resetChat()
                })
              }}
            >
              <Archive />
              {c.archived ? '恢复对话' : '归档'}
            </button>
            <button className="danger-text" onClick={() => d.removeChat(c)}>
              <Trash2 />
              删除
            </button>
          </Popup>
        )}
      </div>
    ))
  const status = d.connected
    ? '已连接'
    : d.status === 'connecting'
      ? '连接中'
      : d.status === 'pending'
        ? '待确认'
        : d.status === 'offline'
          ? '连接断开'
          : '未连接'
  return (
    <aside className="sidebar">
      <div className="brand">
        <Logo size={24} />
        <span>Relaydesk</span>
        <div className="stretch" />
        <button
          className="icon"
          aria-label="收起侧栏"
          title="收起侧栏"
          onClick={() => {
            if (d.mobile) d.setMobile(false)
            else d.config({ collapsed: true })
          }}
        >
          <PanelLeft size={18} />
        </button>
      </div>
      <nav className="quick">
        <button className={'side-button ' + (!d.chat ? 'active' : '')} onClick={d.resetChat}>
          <SquarePen />
          新建对话<kbd>Ctrl Alt N</kbd>
        </button>
        <button className="side-button" onClick={() => d.modal('search')}>
          <Search />
          搜索<kbd>Ctrl K</kbd>
        </button>
        <button className="side-button" onClick={() => d.modal('extensions')}>
          <LayoutGrid />
          技能与插件
        </button>
      </nav>
      <div className="side-scroll">
        {!!visible.filter((c) => c.pinned).length && (
          <>
            <div className="category">已置顶</div>
            {list(visible.filter((c) => c.pinned))}
          </>
        )}
        <div className="category">
          项目
          <div className="stretch" />
          <button
            className="icon small"
            title="添加项目"
            aria-label="添加项目"
            onClick={() => d.modal('project')}
          >
            <Plus size={16} />
          </button>
        </div>
        {d.projects.length ? (
          d.projects.map((p) => (
            <div className={'side-row ' + (p.id === d.project?.id ? 'chosen' : '')} key={p.id}>
              <button
                className="side-button"
                title={p.path || p.name}
                onClick={() => d.chooseProject(p)}
              >
                {p.id === d.project?.id ? <FolderOpen /> : <Folder />}
                <span>{p.name}</span>
              </button>
              <button
                className="icon small more"
                aria-label="移除项目"
                disabled={d.busy}
                onClick={() => d.removeProject(p)}
              >
                <X size={14} />
              </button>
            </div>
          ))
        ) : (
          <button className="side-button muted" onClick={() => d.modal('project')}>
            <FolderPlus />
            添加项目
          </button>
        )}
        <div className="category">
          {d.archived ? '已归档' : '最近对话'}
          <div className="stretch" />
          <button
            className={'icon small ' + (d.archived ? 'selected' : '')}
            title={d.archived ? '查看最近对话' : '查看归档'}
            onClick={() => d.setArchived(!d.archived)}
          >
            <Archive size={15} />
          </button>
        </div>
        {list(visible.filter((c) => !c.pinned))}
        {!visible.length && (
          <div className="no-chats">{d.archived ? '还没有归档的对话' : '对话会保存在这台设备上'}</div>
        )}
      </div>
      <div className="sidebar-bottom">
        {!d.native && (
          <button className="side-button native-download" onClick={() => d.modal('download')}>
            <Download />
            使用副机工作台
            <ArrowUpRight className="trailing" />
          </button>
        )}
        <div className="device-row">
          <button
            className="device"
            onClick={() =>
              d.modal(__HOST_UI__ && d.role === 'owner' ? 'admin' : d.connected ? 'device' : 'connect')
            }
          >
            <span className="avatar">
              <Monitor size={18} />
              <span className={'dot ' + (d.connected ? 'on' : '')} />
            </span>
            <span className="device-copy">
              <strong>
                {__HOST_UI__ && d.role === 'owner' ? '主机管理台' : d.device?.name || '我的设备'}
              </strong>
              <small>
                {status}
                {d.connected ? ' · ' + (d.native ? '本机环境' : '网页模式') : ''}
              </small>
            </span>
          </button>
          <button className="icon" aria-label="设置" title="设置" onClick={() => d.modal('settings')}>
            <Settings2 size={18} />
          </button>
        </div>
      </div>
    </aside>
  )
}
export function Popup({
  onClose,
  children,
  cls = '',
}: {
  onClose: () => void
  children: ReactNode
  cls?: string
}) {
  const elem = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const outside = (e: PointerEvent) => {
      if (!elem.current?.parentElement?.contains(e.target as Node)) onClose()
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('pointerdown', outside)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('pointerdown', outside)
      window.removeEventListener('keydown', key)
    }
  })
  return (
    <div
      className={'popup ' + cls}
      ref={elem}
      onClick={(e) => {
        if ((e.target as Element).closest('button')) onClose()
      }}
    >
      {children}
    </div>
  )
}
function Queue({ d }: { d: Desk }) {
  return (
    <section className="upcoming" aria-label="下一步">
      {d.steering && (
        <div>
          {spin}
          <span>正在补充 · {d.steering.draft}</span>
        </div>
      )}
      {!!d.queue.length && (
        <>
          <div>
            <strong>
              {d.paused ? '队列已暂停' : '接下来'} · {d.queue.length}
            </strong>
            <div className="stretch" />
            <button onClick={() => d.setPaused(!d.paused)} disabled={!d.connected}>
              {d.paused ? '继续发送' : '暂停队列'}
            </button>
          </div>
          {d.queue.map((item, i) => (
            <div key={item.id}>
              <span title={item.draft}>
                {i + 1}. {item.draft || '分析附件'}
                {item.files.length ? ' · ' + item.files.length + ' 个附件' : ''}
              </span>
              {i > 0 && (
                <button onClick={() => d.earlier(i)} aria-label="上移消息" title="上移">
                  <ArrowUp size={13} />
                </button>
              )}
              <button onClick={() => d.editQueued(i)} aria-label="编辑排队消息" title="编辑">
                <Pencil size={13} />
              </button>
              <button onClick={() => d.removeQueued(i)} aria-label="移除排队消息" title="移除">
                <X size={14} />
              </button>
            </div>
          ))}
        </>
      )}
    </section>
  )
}
function Composer({ d }: { d: Desk }) {
  const [pop, setPop] = useState('')
  const file = useRef<HTMLInputElement>(null)
  const icon = modes.find((x) => x.id === d.mode) || modes[0]
  const toggle = (key: string) => setPop((p) => (p === key ? '' : key))
  const close = () => setPop('')
  useEffect(() => {
    const e = d.composer.current
    if (e) {
      e.style.height = 'auto'
      e.style.height = Math.min(200, e.scrollHeight) + 'px'
    }
  }, [d.draft, d.chat?.id])
  const choose = (value: string) => {
    if (file.current) {
      file.current.accept = value
      file.current.click()
    }
  }
  const buttonReady = !d.preparing && (!!d.draft.trim() || d.files.length > 0)
  return (
    <div className="composer">
      <input
        ref={file}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          void d.attach([...(e.target.files || [])])
          e.target.value = ''
        }}
      />
      {d.preparing && (
        <div className="activity" role="status">
          {spin} 正在本机处理附件{d.preparingInfo}
        </div>
      )}
      {(!!d.picked.length || !!d.files.length || d.windowPick) && (
        <div className="attachments">
          {d.windowPick && (
            <button
              onClick={d.clearWindow}
              aria-label="移除本机窗口"
              title={'仅本次任务 · ' + d.windowPick.title}
            >
              <Monitor size={14} />
              <span>本次窗口 · {d.windowPick.title}</span>
              <X size={13} />
            </button>
          )}
          {d.files.map((f, i) => (
            <button
              key={i}
              title={'移除 ' + f.name}
              onClick={() => d.setFiles((a) => a.filter((_, j) => j !== i))}
            >
              {f.kind === 'image' ? <img alt="" src={f.data} /> : <FileIcon name={f.name} />}
              <span>{f.name}</span>
              <X size={13} />
            </button>
          ))}
          {d.picked.map((x) => (
            <button key={x.id} onClick={() => d.extension(x)}>
              <Puzzle size={14} />
              <span>{x.name}</span>
              <X size={13} />
            </button>
          ))}
        </div>
      )}
      {d.imageRequested && (
        <button
          className="image-chip"
          onClick={() => d.chooseImage(false)}
          aria-label="关闭 ImageGen"
          title="关闭后将作为普通任务发送"
        >
          <ImagePlus size={15} /> ImageGen · {d.imageAvailable ? '生成图片' : '等待主机支持'}{' '}
          <X size={13} />
        </button>
      )}
      <textarea
        ref={d.composer}
        rows={1}
        value={d.draft}
        aria-label="任务描述"
        placeholder={
          d.busy
            ? d.prefs.followup === 'steer' && d.canSteer
              ? '补充当前任务，或点「排队」接着做…'
              : '继续输入，下一轮会自动发送…'
            : d.imageRequested
              ? '描述想生成的画面，也可以附上参考图片…'
              : d.mode === 'plan'
                ? '描述目标，先让 Codex 拟一份计划'
                : d.mode === 'review'
                  ? '让 Codex 检查项目中的风险和问题'
                  : d.mode === 'ask'
                    ? '向 Codex 提问…'
                    : d.chat
                      ? '继续描述要完成的任务…'
                      : '向 Codex 描述任务，输入 / 选择操作'
        }
        maxLength={60000}
        onChange={(e) => {
          d.setDraft(e.target.value)
          if (e.target.value === '/') setPop('slash')
          else if (pop === 'slash') close()
        }}
        onPaste={(e) => {
          if (e.clipboardData.files.length) {
            e.preventDefault()
            void d.attach([...e.clipboardData.files])
          }
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && pop !== 'slash') {
            const ctrl = e.ctrlKey || e.metaKey
            if (!ctrl && d.prefs.sendShortcut === 'modifier') return
            e.preventDefault()
            if (d.busy && ctrl && d.prefs.sendShortcut !== 'modifier' && d.canSteer)
              void d.submit(d.prefs.followup === 'steer' ? 'queue' : 'steer')
            else void d.submit()
          }
        }}
      />
      {d.busy && buttonReady && (
        <div className="follow-options">
          <span>
            {d.prefs.followup === 'steer' && d.canSteer ? '回车补充当前任务' : '完成后依次发送'}
          </span>
          <div className="stretch" />
          {d.parallel && (
            <button
              type="button"
              disabled={!d.canSteer}
              onClick={() => d.submit('steer')}
              title="将纯文字立即加入正在运行的任务"
            >
              立即补充
            </button>
          )}
          <button type="button" onClick={() => d.submit('queue')} className="primary">
            排队发送
          </button>
        </div>
      )}
      <div className="toolbar">
        <div className="control">
          <button
            className="icon"
            aria-label="添加附件或技能"
            title="添加附件或技能"
            onClick={() => toggle('plus')}
          >
            <Plus size={20} />
          </button>
          {(pop === 'plus' || pop === 'slash') && (
            <Popup cls="add-pop" onClose={close}>
              <button onClick={() => choose('')}>
                <Paperclip />
                添加文件
              </button>
              <button onClick={() => choose('image/png,image/jpeg,image/webp')}>
                <ImagePlus />
                添加图片
              </button>
              <button
                onClick={() => {
                  close()
                  d.chooseImage(true)
                }}
              >
                <ImagePlus />
                ImageGen 生成图片{d.connected && !d.imageAvailable ? '（主机未提供）' : ''}
              </button>
              <button
                onClick={() => {
                  if (d.draft === '/') d.setDraft('')
                  d.modal('extensions')
                }}
              >
                <Puzzle />
                技能与插件
              </button>
              {d.canComputer && (
                <button
                  onClick={() => {
                    close()
                    d.modal('computer')
                  }}
                >
                  <Monitor />
                  本机访问与工具检测
                </button>
              )}
              {d.hasWindows && d.connected && (
                <>
                  <button
                    disabled={d.busy || d.windowBusy}
                    onClick={() => {
                      close()
                      if (d.draft === '/') d.setDraft('')
                      d.listWindows()
                    }}
                  >
                    <Monitor /> 操作本机窗口
                  </button>
                  <button
                    disabled={d.busy}
                    onClick={() => {
                      close()
                      d.openLocal('terminal')
                    }}
                  >
                    <Terminal /> 打开项目终端
                  </button>
                  <button
                    disabled={d.busy}
                    onClick={() => {
                      close()
                      d.openLocal('files')
                    }}
                  >
                    <FolderOpen /> 在资源管理器中打开
                  </button>
                </>
              )}
              {!d.native && (
                <button
                  onClick={() => {
                    close()
                    d.modal('download')
                  }}
                >
                  <Monitor /> 本机终端和桌面
                </button>
              )}
              <button onClick={() => d.modal('project')}>
                <FolderPlus />
                打开项目
              </button>
              {pop === 'slash' &&
                modes.map((x) => (
                  <button
                    key={x.id}
                    onClick={() => {
                      d.setMode(x.id)
                      d.setDraft('')
                    }}
                  >
                    <x.icon />
                    {x.name}
                  </button>
                ))}
            </Popup>
          )}
        </div>
        <span className="side-rule" />
        <div className="control">
          <button className="combo" onClick={() => toggle('mode')}>
            <icon.icon size={16} />
            {icon.name}
            <ChevronDown size={13} />
          </button>
          {pop === 'mode' && (
            <Popup cls="mode-pop" onClose={close}>
              <label>工作模式</label>
              {modes.map((m) => (
                <button key={m.id} onClick={() => d.setMode(m.id)}>
                  <m.icon />
                  <span className="two-line">
                    {m.name}
                    <small>{m.desc}</small>
                  </span>
                  {d.mode === m.id && <Check />}
                </button>
              ))}
            </Popup>
          )}
        </div>
        {d.canTrust && d.mode === 'agent' && (
          <button
            onClick={d.changeAccess}
            disabled={!d.trusted && d.busy}
            className={'combo trust-choice ' + (d.trusted ? 'trusted' : '')}
            title={
              d.computer
                ? '收回本机访问并停止任务'
                : d.trusted
                  ? '收回完全访问并停止当前自动任务'
                  : '为此项目开启完全访问'
            }
            aria-label={d.computer ? '收回本机访问' : d.trusted ? '收回完全访问' : '设置完全访问'}
          >
            <ShieldCheck size={15} />
            <span>{d.computer ? '本机访问' : d.trusted ? '完全访问' : '按需审批'}</span>
          </button>
        )}
        <div className="stretch" />
        <div className="control model-wrap">
          <button className="combo model" onClick={() => toggle('model')}>
            <span>{d.model?.label || '选择模型'}</span>
            {d.effort && <em>{efforts[d.effort] || d.effort}</em>}
            <ChevronDown size={13} />
          </button>
          {pop === 'model' && (
            <Popup cls="model-pop" onClose={close}>
              <label>模型</label>
              {!d.models.length ? (
                <button
                  onClick={() => d.modal(__HOST_UI__ && d.role === 'owner' ? 'device' : 'connect')}
                >
                  <Link2 />
                  连接后获取模型列表
                </button>
              ) : (
                d.models.map((m) => (
                  <button key={m.id} onClick={() => d.config({ model: m.id, effort: m.effort })}>
                    <span className="stretch">{m.label}</span>
                    {m.default && <em>默认</em>}
                    {d.model?.id === m.id && <Check />}
                  </button>
                ))
              )}
              {d.model && (
                <>
                  <hr />
                  <label>推理强度</label>
                  <div className="strength">
                    {d.model.efforts.map((e) => (
                      <button
                        key={e}
                        className={d.effort === e ? 'active' : ''}
                        onClick={() => d.config({ effort: e })}
                      >
                        {efforts[e] || e}
                      </button>
                    ))}
                  </div>
                </>
              )}
            </Popup>
          )}
        </div>
        {d.busy ? (
          <button className="circle-button" title="停止任务" aria-label="停止任务" onClick={d.stop}>
            <Square size={13} fill="currentColor" />
          </button>
        ) : (
          <button
            className="circle-button"
            disabled={!buttonReady}
            title={d.queue.length ? '加入排队' : '发送任务'}
            aria-label={d.queue.length ? '加入排队' : '发送任务'}
            onClick={() => d.submit()}
          >
            <ArrowUp size={19} strokeWidth={2.5} />
          </button>
        )}
      </div>
    </div>
  )
}

function FilesPane({ d }: { d: Desk }) {
  const [expanded, set] = useState<string[]>([])
  const [changes, showChanges] = useState(false)
  const [location, setLocation] = useState('')
  const [address, setAddress] = useState('')
  const root = d.computer ? location : ''
  useEffect(() => {
    if (!d.jump || !d.computer) return
    set([])
    setLocation(d.jump.path)
    setAddress(d.jump.path)
  }, [d.jump])
  useEffect(() => {
    setAddress(root)
  }, [root])
  function refresh() {
    void d.list(root)
    for (const path of expanded) void d.list(path)
    if (d.native) d.send({ type: 'git' })
  }
  useEffect(() => {
    set([])
    showChanges(false)
    setLocation('')
    if (d.native && d.connected && d.project) void d.list()
    if (d.native && d.connected && d.project) d.send({ type: 'git' })
  }, [d.project?.id, d.connected, d.computer])
  const openChange = (path: string, state: string, dir: boolean) => {
    if (dir) {
      showChanges(false)
      const key = path.slice(0, -1)
      set([...expanded, key])
      void d.list(key)
      return
    }
    if (state === '??') void d.showFile(path)
    else d.send({ type: 'gitDiff', path })
  }
  const render = (path: string, depth: number): ReactNode => (
    <>
      {d.tree[path]?.map((e: TreeEntry) => {
        const key = (path ? path + '/' : '') + e.name
        const open = expanded.includes(key)
        return (
          <div key={key}>
            <button
              className="file-row"
              title={key}
              style={{ paddingLeft: 10 + depth * 15 }}
              onClick={() => {
                if (e.dir) {
                  set(open ? expanded.filter((x) => x !== key) : [...expanded, key])
                  if (!open) void d.list(key)
                } else void d.showFile(key)
              }}
            >
              {e.dir ? (
                open ? (
                  <ChevronDown size={13} />
                ) : (
                  <ChevronRight size={13} />
                )
              ) : (
                <span className="spacer" />
              )}
              <FileIcon name={e.name} dir={e.dir} />
              <span>{e.name}</span>
            </button>
            {open && render(key, depth + 1)}
          </div>
        )
      })}
      {d.more[path] != null && (
        <button className="more-files" onClick={() => void d.list(path, d.project, d.more[path] || 0)}>
          加载更多文件
        </button>
      )}
    </>
  )
  return (
    <aside className="files-pane">
      <div className="files-heading">
        {d.native ? (
          <div className="pane-tabs">
            <button onClick={() => showChanges(false)} aria-pressed={!changes}>
              <Files size={15} />
              文件
            </button>
            <button
              aria-pressed={changes}
              onClick={() => {
                showChanges(true)
                d.send({ type: 'git' })
              }}
            >
              <GitBranch size={15} />
              更改{d.git?.changes.length ? ' ' + d.git.changes.length : ''}
            </button>
          </div>
        ) : (
          <>
            <Files size={16} />
            <strong>项目文件</strong>
          </>
        )}
        <div className="stretch" />
        <button className="icon small" aria-label="刷新项目" title="刷新项目" onClick={refresh}>
          <RefreshCw size={15} />
        </button>
        <button className="icon small" aria-label="关闭项目文件" onClick={() => d.setShowFiles(false)}>
          <X size={17} />
        </button>
      </div>
      {changes ? (
        <>
          <div className="file-head">
            <GitBranch size={15} />
            <strong>{d.git?.branch || 'Git'}</strong>
          </div>
          <div className="tree">
            {!d.git ? (
              spin
            ) : !d.git.repo ? (
              <div className="subtle-empty">请打开 Git 仓库的根目录</div>
            ) : (
              <>
                {d.git.changes.map((c) => (
                  <button
                    key={c.path}
                    className="file-row git-row"
                    title={c.path}
                    onClick={() => openChange(c.path, c.state, c.isDir)}
                  >
                    <b data-state={c.state}>{c.state === '??' ? 'U' : c.state}</b>
                    <FileIcon name={c.path} dir={c.isDir} />
                    <span>{c.path}</span>
                  </button>
                ))}
                {!d.git.changes.length && !d.git.hidden && (
                  <div className="subtle-empty">没有未提交的更改</div>
                )}
                {!!d.git.hidden && (
                  <div className="subtle-empty">已隐藏 {d.git.hidden} 项受保护或超出上限的更改</div>
                )}
              </>
            )}
          </div>
        </>
      ) : (
        <>
          {d.computer && (
            <div className="computer-pane">
              <Monitor size={15} />
              <select
                aria-label="浏览本机位置"
                value={root}
                onChange={(e) => {
                  set([])
                  setLocation(e.target.value)
                  void d.list(e.target.value)
                }}
              >
                {(root.includes('/') || root === '@project') && (
                  <option value={root}>{root === '@project' ? '当前项目' : root}</option>
                )}
                {d.places.map((p) => (
                  <option key={p} value={p === '@project' ? '' : p}>
                    {placeName(p)}
                  </option>
                ))}
              </select>
            </div>
          )}
          {d.computer && (
            <form
              className="local-address"
              onSubmit={(e) => {
                e.preventDefault()
                d.browseLocal(address)
              }}
            >
              {root.includes('/') && (
                <button
                  type="button"
                  className="icon small"
                  title="上一级"
                  aria-label="上一级"
                  onClick={() => d.browseLocal(root.slice(0, root.lastIndexOf('/')))}
                >
                  <ArrowUp size={14} />
                </button>
              )}
              <input
                aria-label="本机文件或目录路径"
                value={address}
                maxLength={3072}
                placeholder="粘贴文件或目录路径"
                onChange={(e) => setAddress(e.target.value)}
                onFocus={(e) => e.currentTarget.select()}
              />
              <button
                type="submit"
                className="icon small"
                title="前往"
                aria-label="前往本机位置"
                disabled={!address.trim()}
              >
                <ArrowUpRight size={14} />
              </button>
            </form>
          )}
          <div className="file-head">
            <Folder size={15} />
            <strong title={root}>
              {root ? (root.includes('/') ? root.split('/').at(-1) : placeName(root)) : d.project?.name}
            </strong>
            <div className="stretch" />
            {!root && (
              <button
                className="icon small"
                disabled={d.busy || d.opening || !d.authorized}
                title="新建文件或文件夹"
                aria-label="新建文件或文件夹"
                onClick={() => d.modal('new')}
              >
                <FilePlus2 size={15} />
              </button>
            )}
          </div>
          <div className="tree">
            {!d.authorized ? (
              <button className="secondary" onClick={() => d.chooseProject(d.project!)}>
                重新授权文件夹
              </button>
            ) : !d.tree[root] ? (
              spin
            ) : d.tree[root].length ? (
              render(root, 0)
            ) : (
              <div className="subtle-empty">文件夹是空的</div>
            )}
          </div>
        </>
      )}
      <div className="pane-bottom">
        {d.native && (
          <button className="secondary" onClick={() => d.modal('device')}>
            <Terminal size={15} />
            项目环境{!d.env?.scanning && d.env?.project?.some((x) => !x.tool) && ' · 有未检测到的工具'}
          </button>
        )}
        {d.project?.kind === 'private' && (
          <button
            className="secondary"
            onClick={() => void projectZip(d.project!).catch((e) => d.notify(cleanError(e)))}
          >
            <Download size={15} />
            导出 ZIP
          </button>
        )}
        <span>
          <LockKeyhole size={13} />
          {d.computer
            ? '本机访问已开启 · 可跨目录工作'
            : d.project?.kind === 'private'
              ? '保存在本浏览器'
              : '当前电脑的项目目录'}
        </span>
      </div>
    </aside>
  )
}
