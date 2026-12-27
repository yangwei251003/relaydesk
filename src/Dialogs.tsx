import { makeLink } from '../shared/relay.mjs'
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
import { cleanError, timeAgo, download } from './data'
import { canPick, prepare, commit } from './files'
import { cleanLink, direct } from './connection'
import type { Extension } from './types'

export function Dialogs({ d }: { d: Desk }) {
  const [memo, setMemo] = useState(d.project?.memory || '')
  const [recall, setRecall] = useState(!!d.project?.recall)
  const [query, setQuery] = useState('')
  const [folder, setFolder] = useState('')
  const [newName, setNewName] = useState('')
  const [createProject, setCreateProject] = useState(false)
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
                  {d.role === 'owner'
                    ? '请在这台主机的官方 Codex 登录后重新检测。'
                    : local
                      ? '主机提供模型。本机读写文件和执行命令，无需安装或登录 Codex。'
                      : '只需主机登录 Codex。可直接在浏览器中打开项目和确认文件修改。'}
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
              {d.role === 'owner'
                ? '请只在官方 Codex 中登录。'
                : '历史记录保存在此浏览器。任务需要的内容会经加密连接发送到主机，再交给模型。'}
            </div>
            {!local && (
              <button className="choice slim connector-choice" onClick={() => d.modal('download')}>
                <Terminal size={16} />
                <span>
                  要运行本机命令？<small>下载免登录连接器，使用本机 Git 和开发工具</small>
                </span>
                <ChevronRight size={16} />
              </button>
            )}
            {local && (
              <button className="text-button" onClick={() => d.modal('download')}>
                <CircleHelp size={15} />
                查看连接说明
              </button>
            )}
          </>
        ),
        <>
          {d.status === 'pending' || d.retrying ? (
            <button
              className="secondary"
              onClick={() => {
                d.channel.disconnect()
                d.close()
              }}
            >
              {d.retrying ? '停止重连并断开' : '取消配对'}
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
                  选择本机文件夹<small>在这台电脑读写文件、运行 Git 和项目工具</small>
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
              <button className="choice slim" onClick={() => setCreateProject(!createProject)}>
                <FolderPlus />
                <span>
                  新建本机项目<small>在此电脑上创建并打开一个空文件夹</small>
                </span>
                <ChevronRight />
              </button>
              {createProject && (
                <>
                  <label className="field">
                    新项目名称
                    <input
                      aria-label="新项目名称"
                      maxLength={160}
                      placeholder="my-project"
                      value={newName}
                      onChange={(e) => setNewName(e.target.value)}
                    />
                  </label>
                  <button
                    className="primary"
                    disabled={!newName.trim() || d.opening || d.busy}
                    onClick={() => d.openFolder('native', folder.trim(), newName.trim())}
                  >
                    {folder.trim() ? '在上述目录中创建并打开' : '选择保存位置并创建'}
                  </button>
                </>
              )}
              <p className="hint">
                仅打开你信任的项目。连接器会按任务读取项目，执行命令和修改文件前需要你的确认。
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
    case 'attachment': {
      const f = d.attachment
      if (!f?.source) return null
      return modal(
        f.name,
        <>
          {f.kind === 'image' ? (
            <img
              style={{ maxWidth: '100%', maxHeight: '47vh', display: 'block', margin: '0 auto' }}
              src={f.data}
              alt={f.name}
            />
          ) : (
            <pre className="text-preview">{f.data}</pre>
          )}
          <p className="hint">
            本机原件 · {Math.ceil(f.source.size / 1024)}{' '}
            KB。预览显示上次提交给模型的图片压缩版或文件文字。
          </p>
        </>,
        <>
          <button className="secondary" onClick={() => download(f.source!, f.name)}>
            <Download size={14} />
            下载原件
          </button>
          <button
            className="primary"
            disabled={d.busy || d.preparing}
            onClick={() => {
              d.close()
              void d.attach([f.source!])
            }}
          >
            再次添加
          </button>
        </>,
        true,
      )
    }
    case 'memory':
      return modal(
        '项目记忆',
        <>
          <div className="pair-intro">
            <div className="host-icon">
              <BookOpen />
            </div>
            <div>
              <strong>{d.project?.name}</strong>
              <p>保存在当前浏览器，随此项目的新任务提供给模型。</p>
            </div>
          </div>
          <label className="field">
            长期笔记 <small>{memo.length} / 5000</small>
            <textarea
              aria-label="长期笔记"
              rows={7}
              value={memo}
              maxLength={5000}
              onChange={(e) => setMemo(e.target.value)}
              placeholder="记录项目约定、测试方法或需要长期遵守的偏好。不要写密码或密钥。"
            />
          </label>
          <label className="row spaced setting">
            参考这个项目的近期对话
            <input
              type="checkbox"
              checked={recall}
              disabled={!d.prefs.save}
              onChange={(e) => setRecall(e.target.checked)}
            />
          </label>
          <p className="hint">
            开启后从此项目最近 4
            段未归档对话各选取末尾两条消息的节选。同一对话会自动衔接最近的上下文。清除浏览器站点数据会移除本地记忆。
          </p>
        </>,
        <>
          <button
            className="text-button danger-text"
            onClick={() => {
              setMemo('')
              setRecall(false)
            }}
          >
            清空
          </button>
          <div className="stretch" />
          <button className="secondary" onClick={d.close}>
            取消
          </button>
          <button className="primary" onClick={() => d.saveMemory(memo, recall)}>
            保存记忆
          </button>
        </>,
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
          <label className="row spaced setting">
            <span>在本机保留对话附件原件</span>
            <input
              type="checkbox"
              disabled={!d.prefs.save}
              checked={d.prefs.save && d.prefs.attachments}
              onChange={(e) => d.config({ attachments: e.target.checked })}
            />
          </label>
          <div className="row spaced">
            <p className="hint">可以点击历史消息里的附件再次使用。</p>
            <button className="text-button" onClick={d.purgeFiles}>
              清空本地副本
            </button>
          </div>
          <button className="choice slim" onClick={() => d.modal('device')}>
            <MonitorSmartphone />
            <span>设备与运行环境</span>
            <ChevronRight />
          </button>
          {d.project && (
            <button className="choice slim" onClick={() => d.modal('memory')}>
              <BookOpen />
              <span>项目记忆</span>
              <ChevronRight />
            </button>
          )}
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
            Relaydesk 1.1.0 · 个人开源客户端，与 OpenAI 无隶属关系。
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
              模型来源 <strong>{d.role === 'owner' ? '当前主机的 Codex' : '已配对的主机 Codex'}</strong>
            </div>
            <div>
              项目位置 <strong>{d.project?.name || '尚未选择'}</strong>
            </div>
            <div>
              命令与 Git{' '}
              <strong>
                {d.role === 'owner'
                  ? '本机 Codex 沙箱'
                  : d.native
                    ? '本机执行，逐条批准'
                    : '需要本机连接器'}
              </strong>
            </div>
            <div>
              技能和插件{' '}
              <strong>
                {d.role === 'owner'
                  ? '来自主机 Codex'
                  : d.native
                    ? '本机技能和项目工具'
                    : '内置及导入的指令技能'}
              </strong>
            </div>
            <div>
              连接方式{' '}
              <strong>
                {d.role === 'owner'
                  ? '本机'
                  : d.connected
                    ? d.route === 'direct'
                      ? '设备直连 · 已加密'
                      : '主机连接 · 已加密'
                    : '未连接'}
              </strong>
            </div>
            {d.device?.until ? (
              <div>
                授权到期 <strong>{new Date(d.device.until).toLocaleDateString()}</strong>
              </div>
            ) : null}
          </div>
          {d.native && d.role === 'client' && d.connected && (
            <>
              <button
                className="choice slim"
                disabled={d.busy || !!d.diagnostic?.busy}
                onClick={() => (d.project?.path ? d.testHere() : d.modal('project'))}
              >
                <Terminal />
                <span>
                  {d.project?.path ? '本机运行自检' : '先打开本机项目'}
                  <small>用本机 Node.js 写入、读回并清理一个临时文件，不调用模型。</small>
                </span>
                {d.diagnostic?.busy ? spin : <ChevronRight />}
              </button>
              {d.diagnostic?.info && d.diagnostic.scope === d.project?.path && (
                <div className="hint" role="status" style={{ overflowWrap: 'anywhere' }}>
                  自检通过 · {d.diagnostic.info}
                  <br />
                  {d.diagnostic.scope}
                </div>
              )}
            </>
          )}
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
                {d.env.scanning ? '正在检测本机工具…' : '本机可用工具（含内置运行时）'}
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
            {d.role === 'owner'
              ? '关闭网页后，主机工作台仍在后台运行。退出服务、退出 Codex 登录或主机离线后，配对设备将无法使用模型。'
              : '项目和历史保存在此设备。模型所需的提示、附件、记忆及工具结果会经加密连接发往主机，由主机交给模型。管理页不展示内容，主机进程处理时可接触明文。'}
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
              <strong>在这台电脑运行项目</strong>
              <p>只在主机登录 Codex。连接器使用本机文件、开发工具、Git 和技能。</p>
            </div>
          </div>
          <ol className="instructions">
            <li>在主机启动「主机工作台」，进入设备管理，生成本人专用的邀请链接。</li>
            <li>
              在这台电脑下载并完整解压，双击「本机连接器」。在新页面粘贴完整邀请链接，点击「连接主机」。
            </li>
            <li>在主机核对 6 位数字并确认，回到这台电脑选择项目。每次写入和执行命令前请核对内容。</li>
          </ol>
          {d.connection.url && d.connection.code && (
            <InviteTransfer url={d.connection.url} code={d.connection.code} />
          )}
          <p className="hint">
            网页和连接器分别配对，一个授权码只能使用一次。Windows x64 包自带 Node.js。macOS 和 Linux 需
            Node.js 24.15+，执行 sh client.sh。无需登录 ChatGPT。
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
        !d.connected ? (
          <button className="secondary" onClick={() => d.modal('connect')}>
            返回配对
          </button>
        ) : undefined,
      )
    default:
      return null
  }
}

function InviteTransfer({ url, code }: { url: string; code: string }) {
  try {
    const parsed = cleanLink(url)
    return (
      <div className="row spaced transfer">
        <span>粘贴到本机连接器</span>
        <CopyButton text={makeLink(parsed.url, code)} label="复制完整邀请链接" />
      </div>
    )
  } catch {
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
                  <p>使用本机连接器可调用这台电脑的项目工具。主机上的已登录插件仅在主机工作台使用。</p>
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
            : d.role === 'owner'
              ? '显示官方接口返回的已安装插件，实际功能取决于插件授权。'
              : d.role === 'client'
                ? '仅在本轮启用选中的工具，调用前需要确认。自定义 MCP 插件由此电脑的 plugins.json 配置。'
                : '官方账号插件不会跨设备转移。可在连接器内使用这台电脑授权的项目工具。'}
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
