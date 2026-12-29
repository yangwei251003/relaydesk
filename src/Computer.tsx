import { useState } from 'react'
import {
  AppWindow,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ChevronRight,
  Cpu,
  FolderOpen,
  HardDrive,
  Laptop,
  Search,
  Terminal,
} from 'lucide-react'
import type { Desk } from './useDesk'
import { Modal, spin } from './visual'
import './computer.css'

const names: Record<string, string> = {
  '@home': '个人目录',
  '@temp': '临时目录',
  '@desktop': '桌面',
  '@documents': '文档',
  '@downloads': '下载',
  '@pictures': '图片',
  '@music': '音乐',
  '@videos': '视频',
  '@project': '当前项目',
  '@root': '根目录',
}
export const placeName = (key: string) =>
  names[key] || (/^@[a-z]$/i.test(key) ? '本地磁盘 ' + key.slice(1) + ':' : key)
const gib = (bytes: number) => (bytes / 1073741824).toFixed(1) + ' GiB'
type Check = {
  name: string
  callable: boolean | null
  source?: string
  version?: string
  detail?: string
  target?: string
  sdk?: boolean
  detected: boolean
  checkedAt: string
}

export function ComputerPanel({ d }: { d: Desk }) {
  const { computer: on, capabilities: c } = d
  const locked = !d.advanced || d.computerBusy || (!on && (d.busy || !!d.queue.length || d.opening))
  return (
    <Modal title="本机访问" close={d.close}>
      <div className="modal-body computer-panel">
        <div className="computer-intro">
          <span>
            <Laptop size={22} />
          </span>
          <div>
            <strong>{d.device?.name || '这台电脑'}</strong>
            <small>{d.env?.os || '本机执行'} · 副机工作台 1.4.0</small>
          </div>
          <b className={on ? 'allowed' : ''}>{on ? '已开启' : d.project ? '仅项目' : '未开启'}</b>
        </div>
        {!d.advanced && (
          <div className="computer-warning">
            <strong>请先升级主机</strong>
            <p>主机和副机都需运行 1.4 或更高版本才可开启本机访问。你仍可使用原来的项目功能。</p>
          </div>
        )}
        {on ? (
          <>
            <p>
              执行模式可跨目录工作。切换项目、关闭此标签或连接失效后，需重新开启。问答、规划、审查仍只读当前项目。
            </p>
            <div className="place-labels">
              {d.places.map((key) => (
                <span key={key}>{placeName(key)}</span>
              ))}
            </div>
            <div className="computer-links">
              <button
                onClick={() => {
                  d.setShowFiles(true)
                  d.close()
                }}
              >
                <FolderOpen size={17} />
                浏览本机文件
                <ChevronRight size={15} />
              </button>
              {d.hasWindows && (
                <button disabled={d.busy || d.windowBusy} onClick={d.listWindows}>
                  <AppWindow size={17} />
                  选择本机窗口
                  <ChevronRight size={15} />
                </button>
              )}
            </div>
          </>
        ) : (
          <>
            <p>开启后，可以在对话里直接指定这台电脑上的文件和程序，不必来回切换项目。</p>
            <div className="scope-row">
              <FolderOpen />
              <div>
                <strong>跨目录读写</strong>
                <small>可在本地磁盘查找、读取、创建和修改文件。敏感目录、凭据和系统保护仍有效。</small>
              </div>
            </div>
            <div className="scope-row">
              <Terminal />
              <div>
                <strong>用这台电脑运行任务</strong>
                <small>自动执行常用开发工具和已选插件。自定义程序、移动和回收等操作另行确认。</small>
              </div>
            </div>
            <div className="scope-row">
              <AppWindow />
              <div>
                <strong>使用本机软件</strong>
                <small>可查询已安装应用和设备。操作窗口需要你选定目标。</small>
              </div>
            </div>
            <div className="computer-warning">
              <strong>仅对可信任务开启</strong>
              <p>
                当前标签会自动批准跨目录读写及开发命令。程序拥有当前系统用户的权限，也可能联网。任务所需的内容和结果将经主机发给模型。
              </p>
              <p>关闭标签、断开或切换项目后失效，主机不能代你开启。</p>
            </div>
          </>
        )}
        {on && d.hasWindows && <Inventory d={d} />}
        <div className="work-location">
          <HardDrive size={14} />
          <div>
            <b>默认工作目录</b>
            <span>{d.project?.path || d.projectsRoot + '/本机任务'}</span>
          </div>
        </div>
        {d.project?.path && (
          <>
            <div className="diagnosis-head">
              <strong>开发环境</strong>
              <button className="secondary" disabled={d.busy || d.computerBusy} onClick={d.probeTools}>
                {d.computerBusy ? spin : <Cpu size={15} />}检测本机工具
              </button>
            </div>
            {c?.system && (
              <p className="hint">
                {c.system.cpu} · {c.system.logicalCpus} 逻辑核心
                <br />
                内存可用 {gib(c.system.freeMemoryBytes)} / {gib(c.system.memoryBytes)}
                {c.system.disks.map(
                  (disk: { name: string; freeBytes?: number }) =>
                    disk.freeBytes !== undefined && (
                      <span key={disk.name}>
                        <br />
                        {placeName(disk.name)} 可用 {gib(disk.freeBytes)}
                      </span>
                    ),
                )}
              </p>
            )}
            {c?.info?.checks ? (
              <div className="tool-list">
                {c.info.checks.map((row: Check) => (
                  <div key={row.name}>
                    <strong>
                      {row.name}
                      <small>{row.source || '本机路径'}</small>
                    </strong>
                    <span className={row.callable && row.sdk !== false ? 'ok' : ''}>
                      {row.callable && row.sdk !== false ? <CheckCircle2 size={13} /> : null}
                      {!row.detected
                        ? '未找到'
                        : row.sdk === false
                          ? '缺少 SDK'
                          : row.callable
                            ? '可调用'
                            : '未通过'}
                      <small>{[row.version, row.target, row.detail].filter(Boolean).join(' · ')}</small>
                    </span>
                  </div>
                ))}
                <p className="hint">
                  检测于 {new Date(c.info.checks[0].checkedAt).toLocaleTimeString()}
                  ，只在本机运行版本与架构查询。
                </p>
              </div>
            ) : (
              <p className="hint">检查工具是否能启动、编译器目标和 .NET SDK。结果仅在此窗口显示。</p>
            )}
          </>
        )}
      </div>
      <footer className="actions">
        <button className="secondary" onClick={d.close}>
          {on ? '返回' : '取消'}
        </button>
        <button className={on ? 'danger' : 'primary'} disabled={locked} onClick={d.toggleComputer}>
          {d.computerBusy ? spin : null}
          {on ? (d.busy ? '收回并停止任务' : '收回本机访问') : '开启本机访问'}
        </button>
      </footer>
      {d.toast && <div className="inline-toast">{d.toast}</div>}
    </Modal>
  )
}

