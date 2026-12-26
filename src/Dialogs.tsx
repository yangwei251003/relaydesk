import { useMemo, useRef, useState, type ReactNode } from 'react'
import {
  BookOpen,
  Check,
  ChevronRight,
  CircleHelp,
  Download,
  Folder,
  FolderOpen,
  FolderPlus,
  Laptop,
  Link2,
  LockKeyhole,
  MonitorSmartphone,
  Plus,
  Puzzle,
  RefreshCw,
  Search,
  ShieldCheck,
  Terminal,
  Trash2,
  Upload,
  ExternalLink,
  Unplug,
  FileText,
  Command,
} from 'lucide-react'
import type { Desk } from './useDesk'
import { Modal, CopyButton, spin } from './visual'
import { Patch } from './Conversation'
import { Admin } from './Admin'
import { builtins, clientLink, unixLink, repo, modes } from './options'
import { cleanError, timeAgo } from './data'
import { canPick, prepare, commit } from './files'
import { cleanLink, direct } from './connection'
import type { Extension } from './types'

export function Dialogs({ d }: { d: Desk }) {
  const [query, setQuery] = useState('')
  const [folder, setFolder] = useState('')
  const [isFolder, folderKind] = useState(false)
  const [body, setBody] = useState('')
  const [busy, setBusy] = useState(false)
  const [small, setSmall] = useState(false)
  const importRef = useRef<HTMLInputElement>(null)
  if (d.dialog === 'admin' && d.role === 'owner') return <Admin d={d} />
  const modal = (title: string, body: ReactNode, footer?: ReactNode, wide = false) => (
    <Modal title={title} close={d.close} wide={wide}>
      <div className="modal-body">{body}</div>
      {footer && <footer className="actions">{footer}</footer>}
      {d.toast && <div className="inline-toast">{d.toast}</div>}
    </Modal>
  )
  switch (d.dialog) {
    case 'connect': {
      const { url, code, name } = d.connection
      const local = d.native
      const locked = d.status === 'pending' || d.status === 'connecting'
      const patch = (v: Partial<typeof d.connection>) => d.setConnection((x) => ({ ...x, ...v }))
      const parse = (link: string) => {
        try {
          const res = cleanLink(link.trim())
          patch({ url: res.url, code: res.code || code })
        } catch {
          patch({ url: link })
        }
      }
      return modal(
        d.role === 'owner' ? '主机连接' : local ? '连接我的主机' : '连接主机',
        d.status === 'pending' ? (
          <div className="pending">
            <ShieldCheck size={36} />
            <strong>在主机上确认配对</strong>
            <p>请打开主机的「设备管理」，核对设备名称和下方数字。</p>
            <div className="check-code">{d.check}</div>
            <p className="hint">{name} · 确认后将自动进入工作台</p>
          </div>
        ) : (
          <>
            <div className="pair-intro">
              <div className="host-icon">
                <MonitorSmartphone size={23} />
              </div>
              <div>
                <strong>只连接你自己的设备</strong>
                <p>
                  {local
                    ? '由这台电脑的官方 Codex 运行，需要登录与主机相同的账号。'
                    : '用主机的 Codex 处理请求，文件读写在此设备执行。'}
                </p>
              </div>
            </div>
            {d.role !== 'owner' && (
              <>
                {(!direct || local) && (
                  <label className="field">
                    主机邀请链接
                    <input
                      type="text"
                      autoFocus={!url}
                      autoComplete="off"
                      spellCheck={false}
                      placeholder="在主机的「设备管理」中复制"
                      value={url}
                      onChange={(e) => parse(e.target.value)}
                      disabled={locked}
                    />
                  </label>
                )}
                <label className="field">
                  设备名称
                  <input
                    autoComplete="off"
                    value={name}
                    onChange={(e) => patch({ name: e.target.value })}
                    maxLength={36}
                    placeholder="例如，书房电脑"
                    disabled={locked}
                  />
                </label>
                <label className="field">
                  一次性授权码 <small>已配对的设备可以留空</small>
                  <input
                    className="mono"
                    type="text"
                    value={code}
                    spellCheck={false}
                    autoComplete="off"
                    onChange={(e) =>
                      e.target.value.includes('://')
                        ? parse(e.target.value)
                        : patch({ code: e.target.value.toUpperCase() })
                    }
                    placeholder="XXXX-XXXX-XXXX-XXXX-XXXX"
                    disabled={locked}
                  />
                </label>
              </>
            )}
            {d.reason && <div className="warning">{d.reason}</div>}
            <div className="hint privacy">
              <LockKeyhole size={15} />
              {local
                ? '网页不接收你的 ChatGPT 密码。首次登录请直接在本机官方 Codex 中完成。'
                : '只需主机生成的链接和配对码。此页面不会索取密码、API 密钥或登录令牌。'}
            </div>
            <button className="text-button" onClick={() => d.modal('download')}>
              <CircleHelp size={15} />
              首次使用或需要本机终端？
            </button>
          </>
        ),
        <>
          {d.status === 'pending' ? (
            <button
              className="secondary"
              onClick={() => {
                d.channel.disconnect()
                d.close()
              }}
            >
              取消配对
            </button>
          ) : (
            <>
              <button className="secondary" onClick={d.close}>
                稍后
              </button>
              <button
                className="primary"
                disabled={locked}
                onClick={() =>
                  d.role === 'owner' ? d.send({ type: 'retry' }) : d.connect(d.connection)
                }
              >
                {locked ? spin : <Link2 size={16} />}
                {locked ? '连接中…' : d.role === 'owner' ? '重新检测' : '连接主机'}
              </button>
            </>
          )}
        </>,
      )
    }
    case 'project':
      return modal(
        '打开项目',
        <>
          {d.native ? (
            <div className="native-select">
              <button
                className="choice"
                disabled={d.opening || d.busy}
                onClick={() => d.openFolder('native')}
              >
                <FolderOpen />
                <span>
                  选择本机文件夹<small>在这台电脑运行 Codex、Git 和项目工具</small>
                </span>
                {d.opening ? spin : <ChevronRight />}
              </button>
              <label className="field">
                或者输入绝对路径
                <input
                  value={folder}
                  onChange={(e) => setFolder(e.target.value)}
                  placeholder="粘贴已有项目的本机路径"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && folder) void d.openFolder('native', folder)
                  }}
                />
              </label>
              {folder && (
                <button
                  className="primary"
                  disabled={d.opening || d.busy}
                  onClick={() => d.openFolder('native', folder)}
                >
                  打开目录
                </button>
              )}
              <p className="hint">
                仅打开信任的项目。项目配置中的钩子、插件和本机工具可能在官方 Codex 约束下运行。
              </p>
            </div>
          ) : (
            <>
              {canPick && (
                <button
                  className="choice"
                  disabled={d.opening || d.busy}
                  onClick={() => d.openFolder('disk')}
                >
                  <FolderOpen />
                  <span>
                    打开本机文件夹<small>自行选择允许读写的目录，每次更改前确认</small>
                  </span>
                  <ChevronRight />
                </button>
              )}
              <input
                type="file"
                multiple
                hidden
                ref={importRef}
                {...{ webkitdirectory: '' }}
                onChange={(e) => {
                  const files = Array.from(e.target.files || [])
                  e.target.value = ''
                  void d.importProject(files)
                }}
              />
              <button
                className="choice"
                disabled={d.busy || d.opening}
                onClick={() => importRef.current?.click()}
              >
                <Upload />
                <span>
                  导入文件夹副本<small>保存在本浏览器，不改变原目录。可导出 ZIP</small>
                </span>
                {d.opening ? spin : <ChevronRight />}
              </button>
              <button className="choice" onClick={() => setSmall(!small)}>
                <FolderPlus />
                <span>
                  新建项目
                  <small>
                    {canPick ? '选择存放位置，或保存在浏览器内' : '保存在本浏览器中，支持导出 ZIP'}
                  </small>
                </span>
                <ChevronRight />
              </button>
              {(small || !canPick) && (
                <>
                  <label className="field">
                    文件夹名称
                    <input
                      autoFocus
                      placeholder="my-project"
                      value={folder}
                      maxLength={80}
                      onChange={(e) => setFolder(e.target.value)}
                    />
                  </label>
                  <div className="row wrap">
                    {canPick && (
                      <button
                        className="primary"
                        disabled={!folder.trim() || d.busy}
                        onClick={() => d.openFolder('disk', folder.trim())}
                      >
                        选择上级目录并创建
                      </button>
                    )}
                    <button
                      disabled={!folder.trim() || d.busy}
                      className="secondary"
                      onClick={() => d.openFolder('private', folder.trim())}
                    >
                      保存在浏览器
                    </button>
                  </div>
                </>
              )}
              <p className="hint">
                {!canPick
                  ? '此浏览器不支持直接访问系统目录。电脑端可使用新版 Chrome 或 Edge。'
                  : '浏览器项目保存在当前站点，清除站点数据前请导出 ZIP。'}{' '}
                打开项目不会自动上传整个目录。联网执行时，模型可读取所选项目内的相关文本。
              </p>
            </>
          )}
          {!!d.projects.length && (
            <>
              <div className="section-label">最近项目</div>
              {d.projects.map((p) => (
                <button
                  disabled={d.busy || d.opening}
                  className="choice slim"
                  key={p.id}
                  onClick={() => d.chooseProject(p)}
                >
                  <Folder />
                  <span>
                    {p.name}
                    <small>
                      {p.kind === 'disk' ? '本机目录' : p.kind === 'native' ? p.path : '浏览器私有项目'}
                    </small>
                  </span>
                  <ChevronRight />
                </button>
              ))}
            </>
          )}
        </>,
      )
    case 'new': {
      const save = async () => {
        if (d.native && d.project?.path && !d.busy && !d.opening) {
          d.setOpening(true)
          d.send({
            type: 'create',
            path: folder.trim(),
            folder: isFolder,
            content: body,
            scope: d.project.path,
          })
          return
        }
        if (!d.project?.folder || busy) return
        setBusy(true)
        try {
          const p = await prepare(d.project.folder, isFolder ? 'make_folder' : 'write_file', {
            path: folder.trim(),
            content: body,
          })
          if (p.previous !== null) throw Error('文件已存在，请使用其他名称')
          await commit(d.project.folder, p)
          await d.list()
          d.close()
          d.notify('已创建并读回 ' + p.path)
        } catch (e) {
          d.notify(cleanError(e))
        } finally {
          setBusy(false)
        }
      }
      return modal(
        '新建文件或文件夹',
        <>
          <nav className="tabs">
            <button className={!isFolder ? 'active' : ''} onClick={() => folderKind(false)}>
              文件
            </button>
            <button className={isFolder ? 'active' : ''} onClick={() => folderKind(true)}>
              文件夹
            </button>
          </nav>
          <label className="field">
            项目相对路径
            <input
              value={folder}
              onChange={(e) => setFolder(e.target.value)}
              autoFocus
              placeholder={isFolder ? 'src/components' : 'src/index.ts'}
            />
          </label>
          {!isFolder && (
            <label className="field">
              内容
              <textarea
                rows={8}
                placeholder="可以留空"
                value={body}
                onChange={(e) => setBody(e.target.value)}
              />
            </label>
          )}
        </>,
        <>
          <button className="secondary" onClick={d.close}>
            取消
          </button>
          <button
            className="primary"
            disabled={d.opening || d.busy || busy || !folder.trim()}
            onClick={save}
          >
            创建
          </button>
        </>,
      )
    }
    case 'preview':
      return modal(
        d.preview?.path || '预览',
        d.preview?.diff ? (
          <Patch diff={d.preview.text} />
        ) : (
          <pre className="text-preview">{d.preview?.text || '空文件'}</pre>
        ),
        <CopyButton label="复制内容" text={d.preview?.text || ''} />,
        true,
      )
    case 'extensions':
      return <Extensions d={d} />
    case 'rename':
      return modal(
        '重命名对话',
        <label className="field">
          对话名称
          <input
            autoFocus
            value={d.rename}
            onChange={(e) => d.setRename(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') d.doRename()
            }}
          />
        </label>,
        <button className="primary" onClick={d.doRename}>
          保存
        </button>,
      )
    case 'search': {
      const matches = d.chats
        .filter((c) =>
          (c.title + ' ' + c.messages.map((m) => m.text).join(' '))
            .toLowerCase()
            .includes(query.trim().toLowerCase()),
        )
        .sort((a, b) => b.updated - a.updated)
      return modal(
        '搜索本机对话',
        <>
          <label className="search-box">
            <Search size={16} />
            <input
              autoFocus
              placeholder="按标题或对话内容查找"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <div className="result-list">
            {matches.map((c) => (
              <button key={c.id} className="choice slim" onClick={() => d.openChat(c)}>
                <FileText />
                <span>
                  {c.title}
                  <small>
                    {c.archived ? '已归档 · ' : ''}
                    {d.projects.find((p) => p.id === c.project)?.name || '无项目'} · {timeAgo(c.updated)}
                  </small>
                </span>
                <ChevronRight />
              </button>
            ))}
            {!matches.length && (
              <p className="subtle-empty">
                {query ? '没有匹配的对话' : '开始对话后，可以在这里搜索记录。'}
              </p>
            )}
          </div>
        </>,
      )
    }
    case 'confirm':
      return modal(
        d.confirm?.title || '确认操作',
        <p>{d.confirm?.info}</p>,
        <>
          <button className="secondary" onClick={d.close}>
            取消
          </button>
          <button
            className="danger"
            onClick={() => {
              d.confirm?.fn()
              d.close()
            }}
          >
            {d.confirm?.action}
          </button>
        </>,
      )
    case 'shortcuts':
      return modal(
        '键盘快捷键',
        <div className="shortcuts">
          {[
            ['新建对话', 'Ctrl Alt N'],
            ['搜索对话', 'Ctrl K'],
            ['打开项目', 'Ctrl O'],
            ['展开或收起侧栏', 'Ctrl B'],
            ['设置', 'Ctrl ,'],
            ['快捷键', 'Ctrl /'],
            ['发送', 'Enter'],
            ['换行', 'Shift Enter'],
          ].map(([name, key]) => (
            <div key={key} className="row spaced">
              <span>{name}</span>
              <kbd>{key}</kbd>
            </div>
          ))}
          <p className="hint">macOS 设备可用 ⌘ 代替 Ctrl。部分浏览器会优先处理自己的快捷键。</p>
        </div>,
      )
    case 'settings':
      return modal(
        '设置',
        <>
          <div className="row spaced setting">
            <span>外观</span>
            <select
              aria-label="外观"
              value={d.prefs.theme}
              onChange={(e) => d.config({ theme: e.target.value as any })}
            >
              <option value="system">跟随系统</option>
              <option value="light">浅色</option>
              <option value="dark">深色</option>
            </select>
          </div>
          <div className="row spaced setting">
            <span>默认工作模式</span>
            <select
              aria-label="默认工作模式"
              value={d.prefs.mode}
              onChange={(e) => d.config({ mode: e.target.value as any })}
            >
              {modes.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </div>
          <label className="row spaced setting">
            <span>将新对话保存在此浏览器</span>
            <input
              type="checkbox"
              checked={d.prefs.save}
              onChange={(e) => d.config({ save: e.target.checked })}
            />
          </label>
          <p className="hint">
            关闭后不再自动保存新增内容，旧记录仍保留。浏览器历史使用此站点的本地存储，退出配对不会擦除它。
          </p>
          <button className="choice slim" onClick={() => d.modal('device')}>
            <MonitorSmartphone />
            <span>设备与运行环境</span>
            <ChevronRight />
          </button>
          <button className="choice slim" onClick={() => d.modal('shortcuts')}>
            <Command />
            <span>键盘快捷键</span>
            <ChevronRight />
          </button>
          <button className="choice slim" onClick={() => d.modal('download')}>
            <Download />
            <span>使用本机连接器</span>
            <ChevronRight />
          </button>
          {d.role === 'client' && d.native && (
            <button
              className="choice slim danger-text"
              onClick={() =>
                d.ensure(
                  '关闭本机连接器？',
                  '本机正在执行的任务将会停止。下次双击本机连接器可以重新进入。',
                  '关闭连接器',
                  () => d.send({ type: 'shutdown' }),
                )
              }
            >
              <Unplug />
              <span>关闭本机连接器</span>
            </button>
          )}
          {d.role === 'owner' && (
            <button
              className="choice slim danger-text"
              onClick={() =>
                d.ensure(
                  '关闭主机服务？',
                  '所有配对设备将断开，本工作台正在执行的任务也会停止。官方 Codex 桌面端保持原状。',
                  '关闭主机',
                  () => d.adminOp('shutdown'),
                )
              }
            >
              <Unplug />
              <span>关闭主机服务</span>
            </button>
          )}
          <p className="hint fine">
            Relaydesk 1.0.1 · 个人开源客户端，与 OpenAI 无隶属关系。
            <a target="_blank" href={repo} rel="noreferrer">
              查看源码
            </a>
          </p>
        </>,
      )
    case 'device':
      return modal(
        '设备与运行环境',
        <>
          <div className="pair-intro">
            <div className="host-icon">
              <Laptop />
            </div>
            <div>
              <strong>{d.device?.name || '当前设备'}</strong>
              <p>
                {d.connected ? '已连接' : '未连接'} · {d.env?.os || '浏览器工作区'}
              </p>
            </div>
          </div>
          {d.reason && <div className="warning">{d.reason}</div>}
          <div className="fact-list">
            <div>
              模型来源 <strong>{d.native ? '当前设备登录的 Codex' : '已配对的主机 Codex'}</strong>
            </div>
            <div>
              项目位置 <strong>{d.project?.name || '尚未选择'}</strong>
            </div>
            <div>
              命令与 Git <strong>{d.native ? '由本机 Codex 沙箱执行' : '需要本机连接器'}</strong>
            </div>
            <div>
              技能和插件 <strong>{d.native ? '来自本机 Codex' : '内置及导入的指令技能'}</strong>
            </div>
            {d.device?.until ? (
              <div>
                授权到期 <strong>{new Date(d.device.until).toLocaleDateString()}</strong>
              </div>
            ) : null}
          </div>
          {!!d.env?.project?.length && (
            <>
              <div className="section-label">根据当前项目识别</div>
              <div className="fact-list">
                {d.env.project.map((x) => (
                  <div key={x.name}>
                    {x.name} · {x.marker}
                    <strong className={x.tool || d.env?.scanning ? '' : 'danger-text'}>
                      {d.env?.scanning
                        ? '正在检测…'
                        : x.tool
                          ? '已找到 ' + x.tool
                          : '未在 PATH 找到 ' + x.hint}
                    </strong>
                  </div>
                ))}
              </div>
            </>
          )}
          {d.native && d.env ? (
            <>
              <div className="section-label">
                {d.env.scanning ? '正在检测本机工具…' : '在本机 PATH 中检测到'}
              </div>
              <div className="badges">
                {d.env.tools.map((t) => (
                  <code key={t}>{t}</code>
                ))}
              </div>
              <p className="hint">
                检测到工具不代表已完成环境配置。执行任务时以当前项目、沙箱、系统权限和插件登录状态为准。
              </p>
            </>
          ) : null}
          <p className="hint">
            {d.native
              ? '本机模式通过官方 Codex 直接向模型服务发送项目上下文。中继仅传授权、设备状态、停止指令与用量。'
              : '网页模式会把提示、附件和所读文件内容经加密连接发送给主机，由它交给模型。管理界面没有对话或文件查看入口，主机进程处理时能接触明文。'}
          </p>
        </>,
        <>
          {d.role === 'owner' ? (
            <button className="primary" onClick={() => d.modal('admin')}>
              设备管理
            </button>
          ) : d.connected ? (
            <button
              className="secondary"
              onClick={() => {
                d.channel.disconnect()
                d.close()
              }}
            >
              断开此设备
            </button>
          ) : (
            <button className="primary" onClick={() => d.modal('connect')}>
              连接主机
            </button>
          )}
        </>,
      )
    case 'download':
      return modal(
        '使用本机连接器',
        <>
          <div className="pair-intro">
            <div className="host-icon">
              <Terminal />
            </div>
            <div>
              <strong>让 Codex 在这台电脑上运行</strong>
              <p>使用本机项目、命令行、Git、Skills 和已配置的插件。</p>
            </div>
          </div>
          <ol className="instructions">
            <li>在主机启动「主机工作台」，进入设备管理，生成本人专用的邀请链接。</li>
            <li>
              在另一台电脑的官方 Codex 登录同一 ChatGPT
              账号。下载解压后启动「本机连接器」，在打开的页面粘贴邀请链接。
            </li>
            <li>
              回到主机核对配对数字，确认后在本机选择项目。电脑上的工具与登录权限不会自动复制到其他设备。
            </li>
          </ol>
          <p className="hint">
            手机或暂时不能安装软件时，直接使用网页模式。仅在自己的设备上运行此程序。macOS 和 Linux 需另装
            Node.js 24.15+ 和官方 Codex。
          </p>
          <div className="download-links">
            <a className="primary" href={clientLink} target="_blank" rel="noreferrer">
              <Download size={15} />
              Windows x64 便携包
            </a>
            <a className="secondary" href={unixLink} target="_blank" rel="noreferrer">
              <Download size={15} />
              macOS / Linux
            </a>
            <a href={repo + '#安装与启动'} target="_blank" rel="noreferrer">
              安装说明 <ExternalLink size={14} />
            </a>
          </div>
        </>,
      )
    default:
      return null
  }
}