export function LogPanel({ d }: { d: Desk }) {
  const item = d.commandLog!
  const [query, setQuery] = useState('')
  const read = (offset: number, filter = '') => d.readLog(item.id, offset, filter)
  return (
    <Modal title="本机命令日志" close={d.close} wide>
      <div className="modal-body command-pages">
        <code>{item.label}</code>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            read(0, query)
          }}
        >
          <input
            aria-label="日志关键词"
            placeholder="搜索错误或输出"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            maxLength={180}
          />
          <button className="secondary">
            <Search size={14} />
            查找
          </button>
        </form>
        {item.limited && <p className="hint">超过本机日志容量，中间部分已省略。</p>}
        <pre className="text-preview">
          {item.offset < 0 ? '没有匹配结果' : item.content || '暂无输出'}
        </pre>
      </div>
      <footer className="actions log-pager">
        <span>
          {item.offset >= 0 ? item.offset.toLocaleString() + ' / ' : ''}
          {item.length.toLocaleString()} 字符
        </span>
        <button className="secondary" onClick={() => read(0)}>
          开头
        </button>
        <button
          aria-label="前一页"
          className="secondary"
          disabled={item.offset <= 0}
          onClick={() => read(Math.max(0, item.offset - 24000))}
        >
          <ArrowLeft size={15} />
        </button>
        <button
          aria-label="后一页"
          className="secondary"
          disabled={item.nextOffset == null}
          onClick={() => read(item.nextOffset)}
        >
          <ArrowRight size={15} />
        </button>
        <button className="secondary" onClick={() => read(Math.max(0, item.length - 24000))}>
          末尾
        </button>
      </footer>
    </Modal>
  )
}