function Extensions({ d }: { d: Desk }) {
  const [q, set] = useState('')
  const [tab, sel] = useState('skill')
  const file = useRef<HTMLInputElement>(null)
  const [limit, more] = useState(35)
  const visible = useMemo(
    () =>
      [...d.skills, ...builtins, ...d.extensions].filter(
        (x) =>
          x.kind === tab && [x.name, x.description].join(' ').toLowerCase().includes(q.toLowerCase()),
      ),
    [tab, q, d.extensions, d.skills],
  )
  const select = (item: Extension) => {
    if (item.enabled) d.extension(item)
  }
  return (
    <Modal title="技能与插件" close={d.close} wide>
      <div className="modal-body extensions">
        <nav className="tabs">
          <button className={tab === 'skill' ? 'active' : ''} onClick={() => sel('skill')}>
            技能
          </button>
          <button className={tab === 'plugin' ? 'active' : ''} onClick={() => sel('plugin')}>
            插件
          </button>
          <div className="stretch" />
          {d.native && (
            <button
              className="text-button"
              disabled={d.extensionBusy || !d.connected}
              onClick={d.refreshExt}
            >
              {d.extensionBusy ? spin : <RefreshCw size={14} />}刷新本机
            </button>
          )}
          <input
            ref={file}
            type="file"
            accept=".md"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) void d.importSkill(f)
              e.target.value = ''
            }}
          />
          {tab === 'skill' && (
            <button className="text-button" onClick={() => file.current?.click()}>
              <Upload size={15} />
              导入 SKILL.md
            </button>
          )}
        </nav>
        <label className="search-box">
          <Search size={16} />
          <input
            type="search"
            placeholder={tab === 'skill' ? '搜索技能' : '搜索已安装插件'}
            value={q}
            onChange={(e) => {
              set(e.target.value)
              more(35)
            }}
          />
          <span>{visible.length}</span>
        </label>
        <div className="ext-list">
          {visible.slice(0, limit).map((item) => {
            const chosen = d.picked.some((x) => x.id === item.id)
            return (
              <div className={'ext ' + (chosen ? 'on' : '')} key={item.id}>
                <button disabled={!item.enabled} onClick={() => select(item)}>
                  <span className="ext-icon">
                    {item.kind === 'plugin' ? <Puzzle size={18} /> : <BookOpen size={18} />}
                  </span>
                  <span className="ext-data">
                    <strong>{item.name}</strong>
                    <small>{item.description || '来自本机 Codex'}</small>
                  </span>
                  <em>
                    {!item.enabled
                      ? '未启用'
                      : item.local
                        ? '已导入'
                        : item.instruction
                          ? '内置'
                          : '本机'}
                  </em>
                  {chosen ? <Check size={16} /> : <Plus size={16} />}
                </button>
                {item.local && (
                  <button className="icon" title="移除导入的技能" onClick={() => d.forgetSkill(item)}>
                    <Trash2 size={15} />
                  </button>
                )}
              </div>
            )
          })}
          {visible.length > limit && (
            <button className="text-button" onClick={() => more(limit + 60)}>
              显示更多
            </button>
          )}
          {!visible.length && (
            <div className="subtle-empty">
              {d.native ? (
                d.extensionBusy ? (
                  '正在读取本机配置…'
                ) : q ? (
                  '没有匹配项'
                ) : (
                  '请先打开项目，再刷新本机扩展。'
                )
              ) : tab === 'plugin' ? (
                <>
                  <Puzzle size={24} />
                  <p>浏览器不会运行主机插件。使用本机连接器读取当前电脑的官方插件。</p>
                  <button className="secondary" onClick={() => d.modal('download')}>
                    查看连接器
                  </button>
                </>
              ) : (
                '没有匹配的技能'
              )}
            </div>
          )}
        </div>
        <p className="hint">
          {tab === 'skill'
            ? '导入的 Markdown 指令只在选中时随任务发送，不自动执行脚本。请只使用可信内容。'
            : '仅显示官方接口报告的已安装项。选择后以插件提及方式发送，具体功能取决于此设备的插件授权。'}
        </p>
      </div>
      <footer className="actions">
        <span className="muted">已选 {d.picked.length} 项</span>
        <div className="stretch" />
        <button className="primary" onClick={d.close}>
          完成
        </button>
      </footer>
      {d.toast && <div className="inline-toast">{d.toast}</div>}
    </Modal>
  )
}