type MachineItem = {
  name?: string
  Name?: string
  version?: string
  source?: string
  cli?: boolean
  path?: string
  Status?: string
  PNPClass?: string
  DriverVersion?: string
  memory?: number
  count?: number
  CurrentHorizontalResolution?: number
  CurrentVerticalResolution?: number
}
const topics = [
  ['apps', '软件'],
  ['devices', 'USB 与串口'],
  ['graphics', '显卡'],
  ['processes', '进程'],
  ['runtimes', '环境'],
]
function Inventory({ d }: { d: Desk }) {
  const list = d.inventory
  const [query, setQuery] = useState(list?.query || '')
  return (
    <section className="machine-items">
      <div className="diagnosis-head">
        <strong>本机信息</strong>
        <small>选择类别后读取，仅在本机显示</small>
      </div>
      <div className="machine-tabs">
        {topics.map(([key, title]) => (
          <button
            type="button"
            key={key}
            aria-pressed={list?.topic === key}
            onClick={() => {
              setQuery('')
              d.inspectMachine(key)
            }}
          >
            {title}
          </button>
        ))}
      </div>
      {list && (
        <>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              d.inspectMachine(list.topic, query)
            }}
          >
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="输入名称筛选，留空查看全部"
              aria-label="筛选本机信息"
              maxLength={90}
            />
            <button className="secondary" disabled={list.loading}>
              <Search size={14} />
              查询
            </button>
          </form>
          {list.loading ? (
            <p role="status" className="hint">
              {spin} 正在读取这台电脑的信息…
            </p>
          ) : list.error ? (
            <p className="warning">{list.error}</p>
          ) : (
            <>
              <div className="machine-rows">
                {list.items.map((it: MachineItem, i: number) => {
                  const name = it.Name || it.name || '未命名'
                  const meta = [
                    it.version,
                    it.source,
                    it.cli ? '命令行候选' : null,
                    it.PNPClass,
                    it.Status,
                    it.DriverVersion,
                    it.CurrentHorizontalResolution && it.CurrentVerticalResolution
                      ? it.CurrentHorizontalResolution + ' × ' + it.CurrentVerticalResolution
                      : null,
                    it.count ? it.count + ' 个进程' : null,
                    it.memory ? Math.round(it.memory / 1048576) + ' MiB' : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')
                  return (
                    <div key={i}>
                      <div>
                        <strong>{name}</strong>
                        <small>{meta}</small>
                        {it.path && <small>{it.path}</small>}
                      </div>
                      <button
                        className="text-button"
                        title="把名称和可用路径插入草稿"
                        onClick={() => d.mentionMachine(name + (it.path ? '（' + it.path + '）' : ''))}
                      >
                        引用
                      </button>
                    </div>
                  )
                })}
                {!list.items.length && <p className="hint">本次查询没有找到匹配项。</p>}
              </div>
              <div className="row">
                <small>
                  共 {list.total} 项
                  {list.total > 50 ? ' · 第 ' + (Math.floor(list.offset / 50) + 1) + ' 页' : ''}
                </small>
                <div className="stretch" />
                <button
                  className="icon small"
                  aria-label="本机信息上一页"
                  disabled={!list.offset}
                  onClick={() => d.inspectMachine(list.topic, list.query, Math.max(0, list.offset - 50))}
                >
                  <ArrowLeft size={14} />
                </button>
                <button
                  className="icon small"
                  aria-label="本机信息下一页"
                  disabled={list.nextOffset == null}
                  onClick={() => d.inspectMachine(list.topic, list.query, list.nextOffset)}
                >
                  <ArrowRight size={14} />
                </button>
              </div>
              <p className="hint">
                {list.coverage || '设备和进程信息来自本次系统查询。'}{' '}
                点「引用」加入草稿，发送任务后模型可见。
              </p>
            </>
          )}
        </>
      )}
    </section>
  )
}
