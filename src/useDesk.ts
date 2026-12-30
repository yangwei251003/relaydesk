import { localDocument } from './localDocument'
import { useEffect, useRef, useState } from 'react'
import { Channel, entry, invited, hasSaved, localMode, cleanLink, openAdmin } from './connection'
import { loadAll, loadChat, put, remove, localGet, localSet, cleanError } from './data'
import * as fs from './files'
import { retain, removeSources, getSource, clearSources } from './attachments'
import { describeFiles, attachmentChunk } from './large-files'
import { imageIntent } from '../shared/image-intent.mjs'
import { ImageReceiver, generatedFile, forgetGenerated, savePng, type Generated } from './generated'
import { createPatch } from 'diff'
import type {
  GitStatus,
  AdminInfo,
  Approval,
  Chat,
  DataFile,
  Dialog,
  Entry,
  Extension,
  WindowChoice,
  Invite,
  Message,
  Mode,
  Model,
  Preferences,
  Project,
  Role,
  Status,
  TreeEntry,
  Wire,
} from './types'

const settings: Preferences = {
  theme: 'system',
  mode: 'agent',
  model: '',
  effort: '',
  collapsed: false,
  save: true,
  attachments: true,
}
import type { Pane } from './Workspaces'
type Draft = {
  image?: boolean
  id: string
  draft: string
  files: DataFile[]
  mode: Mode
  picked: Extension[]
  model?: Model
  effort: string
  chat: string
  project: string
}
export function useDesk(pane: Pane) {
  const [channel] = useState(() => new Channel())
  const [prefs, setPrefs] = useState(() => ({
    ...settings,
    ...localGet<Preferences>('prefs', settings),
  }))
  const [role, setRole] = useState<Role>(localMode ? 'client' : 'web')
  const [status, setStatus] = useState<Status>('idle')
  const [connection, setConnection] = useState<Entry>(entry)
  const [reason, setReason] = useState('')
  const [joinPhase, setJoinPhase] = useState('')
  const [route, setRoute] = useState('')
  const [retrying, setRetrying] = useState(false)
  const inviteBoot = useRef(false)
  const restoring = useRef(false)
  const [check, setCheck] = useState('')
  const [admin, setAdmin] = useState<AdminInfo>()
  const [invite, setInvite] = useState<Invite>()
  const [device, setDevice] = useState<{ id: string; name: string; until: number }>()
  const [env, setEnv] = useState<{
    os: string
    tools: string[]
    scanning?: boolean
    project?: { name: string; marker: string; tool: string; hint: string }[]
  }>()
  const [models, setModels] = useState<Model[]>([])
  const [dialog, setDialog] = useState<Dialog>(
    !localMode && invited && !pane.tab.initial ? 'connect' : '',
  )
  const [toast, setToast] = useState('')
  const toastTimer = useRef(0)
  const [busy, setBusy] = useState(false)
  const [queue, setQueue] = useState<Draft[]>([])
  const [paused, setPaused] = useState(false)
  const [steering, setSteering] = useState<Draft>()
  const [runKey, setRunKey] = useState('')
  const currentRun = useRef('')
  const [recovery, setRecovery] = useState('')
  const lastEvent = useRef(0)
  const lastProbe = useRef(0)
  const [phase, setPhase] = useState('')
  const inFlight = useRef<Draft | undefined>(undefined)
  const submitting = useRef(false)
  const stopping = useRef(false)
  const releaseChat = useRef<(() => void) | undefined>(undefined)
  const [busyText, setBusyText] = useState('')
  const [clock, setClock] = useState(0)
  const [projects, setProjects] = useState<Project[]>([])
  const [selected, setSelected] = useState('')
  const [chats, setChats] = useState<Chat[]>([])
  const [active, setActive] = useState('')
  const [extensions, setExtensions] = useState<Extension[]>([])
  const [skills, setSkills] = useState<Extension[]>([])
  const [portable, setPortable] = useState<Extension[]>([])
  const [catalog, setCatalog] = useState<Extension[]>()
  const [skillPreview, setSkillPreview] = useState<{ id: string; text: string }>()
  function availableSkills(entries: unknown) {
    const approved: Extension[] = Array.isArray(entries)
      ? entries
          .slice(0, 16)
          .filter(
            (x) =>
              x &&
              x.enabled === true &&
              typeof x.id === 'string' &&
              /^portable-[a-f0-9]{32}$/.test(x.id) &&
              typeof x.name === 'string' &&
              typeof x.description === 'string',
          )
          .map((x) => ({
            id: x.id,
            name: x.name.slice(0, 70),
            description: x.description.slice(0, 140),
            kind: 'skill',
            portable: true,
            enabled: true,
          }))
      : []
    setPortable(approved)
    setPicked((old) => old.filter((x) => !x.portable || approved.some((a) => a.id === x.id)))
  }
  const [picked, setPicked] = useState<Extension[]>([])
  const [extensionBusy, setExtensionBusy] = useState(false)
  const [hasWindows, setHasWindows] = useState(false)
  const [projectsRoot, setProjectsRoot] = useState('')
  const [trusted, setTrusted] = useState(false)
  const [computerId, setComputerId] = useState('')
  const [computer, setComputer] = useState(false)
  const [computerBusy, setComputerBusy] = useState(false)
  const [advanced, setAdvanced] = useState(false)
  const [nativeAutomation, setNativeAutomation] = useState(false)
  const [routine, setRoutine] = useState(true)
  const [autoWindow, setAutoWindow] = useState(true)
  const [browserControl, setBrowserControl] = useState(true)
  const [routing, setRouting] = useState(true)
  const [routingRule, setRoutingRule] = useState('')
  const [openness, setOpenness] = useState('')
  const [places, setPlaces] = useState<string[]>([])
  const [capabilities, setCapabilities] = useState<Wire>()
  const [liveLog, setLiveLog] = useState<Wire>()
  const [commandLog, setCommandLog] = useState<Wire>()
  const [inventory, setInventory] = useState<Wire>()
  const [jump, setJump] = useState<{ path: string }>()
  const [more, setMore] = useState<Record<string, number | null>>({})
  function clearComputer() {
    setOpenness('')
    setComputer(false)
    setComputerBusy(false)
    setCapabilities(undefined)
    setCommandLog(undefined)
    setLiveLog(undefined)
    setPlaces([])
    setJump(undefined)
    setInventory(undefined)
    setMore({})
  }
  // Never trust a flag in a task or in saved history. Match a live directory
  // handle and a paired socket in this tab only, including after async work.
  const webGrant = useRef<
    { id: string; folder: FileSystemDirectoryHandle; socket: typeof channel.socket } | undefined
  >(undefined)
  function resetAccess() {
    webGrant.current = undefined
    setTrusted(false)
    clearComputer()
  }
  function matchesGrant(p: Project) {
    const g = webGrant.current
    return (
      !!g &&
      g.id === p.id &&
      g.folder === p.folder &&
      g.socket === channel.socket &&
      g.socket?.readyState === 1
    )
  }
  function enableWebAccess(p: Project) {
    if (
      native ||
      !p.folder ||
      currentProject.current?.folder !== p.folder ||
      channel.socket?.readyState !== 1 ||
      !connected
    )
      return false
    webGrant.current = { id: p.id, folder: p.folder, socket: channel.socket }
    setTrusted(true)
    notify('完全访问已开启 · 本窗口自动审批项目内的文件修改')
    return true
  }
  const [accessId, setAccessId] = useState('')
  const [parallel, setParallel] = useState(false)
  const lazyExtensions = useRef(false)
  const [windowList, setWindowList] = useState<WindowChoice[]>([])
  const [windowPick, setWindowPick] = useState<WindowChoice>()
  const [windowBusy, setWindowBusy] = useState(false)
  const [windowPreview, setWindowPreview] = useState<{ id: string; jpeg: string }>()
  const [windowError, setWindowError] = useState('')
  const [files, setFiles] = useState<DataFile[]>([])
  const runFiles = useRef(new Map<string, DataFile>())
  const [attachment, setAttachment] = useState<DataFile>()
  const [preparing, setPreparing] = useState(false)
  const [preparingInfo, setPreparingInfo] = useState('')
  const preparingNow = useRef(false)
  const fileGeneration = useRef(0)
  const [tree, setTree] = useState<Record<string, TreeEntry[]>>({})
  const [preview, setPreview] = useState<{
    path: string
    text: string
    diff?: boolean
    image?: string
    folder?: boolean
    canOpen?: boolean
    file?: File
  }>()
  const previewRequest = useRef(0)
  const [git, setGit] = useState<GitStatus>()
  const [showFiles, setShowFiles] = useState(false)
  const [approval, setApproval] = useState<Approval>()
  const [draft, setDraftValue] = useState('')
  const [imageChoice, setImageChoice] = useState<boolean | undefined>()
  const receiver = useRef<ImageReceiver | undefined>(undefined)
  const pendingImageWrite = useRef<{ id: string; finish: (reason?: string) => void } | undefined>(
    undefined,
  )
  function setDraft(text: string) {
    setDraftValue(text)
    if (!text) setImageChoice(undefined)
  }
  const [mode, setMode] = useState<Mode>(prefs.mode)
  const [mobile, setMobile] = useState(false)
  const [opening, setOpening] = useState(false)
  const [folderList, setFolderList] = useState<Wire>()
  const browseId = useRef('')
  const browseTimeout = useRef(0)
  function exitBrowse() {
    window.clearTimeout(browseTimeout.current)
    if (browseId.current && native && connected) send({ type: 'cancelBrowse' })
    browseId.current = ''
    setFolderList(undefined)
  }
  function browseFolders(path = '') {
    if (!native || !connected || busy || opening) return
    const id = crypto.randomUUID()
    window.clearTimeout(browseTimeout.current)
    browseId.current = id
    setFolderList((last) => ({ path, places: last?.places, windows: last?.windows, loading: true }))
    if (!send({ type: 'browseFolders', id, path })) {
      setFolderList({ path, error: '连接已断开，请重新连接后再试' })
      return
    }
    browseTimeout.current = window.setTimeout(() => {
      if (browseId.current !== id) return
      browseId.current = ''
      setFolderList({ path, error: '未收到目录信息。可返回粘贴路径或切换目录。' })
      send({ type: 'cancelBrowse' })
    }, 8000)
  }
  const [diagnostic, setDiagnostic] = useState<{ busy: boolean; info: string; scope: string }>()
  const [archived, setArchived] = useState(false)
  const [authorized, setAuthorized] = useState(false)
  const [drag, setDrag] = useState(false)
  const [rename, setRename] = useState('')
  const [confirm, setConfirm] = useState<{
    title: string
    info: string
    action: string
    fn: () => void
  }>()
  const [loaded, setLoaded] = useState(false)
  const composer = useRef<HTMLTextAreaElement>(null)
  const activeRun = useRef('')
  const currentProject = useRef<Project | undefined>(undefined)
  const pendingChat = useRef('')
  const history = useRef<Chat[]>([])
  const savedViews = useRef<Chat[]>([])
  const lastSnapshot = useRef(0)
  const savedConnection = useRef<Entry | undefined>(undefined)
  const paired = useRef(false)
  const native = localMode
  const project = projects.find((x) => x.id === selected)
  const chat = chats.find((x) => x.id === active)
  const model = models.find((m) => m.id === prefs.model) || models.find((m) => m.default) || models[0]
  const effort = model?.efforts.includes(prefs.effort) ? prefs.effort : model?.effort || ''
  const imageAvailable = !!model?.imageGeneration
  const imageRequested =
    mode === 'agent' &&
    (imageChoice ??
      (imageIntent(draft) && !picked.length && !windowPick && files.every((f) => f.kind === 'image')))
  function chooseImage(enable: boolean) {
    if (enable) {
      if (!imageAvailable) return notify('请让主机更新到支持 ImageGen 的版本并核实模型能力')
      if (picked.length || windowPick || files.some((f) => f.kind !== 'image'))
        return notify('使用 ImageGen 前请移除插件、窗口和非图片附件')
      if (draft === '/') setDraftValue('')
      setMode('agent')
    }
    setImageChoice(enable)
    window.setTimeout(() => composer.current?.focus(), 60)
  }
  const pendingCount = (__HOST_UI__ && admin?.devices.filter((d) => d.status === 'pending').length) || 0
  const connected = status === 'connected'
  const notify = (s: string) => {
    window.clearTimeout(toastTimer.current)
    setToast(s)
    toastTimer.current = window.setTimeout(() => setToast(''), 4200)
  }
  const config = (patch: Partial<Preferences>) => {
    setPrefs((p) => {
      const t = { ...p, ...patch }
      localSet('prefs', t)
      return t
    })
  }
  function modal(d: Dialog) {
    if (__HOST_UI__ && d === 'admin' && !channel.owner) return
    if (d === 'extensions' && lazyExtensions.current) refreshExt()
    setDialog(d)
    setMobile(false)
  }
  function close() {
    if (native && folderList) exitBrowse()
    setDialog('')
    setAttachment(undefined)
    setConfirm(undefined)
  }
  function ensure(title: string, info: string, action: string, fn: () => void) {
    setConfirm({ title, info, action, fn })
    modal('confirm')
  }
  function send(m: Wire) {
    return channel.send(m)
  }
  function adminOp(action: string, fields: Wire = {}) {
    if (!__HOST_UI__ || !channel.owner || !native) return
    send({ type: 'admin', action, ...fields })
  }
  const canComputer = native && connected && role === 'client' && !!computerId
  function toggleComputer() {
    if (!canComputer || !advanced || computerBusy || (!computer && (busy || queue.length || opening)))
      return
    if (computer && busy) {
      stopping.current = true
      setPaused(true)
    }
    if (
      send({
        type: 'computerAccess',
        id: computerId,
        scope: project?.path,
        enable: !computer,
        routine,
        browser: browserControl && nativeAutomation,
        autoWindow: autoWindow && hasWindows && browserControl && nativeAutomation,
      })
    ) {
      setComputerBusy(true)
      if (computer) close()
    }
  }
  function probeTools() {
    if (!canComputer || !project?.path || busy || computerBusy) return
    if (send({ type: 'capabilities', scope: project.path, probe: true })) setComputerBusy(true)
  }
  function readLog(id: string, offset = 0, query = '') {
    if (native && connected && project?.path)
      send({ type: 'readLog', id, offset, query, scope: project.path })
  }
  function changeAccess() {
    if (computer) {
      toggleComputer()
      return
    }
    if (!connected || !project) return
    if (!native && project.folder) {
      if (matchesGrant(project)) {
        resetAccess()
        if (activeRun.current) stop()
        notify('已收回完全访问，后续文件修改需要确认')
      } else if (!busy) {
        ensure(
          '为当前项目开启完全访问？',
          '本窗口将自动创建文件夹、写入和修改「' +
            project.name +
            '」内的文件和代码。仍会核对路径和外部改动。网页不能运行系统命令。切换项目、断开连接、刷新或手动收回后失效。',
          '开启完全访问',
          () => enableWebAccess(project),
        )
      }
      return
    }
    if (role !== 'client' || !accessId || !project.path) return
    const action = { type: 'projectAccess', scope: project.path, id: accessId }
    if (trusted) {
      send({ ...action, enable: false })
      return
    }
    if (busy) return notify('任务完成后可开启完全访问')
    ensure(
      '为当前项目开启完全访问？',
      '本窗口将允许模型自动修改「' +
        project.path +
        '」中的文件、运行开发命令并使用你选定的插件和应用窗口。程序使用当前 Windows 或系统用户权限，可能联网、修改项目外的文件。仅对可信内容开启。关闭窗口、断线、切换项目或手动收回时失效。',
      '开启完全访问',
      () => send({ ...action, enable: true }),
    )
  }
  function changeChat(id: string, fn: (c: Chat) => Chat) {
    const next = history.current.map((c) => (c.id === id ? fn(c) : c))
    history.current = next
    setChats(next)
  }
  function append(item: Message, where = activeRun.current) {
    if (!where) return
    changeChat(where, (c) => ({ ...c, messages: [...c.messages, { at: Date.now(), ...item }] }))
  }
  function final(reason?: string, status?: string, tokens = 0) {
    const id = activeRun.current
    if (!id) return
    if (inFlight.current) recoverSteer()
    else setPaused(status !== 'completed' || stopping.current)
    stopping.current = false
    setRunKey('')
    receiver.current?.cancel()
    receiver.current = undefined
    currentRun.current = ''
    setPhase('')
    releaseChat.current?.()
    releaseChat.current = undefined
    if (reason || status === 'interrupted') append({ role: 'event', text: reason || '已停止当前任务' })
    changeChat(id, (c) => ({
      ...c,
      unconfirmed: false,
      updated: Date.now(),
      usage: (c.usage || 0) + tokens,
    }))
    lastSnapshot.current = 0
    setBusy(false)
    setBusyText('')
    setLiveLog(undefined)
    setApproval(undefined)
    activeRun.current = ''
    runFiles.current.clear()
    waiting.current = []
    processing.current = false
  }
  function connectionFail(msg: string) {
    setRecovery('')
    exitBrowse()
    resetAccess()
    setAccessId('')
    setParallel(false)
    clearWindow()
    setRoute('')
    setRetrying(false)
    final(msg)
    paired.current = false
    setStatus('offline')
    setReason(msg)
    setCheck('')
    setDevice(undefined)
    setOpening(false)
    setExtensionBusy(false)
  }
  function connect(data: Entry) {
    try {
      setRetrying(false)
      const parsed = cleanLink(data.url.trim())
      const next = { name: data.name.trim(), url: parsed.url, code: data.code || parsed.code }
      if (!next.name || next.name.length > 36) throw Error('请输入设备名称')
      setConnection(next)
      savedConnection.current = next
      paired.current = true
      setCheck('')
      setReason('')
      channel.pair(next)
    } catch (e) {
      setReason(e instanceof TypeError ? '请粘贴完整的主机邀请链接' : cleanError(e))
    }
  }
  function resetChat() {
    if (busy || queue.length || submitting.current) {
      if (parallel && connected) pane.create(undefined, project)
      else notify('请先连接新版主机，或先完成当前任务')
      return
    }
    fileGeneration.current++
    clearWindow()
    setActive('')
    setDraft('')
    setPicked([])
    setFiles([])
    setMode(prefs.mode)
    setMobile(false)
    close()
    window.setTimeout(() => composer.current?.focus(), 80)
  }
  function updateTree(path: string, entries: TreeEntry[]) {
    setTree((old) => ({ ...old, [path]: entries }))
  }
  async function list(path = '', p = currentProject.current, offset = 0) {
    if (!p) return
    try {
      if (p.kind === 'native') {
        send({ type: 'list', path, offset, scope: p.path, page: true })
        return
      }
      const data = await fs.list(p.folder!, path)
      if (currentProject.current?.id === p.id) updateTree(path, data)
    } catch (e) {
      notify(cleanError(e))
    }
  }
  async function showFile(path: string) {
    try {
      if (!project || !authorized) throw Error('请先授权本机项目')
      if (native) {
        send({ type: 'read', path })
        return
      }
      const f = await fs.fileAt(project.folder!, path)
      await previewFile(f, path)
    } catch (e) {
      notify(cleanError(e))
    }
  }
  async function previewFile(file: File, path: string, canOpen = false) {
    const generation = ++previewRequest.current
    const p = currentProject.current
    setPreview({ path, text: '正在本机读取…', file, canOpen })
    modal('preview')
    try {
      const asset = await fs.attach(file)
      if (generation !== previewRequest.current || p !== currentProject.current) return
      setPreview({
        path,
        file,
        canOpen,
        image: asset.kind === 'image' ? asset.data : undefined,
        text:
          asset.kind === 'text'
            ? asset.data.slice(0, 160000) +
              (asset.data.length > 160000 ? '\n… 预览显示前 16 万字。' : '')
            : '',
      })
    } catch {
      if (generation === previewRequest.current && p === currentProject.current)
        setPreview({ path, file, canOpen, text: '此文件不能直接预览，请用本机应用打开。' })
    }
  }
  function openItem(path: string, action: 'open' | 'reveal') {
    if (native && project?.path && authorized && connected)
      send({ type: 'openLocalFile', action, scope: project.path, path })
    else void showFile(path)
  }
  function startProject(p: Project, keepDraft = false) {
    if (!native && !matchesGrant(p)) resetAccess()
    clearWindow()
    const next = [p, ...projects.filter((x) => x.id !== p.id)]
    setProjects(next)
    currentProject.current = p
    setSelected(p.id)
    setAuthorized(true)
    setTree({})
    setPreview(undefined)
    setGit(undefined)
    void put('projects', p).catch(() => notify('浏览器未保存目录权限，请在下次打开时重新选择'))
    localSet('lastProject', p.id)
    setOpening(false)
    setMobile(false)
    const resume = pendingChat.current
    pendingChat.current = ''
    if (resume) {
      setActive(resume)
      setMode(history.current.find((x) => x.id === resume)?.mode || prefs.mode)
      setPicked([])
      setDraft('')
      setFiles([])
      close()
    } else if (keepDraft) {
      setActive('')
      setMode('agent')
      close()
    } else resetChat()
    if (p.folder) void list('', p)
  }
  async function chooseProject(p: Project, resume = '') {
    if (opening) return
    if (busy || queue.length || submitting.current) {
      if (parallel && connected) pane.create(undefined, p)
      else notify('当前对话还有任务，请先完成或取消')
      return
    }
    pendingChat.current = resume
    if (p.kind === 'native') {
      if (!connected) {
        notify('请先连接主机')
        modal('connect')
        return
      }
      setOpening(true)
      if (!send({ type: 'folder', path: p.path, lazy: true })) setOpening(false)
      return
    }
    try {
      if (!(await fs.canRead(p, true))) throw Error('项目授权已过期，请重新选择文件夹')
      startProject(p)
    } catch (e) {
      notify(cleanError(e))
      pendingChat.current = ''
    }
  }
  async function saveMemory(memory: string, recall: boolean) {
    if (!project || memory.length > 5000) return
    const next = {
      ...project,
      memory: memory.trim(),
      memoryUpdated: memory.trim() ? Date.now() : undefined,
      recall,
    }
    try {
      await put('projects', next)
      setProjects((items) => items.map((x) => (x.id === next.id ? next : x)))
      if (currentProject.current?.id === next.id) currentProject.current = next
      close()
      notify('项目记忆已保存在此设备')
    } catch {
      notify('项目记忆保存失败，请检查浏览器可用空间')
    }
  }
  async function openFolder(
    kind: 'private' | 'disk' | 'native',
    value = '',
    newName?: string,
    quick = false,
  ) {
    if (busy || opening || submitting.current) return
    if (queue.length) return notify('请先完成或清空队列，或打开新对话标签')
    setOpening(true)
    pendingChat.current = ''
    try {
      if (kind === 'native') {
        if (!connected) {
          setOpening(false)
          modal('connect')
          return
        }
        if (!send({ type: 'folder', path: value, newName, quick, lazy: true })) setOpening(false)
        return
      }
      const p = kind === 'disk' ? await fs.selectDisk(value) : await fs.privateProject(value)
      if (kind === 'disk')
        for (const old of projects) {
          if (old.folder && (await p.folder!.isSameEntry(old.folder))) {
            p.id = old.id
            break
          }
        }
      startProject(p)
    } catch (e) {
      notify(cleanError(e))
    } finally {
      if (kind !== 'native') setOpening(false)
    }
  }
  async function importProject(files: File[]) {
    if (busy || opening || native) return
    setOpening(true)
    pendingChat.current = ''
    try {
      const result = await fs.importFolder(files)
      startProject(result.project)
      notify(
        '导入了 ' + result.count + ' 个文件，已过滤 ' + result.skipped + ' 项。更改只影响浏览器副本。',
      )
    } catch (e) {
      notify(cleanError(e))
    } finally {
      setOpening(false)
    }
  }
  function clearCurrentProject() {
    const current = currentProject.current
    if (native && connected && current?.path) send({ type: 'closeProject', scope: current.path })
    resetAccess()
    setAccessId('')
    clearWindow()
    currentProject.current = undefined
  }
  function removeProject(p: Project) {
    if (p.id === selected && (busy || opening || queue.length)) return notify('请先完成当前项目的任务')
    ensure(
      '从列表移除项目？',
      p.name + ' 的磁盘文件不会删除。已有对话仍保留在此浏览器。',
      '移除',
      () => {
        void remove('projects', p.id)
        setProjects((old) => old.filter((x) => x.id !== p.id))
        if (selected === p.id) {
          setSelected('')
          clearCurrentProject()
          setTree({})
          setShowFiles(false)
          setActive('')
          localSet('lastProject', '')
        }
      },
    )
  }
  async function openChat(c: Chat) {
    if (pane.jump(c.id)) {
      close()
      setMobile(false)
      return
    }
    if (busy || queue.length || submitting.current) {
      if (parallel && connected) {
        close()
        pane.create(
          c,
          projects.find((x) => x.id === c.project),
        )
      } else notify('请先连接新版主机，或先完成当前任务')
      return
    }
    const p = projects.find((x) => x.id === c.project)
    if (p && (p.id !== selected || !authorized)) {
      await chooseProject(p, c.id)
      return
    }
    if (!p) {
      clearCurrentProject()
      setSelected('')
      setAuthorized(false)
      setTree({})
      setShowFiles(false)
    }
    resetChat()
    setActive(c.id)
    setMode(c.mode)
  }
  function removeChat(c: Chat) {
    ensure(
      '删除这段对话？',
      '将从此浏览器删除「' + c.title + '」的本地记录，项目文件不会受影响。',
      '删除',
      () => {
        history.current = history.current.filter((x) => x.id !== c.id)
        setChats(history.current)
        void remove('chats', c.id)
        forgetGenerated(c.id)
        void removeSources(c.id).catch(() => notify('未能清理附件，可在设置中重试'))
        if (c.id === active) setActive('')
      },
    )
  }
  function beginRename(c: Chat) {
    setRename(c.title)
    pendingChat.current = c.id
    modal('rename')
  }
  const editingChat = useRef(false)
  async function editChat(id: string, patch: Partial<Pick<Chat, 'title' | 'pinned' | 'archived'>>) {
    const original = history.current.find((c) => c.id === id)
    if (editingChat.current || !original || busy) return false
    editingChat.current = true
    try {
      const next = { ...original, ...patch }
      if (prefs.save && loaded) await put('chats', next)
      if (!history.current.includes(original)) return false
      savedViews.current = savedViews.current.map((c) => (c.id === id ? next : c))
      changeChat(id, () => next)
      return true
    } catch {
      notify('未能保存，浏览器的本地存储可能已满')
      return false
    } finally {
      editingChat.current = false
    }
  }
  async function doRename() {
    const id = pendingChat.current
    if (
      rename.trim() &&
      (await editChat(id, { title: rename.trim().slice(0, 70) })) &&
      pendingChat.current === id
    ) {
      pendingChat.current = ''
      close()
    }
  }
  async function attach(incoming: File[]) {
    if (!incoming.length) return
    if (preparingNow.current) return notify('请等待上一批附件处理完成')
    preparingNow.current = true
    const generation = fileGeneration.current
    setPreparing(true)
    try {
      if (files.length + incoming.length > 20) throw Error('最多可添加 20 个附件')
      if (
        incoming.reduce((n, f) => n + f.size, 0) +
          files.reduce((n, f) => n + (f.source?.size || f.size), 0) >
        256 * 1024 * 1024
      )
        throw Error('单次原件总大小最多 256 MB')
      const a: DataFile[] = []
      const images = [
        ...files.filter((f) => f.kind === 'image').map((f) => f.size),
        ...incoming.filter((f) => f.type.startsWith('image/')).map((f) => f.size),
      ].sort((a, b) => a - b)
      let budget = 5_500_000
      let perImage = 5 * 1024 * 1024
      for (const [i, size] of images.entries()) {
        const share = Math.floor(budget / (images.length - i))
        if (size >= share) {
          perImage = Math.min(perImage, share)
          break
        }
        budget -= size
      }
      for (let i = 0; i < incoming.length; i += 2) {
        if (generation !== fileGeneration.current) return
        setPreparingInfo(
          incoming.length > 1
            ? ' · 第 ' +
                (i + 1) +
                (i + 1 < incoming.length ? '–' + (i + 2) : '') +
                ' / ' +
                incoming.length +
                ' 项'
            : '…',
        )
        const items = await Promise.all(
          incoming.slice(i, i + 2).map(async (source) => ({
            ...(await fs.attach(source, perImage)),
            id: crypto.randomUUID(),
            source,
          })),
        )
        a.push(...items)
      }
      if (generation !== fileGeneration.current) return
      const resized = await fs.fitImages([...files, ...a])
      if (generation !== fileGeneration.current) return
      if (
        resized.size ||
        (perImage < 5 * 1024 * 1024 &&
          a.some((f) => f.kind === 'image' && f.source && f.source.size > f.size))
      )
        notify('已为本轮图片调整发送尺寸，设备上的原件保持不变')
      setFiles((old) => {
        const next = old.concat(a).map((f) => resized.get(f.id || '') || f)
        if (next.length > 20) {
          queueMicrotask(() => notify('附件总量过大，请分开发送'))
          return old
        }
        return next
      })
    } catch (e) {
      notify(cleanError(e))
    } finally {
      setPreparing(false)
      preparingNow.current = false
    }
  }
  async function editGenerated(id: string) {
    try {
      const f = await generatedFile(id)
      if (!imageAvailable || picked.length || windowPick || files.some((x) => x.kind !== 'image'))
        return notify('请先连接支持 ImageGen 的主机，并移除其他插件和非图片附件')
      await attach([f])
      chooseImage(true)
    } catch (e) {
      notify(cleanError(e))
    }
  }
  function pendingSave() {
    return pendingImageWrite.current
  }
  async function saveGenerated(img: Generated, auto = false) {
    const p = currentProject.current
    if (!p || (!p.folder && !p.path)) throw Error('请打开当前设备的项目，或直接下载原图')
    const allowed = () =>
      currentProject.current?.id === p.id &&
      (!auto || (!stopping.current && (native ? trusted : matchesGrant(p))))
    if (p.folder) await savePng(p.folder, img, allowed)
    else if (native && p.path) {
      if (pendingSave()) throw Error('请等待上一张图片保存完成')
      const file = await generatedFile(img.id)
      if (pendingSave()) throw Error('请等待上一张图片保存完成')
      if (
        !allowed() ||
        file.name !== img.name ||
        file.type !== 'image/png' ||
        file.size > 32 * 1024 * 1024
      )
        throw Error('无法保存当前图片')
      const id = crypto.randomUUID()
      const size = 768 * 1024
      const total = Math.ceil(file.size / size)
      const receipt = new Promise<string>((ok) => {
        const timer = window.setTimeout(() => finish('等待本机保存超时，请检查项目目录'), 24000)
        function finish(reason = '') {
          clearTimeout(timer)
          if (pendingImageWrite.current?.id === id) pendingImageWrite.current = undefined
          ok(reason)
        }
        pendingImageWrite.current = { id, finish }
      })
      try {
        for (let part = 0; part < total; part++) {
          const data = await new Promise<string>((ok, fail) => {
            const r = new FileReader()
            r.onload = () => ok(String(r.result).split(',')[1])
            r.onerror = () => fail(Error('读取原图失败'))
            r.readAsDataURL(file.slice(part * size, (part + 1) * size))
          })
          if (
            !allowed() ||
            pendingImageWrite.current?.id !== id ||
            !send({ type: 'saveImage', id, scope: p.path, part, total, name: img.name, data, auto })
          )
            throw Error('图片保存已取消，请查看项目目录')
        }
        const reason = await receipt
        if (reason) throw Error(reason)
      } finally {
        if (pendingSave()?.id === id) pendingSave()?.finish()
      }
    } else throw Error('当前项目不可用')
    void list()
  }
  async function receiveImage(m: Wire) {
    const active = receiver.current
    if (
      !active ||
      !currentRun.current ||
      m.run !== currentRun.current ||
      stopping.current ||
      !activeRun.current
    )
      return
    const valid = () => active === receiver.current && m.run === currentRun.current && !stopping.current
    const ack = (ok: boolean) => {
      if (valid()) send({ type: 'imageAck', id: m.id, run: m.run, ok })
    }
    try {
      const img = await active.accept(m)
      if (!valid()) return
      setBusyText('正在接收原图 · ' + (m.part + 1) + ' / ' + m.total)
      if (img) {
        const p = currentProject.current
        if (p && (native ? trusted : matchesGrant(p))) {
          try {
            await saveGenerated(img, true)
            img.path = img.name
          } catch (e) {
            notify('原图已收到，项目保存失败。' + cleanError(e))
          }
        }
        if (!valid()) return
        append({ role: 'assistant', text: '已生成图片', generated: img }, active.chat)
        setBusyText('原图已收到')
      }
      ack(true)
    } catch (e) {
      if (valid()) {
        append({ role: 'event', text: cleanError(e) })
        ack(false)
      }
    }
  }
  async function viewAttachment(id: string) {
    try {
      const source = await getSource(id)
      setAttachment({ ...(await fs.attach(source)), id, source })
      modal('attachment')
    } catch (e) {
      notify(cleanError(e))
    }
  }
  function purgeFiles() {
    ensure(
      '清空此浏览器的附件副本？',
      '已保存的附件副本会被删除。对话文字和磁盘上的原文件保留。',
      '清空副本',
      () => {
        forgetGenerated()
        void clearSources()
          .then(() => notify('已清空本地附件副本'))
          .catch(() => notify('清理失败，请检查浏览器存储'))
      },
    )
  }
  async function importSkill(f: File) {
    try {
      const ext = await fs.loadSkill(f)
      await put('skills', ext)
      setSkills((old) => [ext, ...old])
      notify('已存到此浏览器，选择后随下一条消息发送')
    } catch (e) {
      notify(cleanError(e))
    }
  }
  function extension(x: Extension) {
    if (!x.enabled) return
    if (picked.some((item) => item.id === x.id)) setPicked((a) => a.filter((c) => c.id !== x.id))
    else if (picked.length >= 6) notify('每次最多选择 6 个扩展')
    else setPicked((items) => [...items, x])
  }
  function forgetSkill(x: Extension) {
    void remove('skills', x.id)
    setSkills((old) => old.filter((a) => a.id !== x.id))
    setPicked((v) => v.filter((a) => a.id !== x.id))
  }
  function clearWindow() {
    setWindowPreview(undefined)
    setWindowPick(undefined)
    setWindowList([])
    setWindowBusy(false)
    setWindowError('')
  }
  function listWindows() {
    if (!hasWindows || !native || role !== 'client' || busy || windowBusy || !connected) return
    if (!project?.path || !authorized) {
      modal('project')
      return
    }
    clearWindow()
    modal('windows')
    if (send({ type: 'windowList', scope: project.path })) setWindowBusy(true)
  }
  function openLocal(app: 'terminal' | 'files' | 'calculator' | 'notepad') {
    if (!hasWindows || !native || role !== 'client' || busy || !connected) return
    if (!project?.path || !authorized) {
      modal('project')
      return
    }
    send({ type: 'localApp', app, scope: project.path })
  }
  function refreshExt() {
    if (connected && native && !extensionBusy) {
      setExtensionBusy(true)
      send({ type: 'extensions' })
    }
  }
  async function applyWebChange(
    p: Project,
    proposal: NonNullable<Approval['proposal']>,
    automatic: boolean,
  ) {
    const run = activeRun.current
    const key = currentRun.current
    const socket = channel.socket
    const valid = () =>
      !!run &&
      activeRun.current === run &&
      key === currentRun.current &&
      !stopping.current &&
      currentProject.current?.folder === p.folder &&
      socket === channel.socket &&
      socket?.readyState === 1 &&
      (!automatic || matchesGrant(p))
    if (!p.folder || !valid()) throw Error('项目或授权已变更')
    await fs.commit(p.folder, proposal, valid)
    if (!valid()) throw Error('请检查项目实际结果，任务已停止')
    const diff = proposal.folder
      ? ''
      : createPatch(proposal.path, proposal.previous || '', proposal.next).slice(0, 50000)
    append(
      {
        role: 'activity',
        text: (automatic ? '完全访问 · 已应用 ' : '已应用 ') + proposal.path,
        changes: [{ path: proposal.path, diff, folder: !!proposal.folder }],
      },
      run,
    )
    void list()
    return '已在用户设备写入并核实 ' + proposal.path
  }
  async function handleFile(m: Wire) {
    const p = currentProject.current
    const run = activeRun.current
    const key = currentRun.current
    const answer = (ok: boolean, text: string) => {
      if (run && activeRun.current === run && key === currentRun.current && !stopping.current)
        send({ type: 'answer', id: m.id, text, ok })
    }
    try {
      const args = typeof m.args === 'string' ? JSON.parse(m.args) : m.args
      if (m.tool === 'local_document' && native && run) {
        const result = await localDocument(args)
        if (run === activeRun.current && key === currentRun.current && !stopping.current) {
          send({ type: 'answer', id: m.id, ok: true, ...result })
        }
        return
      }
      if (m.tool === 'read_attachment' && run) {
        const result = attachmentChunk(runFiles.current, args)
        const label = (args.query ? '检索附件 ' : '分段读取 ') + runFiles.current.get(args.key)?.name
        append({ role: 'activity', text: label })
        answer(true, JSON.stringify(result))
        return
      }
      if (native || !p?.folder || !run) throw Error('没有授权的浏览器目录')
      if (['write_file', 'replace_text', 'make_folder'].includes(m.tool)) {
        if (history.current.find((x) => x.id === run)?.mode !== 'agent') throw Error('当前模式为只读')
        const proposal = await fs.prepare(p.folder, m.tool, args)
        if (
          run !== activeRun.current ||
          key !== currentRun.current ||
          stopping.current ||
          currentProject.current?.folder !== p.folder
        )
          return
        if (matchesGrant(p)) {
          setBusyText('自动应用 ' + proposal.path)
          answer(true, await applyWebChange(p, proposal, true))
          return
        }
        setApproval({ id: m.id, kind: 'file', proposal })
        setBusyText('等待确认更改')
        return true
      }
      const label =
        (
          { project_tree: '读取目录', read_file: '读取文件', find_text: '搜索项目' } as Record<
            string,
            string
          >
        )[m.tool] || '读取项目'
      const text = label + ' ' + (args?.path || args?.query || p.name)
      setBusyText(text)
      append({ role: 'activity', text })
      const result = await fs.inspect(p.folder, m.tool, args)
      answer(true, JSON.stringify(result).slice(0, 96000))
    } catch (e) {
      answer(false, cleanError(e))
    }
  }
  const waiting = useRef<Wire[]>([])
  const processing = useRef(false)
  async function requestNext() {
    if (processing.current || !activeRun.current) return
    const m = waiting.current.shift()
    if (!m) return
    processing.current = true
    if (m.kind === 'file') {
      const run = activeRun.current
      if (!(await handleFile(m)) && run === activeRun.current) {
        if (!stopping.current) setBusyText('正在等待模型回复')
        processing.current = false
        void requestNext()
      }
    } else {
      setApproval(m as Approval)
      setBusyText('等待你的确认')
    }
  }
  function acceptAndTrust() {
    if (
      !approval ||
      !connected ||
      !busy ||
      !project ||
      !activeRun.current ||
      stopping.current ||
      history.current.find((x) => x.id === activeRun.current)?.mode !== 'agent'
    )
      return
    if (!native && approval.proposal && enableWebAccess(project)) {
      void answer(true, undefined, true)
    } else if (
      role === 'client' &&
      native &&
      project.path &&
      accessId &&
      ['approval', 'localFile'].includes(approval.kind)
    ) {
      send({
        type: 'projectAccess',
        scope: project.path,
        id: accessId,
        pending: approval.id,
        enable: true,
      })
    }
  }
  async function answer(
    ok: boolean,
    answers?: Record<string, { answers: string[] }>,
    automatic = false,
  ) {
    if (!approval || !busy) return
    const { id, proposal } = approval
    const key = currentRun.current
    setApproval(undefined)
    let text = ok ? '用户已同意' : '用户拒绝了此操作。请不要重复请求。'
    if (ok && proposal && !native) {
      try {
        if (!currentProject.current?.folder) throw Error('项目已断开')
        text = await applyWebChange(currentProject.current, proposal, automatic)
      } catch (e) {
        ok = false
        text = cleanError(e)
        notify(text)
      }
    }
    if (key !== currentRun.current || !activeRun.current || stopping.current) return
    if (activeRun.current) send({ type: 'answer', id, ok, text, answers: answers || {} })
    setBusyText('正在处理')
    processing.current = false
    void requestNext()
  }
  const canSteer =
    !imageRequested &&
    !receiver.current &&
    !!runKey &&
    parallel &&
    busy &&
    !files.length &&
    !picked.length &&
    !steering
  function compose(): Draft {
    return {
      id: crypto.randomUUID(),
      draft: draft.trim(),
      image: imageRequested,
      files,
      mode,
      picked,
      model,
      effort,
      chat: chat?.id || '',
      project: selected,
    }
  }
  function clearInput() {
    setDraft('')
    setFiles([])
    setPicked([])
  }
  function recoverSteer() {
    const item = inFlight.current
    if (!item) return
    inFlight.current = undefined
    setSteering(undefined)
    setPaused(true)
    setQueue((old) => [item, ...old])
    notify('未确认补充是否生效，已保留在暂停队列，请核对后再继续')
  }
  function editQueued(index: number) {
    const item = queue[index]
    if (!item) return
    if (preparingNow.current || draft || files.length || picked.length)
      return notify('请先处理当前输入框内容')
    setQueue((old) => old.filter((q) => q.id !== item.id))
    setDraft(item.draft)
    setImageChoice(item.image)
    setFiles(item.files)
    setMode(item.mode)
    setPicked(item.picked)
    if (item.model) config({ model: item.model.id, effort: item.effort })
    composer.current?.focus()
  }
  function removeQueued(index: number) {
    setQueue((old) => old.filter((_, i) => i !== index))
  }
  function earlier(index: number) {
    if (index < 1) return
    setQueue((old) => {
      const next = old.slice()
      if (next[index]) [next[index - 1], next[index]] = [next[index], next[index - 1]]
      return next
    })
  }
  async function submit(
    order: 'queue' | 'steer' = prefs.followup === 'steer' && canSteer ? 'steer' : 'queue',
  ) {
    if (preparingNow.current || submitting.current) return
    const item = compose()
    if (!item.draft && !item.files.length) return composer.current?.focus()
    if (busy || activeRun.current || queue.length) {
      if (!connected || !item.chat || windowPick) return notify('请先完成配对并移除窗口选择')
      if (order === 'steer' && busy) {
        if (!canSteer || !item.draft || stopping.current)
          return notify('当前只能补充纯文字，附件和技能可排队发送')
        inFlight.current = item
        setSteering(item)
        clearInput()
        if (!send({ type: 'steer', run: runKey, id: item.id, text: item.draft })) recoverSteer()
        return
      }
      if (queue.length >= 30) return notify('队列中已有 30 条待发送内容')
      if (
        [...queue, item].flatMap((q) => q.files).reduce((n, f) => n + f.data.length, 0) >
        256 * 1024 * 1024
      )
        return notify('排队附件过多，请在前一轮完成后添加')
      setQueue((old) => [...old, item])
      clearInput()
      return
    }
    await dispatch(item, false)
  }
  async function lockConversation(id: string) {
    if (!navigator.locks) return true
    return new Promise<boolean>((resolve) => {
      void navigator.locks
        .request('relaydesk-chat:' + id, { ifAvailable: true }, async (lock) => {
          if (!lock) {
            resolve(false)
            return
          }
          await new Promise<void>((release) => {
            releaseChat.current = release
            resolve(true)
          })
        })
        .catch(() => resolve(false))
    })
  }
  async function dispatch(item: Draft, fromQueue: boolean) {
    if (submitting.current || activeRun.current) return
    if (item.project !== selected || item.chat !== (chat?.id || '')) {
      setPaused(true)
      notify('项目或对话已变更，队列已暂停')
      return
    }
    submitting.current = true
    try {
      const ok = await submitNow(item, fromQueue)
      if (ok && fromQueue) setQueue((old) => old.filter((x) => x.id !== item.id))
      if (!ok && fromQueue) setPaused(true)
    } catch (e) {
      setPaused(true)
      notify(cleanError(e))
    } finally {
      submitting.current = false
      if (!activeRun.current) {
        releaseChat.current?.()
        releaseChat.current = undefined
      }
    }
  }
  async function submitNow(
    { draft, files, mode, picked, model, effort, image }: Draft,
    fromQueue: boolean,
  ) {
    if (busy || activeRun.current || (!fromQueue && preparingNow.current)) return
    if (windowBusy) {
      notify('请等待窗口列表加载完毕')
      return
    }
    if (!fromQueue && windowPick && (mode !== 'agent' || windowPick.expires <= Date.now())) {
      if (windowPick.expires <= Date.now()) {
        clearWindow()
        notify('窗口选择已过期，请重新选择')
      } else notify('操作窗口需要执行模式。也可以移除选择的窗口。')
      return
    }
    if (image && !model?.imageGeneration)
      return notify('当前主机没有确认 ImageGen 支持。请更新主机，或关闭生图标签继续普通对话')
    if (image && (picked.length || (!fromQueue && windowPick) || files.some((f) => f.kind !== 'image')))
      return notify('ImageGen 仅接收描述和参考图片，请移除插件、窗口和其他附件')
    if (image && !draft.replace(/^\/(?:image|imagegen|生图)(?:\s|$)/i, '').trim())
      return notify('请描述要生成的图片或要做的修改')
    const prompt = draft.trim() || (files.length ? '请分析这些附件。' : '')
    if (!prompt) {
      composer.current?.focus()
      return
    }
    if (!connected) {
      modal('connect')
      return
    }
    if (native && !project && !image) {
      modal('project')
      return
    }
    if (project?.folder && !authorized) {
      try {
        if (!(await fs.canRead(project, true))) throw Error('请重新授权此目录')
        setAuthorized(true)
      } catch (e) {
        notify(cleanError(e))
        return
      }
    }
    const activeSkills = picked
      .filter((x) => x.instruction)
      .map((x) => x.instruction)
      .join('\n\n')
    if (activeSkills.length > 18000) {
      notify('所选技能的指令超过 18,000 字，请减少选择')
      return
    }
    if (files.some((f) => f.kind === 'image') && model && !model.images) {
      notify('当前模型不支持图片，请更换模型')
      return
    }
    const attachments = describeFiles(files, parallel && role !== 'owner')
    const now = Date.now()
    const c = chat || {
      id: crypto.randomUUID(),
      title: prompt.replace(/\s+/g, ' ').slice(0, 44),
      messages: [],
      project: selected,
      created: now,
      updated: now,
      mode,
    }
    if (!(await lockConversation(c.id))) return notify('这个对话已在其他窗口执行，请新建另一个对话')
    if (chat && prefs.save) {
      // A different tab may have finished while this one was in the background.
      // Recheck under the conversation lock before saving a new turn.
      const stored = await loadChat(c.id).catch(() => undefined)
      if (stored && stored.updated > c.updated) {
        savedViews.current = savedViews.current.map((x) => (x.id === c.id ? stored : x))
        changeChat(c.id, () => stored)
        return notify('另一个窗口已更新对话。请核对最新回复后再发送')
      }
    }
    if (
      !channel.socket ||
      channel.socket.readyState !== 1 ||
      currentProject.current?.id !== (selected || undefined)
    )
      return notify('连接或项目已变化，消息未发送')
    if (!chat) {
      history.current = [c, ...history.current]
      setActive(c.id)
    }
    const context = c.messages
      .filter((x) => ['assistant', 'user'].includes(x.role))
      .slice(-16)
      .map(({ role, text }) => ({ role, text: text.slice(-2980) }))
    const recall =
      project?.recall && prefs.save
        ? history.current
            .filter((x) => x.project === project.id && x.id !== c.id && !x.archived)
            .sort((a, b) => b.updated - a.updated)
            .slice(0, 4)
            .map((x) =>
              [
                x.title,
                ...x.messages
                  .filter((m) => m.role === 'user' || m.role === 'assistant')
                  .slice(-2)
                  .map((m) => m.role + ' ' + m.text.slice(-620)),
              ].join('\n'),
            )
            .join('\n\n')
        : ''
    const remember = prefs.save && prefs.attachments
    const msg: Message = {
      role: 'user',
      text: prompt,
      at: now,
      files: files
        .map(({ name, kind, id }) => ({ name, kind, id: remember ? id : undefined }))
        .concat(picked.map((x) => ({ name: x.name, kind: x.kind as any, id: undefined }))),
    }
    changeChat(c.id, (x) => ({
      ...x,
      updated: now,
      mode,
      unconfirmed: true,
      messages: [
        ...x.messages,
        ...(x.unconfirmed
          ? [{ role: 'event' as const, at: now, text: '上一轮未收到结束回执，未自动重跑。' }]
          : []),
        msg,
      ],
    }))
    lastSnapshot.current = 0
    activeRun.current = c.id
    receiver.current = image ? new ImageReceiver(c.id, remember) : undefined
    lastEvent.current = Date.now()
    lastProbe.current = 0
    setPhase('')
    runFiles.current = attachments.content
    stopping.current = false
    setPaused(false)
    setBusy(true)
    setClock(now)
    setBusyText('正在连接模型')
    waiting.current = []
    processing.current = false
    const task = {
      chat: c.id,
      image,
      prompt,
      context,
      memory: [project?.memory, recall].filter(Boolean).join('\n\n').slice(0, 11000),
      mode,
      project: !!project,
      scope: native ? project?.path : project?.id,
      model: model?.id,
      effort,
      files: attachments.outbound,
      extensions: picked.filter((x) => !x.instruction && !x.portable).map((x) => x.id),
      portable: picked.filter((x) => x.portable).map((x) => x.id),
      windowId: !fromQueue && hasWindows && native && role === 'client' ? windowPick?.id : undefined,
      skill: activeSkills,
    }
    if (send({ type: 'start', task })) {
      clearWindow()
      if (remember && files.length)
        void retain(c.id, files).catch(() => notify('本机存储不可用，此次附件未保存'))
      if (!fromQueue) clearInput()
      return true
    }
    final('未能发送，请检查网络连接')
  }
  function stop() {
    stopping.current = true
    setPaused(true)
    setBusyText('正在停止')
    send({ type: 'stop' })
  }
  function checkTask() {
    if (!activeRun.current || stopping.current || Date.now() - lastProbe.current < 3500) return
    lastProbe.current = Date.now()
    channel.socket?.checkPath?.()
    if (!parallel && role !== 'owner') {
      setPhase('已检查连接。此主机版本不支持核对任务进度')
    } else if (currentRun.current) {
      setPhase('正在核对当前任务，未重新发送')
      if (!send({ type: 'progress', run: currentRun.current }))
        setPhase('未能发出进度查询，正在等待连接恢复')
    } else {
      setPhase('正在等主机确认接收，请勿重复发送')
    }
  }
  function handle(m: Wire) {
    if (
      activeRun.current &&
      [
        'started',
        'activity',
        'localActivity',
        'localProgress',
        'message',
        'delta',
        'command',
        'plan',
        'request',
        'localChange',
        'steered',
      ].includes(m.type)
    ) {
      lastEvent.current = Date.now()
      setPhase('')
    }
    if (__HOST_UI__ && native && channel.owner) {
      switch (m.type) {
        case 'notice':
          notify(m.name + ' · ' + m.action)
          if (m.action === '申请配对' && !activeRun.current) modal('admin')
          return
        case 'showInvite':
          if (openAdmin) inviteBoot.current = true
          return
        case 'admin':
          if (!native || !channel.owner) break
          setAdmin(m as AdminInfo)
          setInvite((old) => (old?.expires === m.codeExpiry ? old : undefined))
          if (inviteBoot.current && m.plan && ['online', 'fixed'].includes(m.network)) {
            inviteBoot.current = false
            if (!m.codeExpiry) adminOp('newCode', { days: 90, minutes: 60 })
          }
          if (role === 'owner' && m.problem && !m.plan) {
            setReason(m.problem)
            setStatus('offline')
          } else if (role === 'owner' && m.plan && status === 'offline') send({ type: 'retry' })
          return
        case 'invitation':
          if (!native || !channel.owner) break
          setInvite(m as Invite)
          return
        case 'skillCatalog':
          if (native && channel.owner) setCatalog(m.entries)
          return
        case 'skillPreview':
          if (native && channel.owner) setSkillPreview({ id: m.id, text: m.text })
          return
      }
    }
    switch (m.type) {
      case 'transport':
        if (m.state === 'restored') {
          setRecovery('')
          checkTask()
        } else
          setRecovery(
            m.state === 'recovering'
              ? '中继正在重连，正在保留当前会话'
              : '暂未收到主机回应，正在恢复连接',
          )
        break
      case 'progress': {
        if (
          !activeRun.current ||
          !currentRun.current ||
          currentRun.current !== m.run ||
          stopping.current
        )
          break
        lastEvent.current = Date.now()
        setRecovery('')
        const labels: Record<string, string> = {
          imageStarting: '正在核实 ImageGen 的主机权限',
          imageGenerating: 'ImageGen 正在绘制图片',
          imageReceiving: '正在接收图片，请不要关闭此窗口',
          starting: '主机已接收，正在准备模型',
          tool: approval ? '正在等待你确认' : '主机在线，正在等待本机操作结果',
          command: '本机命令仍在运行，正在等待输出',
          active: '已核实 Codex 仍在运行',
          model: '主机在线，正在等待模型回复',
          retry: 'Codex 正在重试连接',
          checking: '正在核实 Codex 运行状态',
          confirming: '检测到运行状态变化，正在核对完成回执',
          unknown: '主机在线，暂时无法确认模型状态。稍后自动复查',
        }
        const quiet = Number.isSafeInteger(m.quiet) ? m.quiet : 0
        setPhase(
          (labels[m.phase] || labels.unknown) +
            (quiet >= 20 && ['active', 'retry', 'model'].includes(m.phase)
              ? ' · ' + quiet + ' 秒无新输出'
              : ''),
        )
        break
      }
      case 'joinPhase':
        setReason('')
        setJoinPhase(
          (
            {
              retry: '暂时没有收到回应，正在重新连接',
              starting: '正在建立加密连接',
              joined: '通道已连接，正在联系主机',
              identity: '主机已回应，正在核验设备和登录状态',
            } as Record<string, string>
          )[m.phase] || '',
        )
        break
      case 'connecting':
        setJoinPhase('')
        setRetrying(false)
        setReason('')
        setStatus('connecting')
        break
      case 'localReady':
        if (!__HOST_UI__ && m.role !== 'client') return
        setRole(__HOST_UI__ ? m.role : 'client')
        setProjectsRoot(m.projectsRoot || '')
        setParallel(__HOST_UI__ && m.role === 'owner')
        setHasWindows(native && m.role === 'client' && m.windows === true)
        if (__HOST_UI__ && m.role === 'owner') {
          if (openAdmin) modal('admin')
          setDevice({ id: 'owner', name: '主机', until: 0 })
          setStatus('connecting')
        } else {
          setStatus('idle')
          modal('connect')
          if (m.saved) {
            setConnection({ ...m.saved, code: '' })
            savedConnection.current = { ...m.saved, code: '' }
          }
        }
        break
      case 'windowPreview':
        if (
          native &&
          m.scope === currentProject.current?.path &&
          windowList.some((x) => x.id === m.id)
        ) {
          setWindowBusy(false)
          setWindowPreview({ id: m.id, jpeg: m.jpeg })
        }
        break
      case 'windowList':
        if (native && m.scope === currentProject.current?.path) {
          setWindowList(m.items)
          setWindowBusy(false)
        }
        break
      case 'localApp':
        if (m.app === 'calculator' || m.app === 'notepad') notify('程序打开后，请刷新窗口列表')
        else notify(m.app === 'terminal' ? '已在项目目录打开 PowerShell' : '已请求打开本机文件夹')
        break
      case 'deviceInfo':
        setEnv(m.info)
        break
      case 'selfTest':
        if (native && m.scope === currentProject.current?.path)
          setDiagnostic({ busy: false, info: m.info, scope: m.scope })
        break
      case 'environment':
        setEnv(m.info)
        setModels(m.models)
        if (m.ready) {
          setStatus('connected')
          setReason('')
          paired.current = true
        } else if (savedConnection.current && !paired.current) {
          paired.current = true
          connect(savedConnection.current)
        }
        break
      case 'authorization':
        if (Number.isSafeInteger(m.until)) {
          setDevice((d) => (d ? { ...d, until: m.until } : d))
          notify('主机已将本机授权延长至 ' + new Date(m.until).toLocaleDateString())
        }
        break
      case 'pending':
        setRetrying(false)
        setStatus('pending')
        setCheck(m.check)
        setReason('')
        modal('connect')
        break
      case 'ready':
        if (native) {
          setComputerId(m.computerId || '')
          setAdvanced(m.advanced === true)
          setNativeAutomation(m.nativeAutomation === true)
          setRouting(m.routing !== false)
          setRoutingRule(m.rule || '')
        }
        setRecovery('')
        availableSkills(m.portable)
        setParallel(m.parallel === true)
        setRetrying(false)
        setRoute('relay')
        setStatus('connected')
        setDevice(m.device)
        setConnection((c) => ({ ...c, code: '' }))
        setCheck('')
        setModels(m.models)
        setReason('')
        paired.current = true
        close()
        notify('已连接 · ' + m.device.name)
        break
      case 'denied':
      case 'disconnected':
        availableSkills([])
        connectionFail(m.reason)
        if (!localMode || role !== 'owner') modal('connect')
        break
      case 'retrying':
        setRecovery('')
        availableSkills([])
        resetAccess()
        setAccessId('')
        clearWindow()
        final('连接中断，任务不会自动重跑。重新连接后可继续对话。')
        setRetrying(true)
        setRoute('')
        setDevice(undefined)
        setCheck('')
        setOpening(false)
        setExtensionBusy(false)
        setStatus('connecting')
        setReason(m.reason + '。约 ' + Math.ceil(m.ms / 1000) + ' 秒后自动重连。')
        break
      case 'route':
        setRoute(m.path)
        break
      case 'sending':
        if (activeRun.current && !currentRun.current && m.remaining > 0) {
          lastEvent.current = Date.now()
          setBusyText('加密传输中 · 剩余 ' + Math.ceil(m.remaining / 1024) + ' KB')
        }
        break
      case 'routing':
        if (native) {
          setRouting(m.enabled === true)
          setRoutingRule(m.rule || '')
        }
        break
      case 'openness':
        if (native && computer) setOpenness(m.state)
        break
      case 'computerReady':
        if (native) setComputerId(m.id || '')
        break
      case 'localInventory':
        if (native && computer && m.scope === currentProject.current?.path)
          setInventory({ ...m.inventory, offset: m.offset, query: m.query })
        break
      case 'capabilities':
        if (native && m.scope === currentProject.current?.path) {
          setCapabilities(m)
          setComputerBusy(false)
        }
        break
      case 'commandLog':
        if (native && m.scope === currentProject.current?.path) {
          setCommandLog(m)
          modal('commandLog')
        }
        break
      case 'localProgress':
        if (native && activeRun.current && !stopping.current) {
          setLiveLog(m)
          setBusyText('本机执行中 · ' + m.program)
        }
        break
      case 'recycled':
        if (native && activeRun.current)
          append({ role: 'activity', text: '已移入恢复目录 · ' + m.path, undo: m.undo })
        break
      case 'restored':
        notify('已恢复原文件并核实内容')
        void list()
        break
      case 'projectAccess':
        if (role === 'client' && native && m.scope === currentProject.current?.path) {
          setAccessId(m.id)
          setTrusted(!!m.enabled)
          if (m.computerId) setComputerId(m.computerId)
          setComputerBusy(false)
          if (m.computer) {
            setComputer(true)
            setPlaces(m.places || [])
            setMode('agent')
            setCapabilities(undefined)
            close()
          } else if (computer || m.computerId) {
            clearComputer()
            setTree((prev) =>
              Object.fromEntries(Object.entries(prev).filter(([key]) => !key.startsWith('@'))),
            )
            setPreview(undefined)
          }
          if (m.enabled && Array.isArray(m.handled) && m.handled.length) {
            waiting.current = waiting.current.filter((x) => !m.handled.includes(x.id))
            if (approval && m.handled.includes(approval.id)) {
              setApproval(undefined)
              setBusyText('正在自动执行')
              processing.current = false
              void requestNext()
            }
          }
          notify(
            m.computer
              ? m.warning || '已开启本机访问 · 仅限本窗口'
              : m.enabled
                ? '完全访问已开启 · 仅限本窗口和当前项目'
                : '已恢复逐项审批',
          )
        }
        break
      case 'folders':
        if (native && m.id === browseId.current) {
          window.clearTimeout(browseTimeout.current)
          browseId.current = ''
          setFolderList((last) => (m.error ? { ...last, loading: false, error: m.error } : m))
        }
        break
      case 'folder': {
        exitBrowse()
        clearComputer()
        setComputerId(m.computerId || '')
        setTrusted(false)
        setAccessId(m.access || '')
        setExtensions([])
        setDiagnostic(undefined)
        const existing = projects.find((x) => x.path === m.path)
        startProject(
          {
            ...existing,
            id: existing?.id || crypto.randomUUID(),
            kind: 'native',
            path: m.path,
            name: m.name,
          },
          m.keepDraft === true,
        )
        setTree({ '': m.entries })
        if (m.entries.length >= 300) void list()
        setExtensionBusy(true)
        break
      }
      case 'cancelFolder':
        setOpening(false)
        break
      case 'created':
        setOpening(false)
        close()
        notify('已在本机创建并核实 ' + m.path)
        void list()
        if (git) send({ type: 'git' })
        break
      case 'git':
        setGit(m.state)
        break
      case 'list':
        if (m.scope && m.scope !== currentProject.current?.path) break
        if (m.jump && computer) setJump({ path: m.path })
        if (m.offset)
          setTree((old) => ({
            ...old,
            [m.path]: [...(old[m.path] || []).slice(0, m.offset), ...m.entries],
          }))
        else updateTree(m.path, m.entries)
        setMore((old) => ({ ...old, [m.path]: m.nextOffset ?? null }))
        break
      case 'fileOpened':
        notify(m.action === 'reveal' ? '已请求打开所在文件夹' : '已请本机应用打开文件')
        break
      case 'preview':
        if (m.scope && m.scope !== currentProject.current?.path) break
        previewRequest.current++
        if (m.encoded && m.mime) {
          if (['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(m.mime)) {
            setPreview({
              path: m.path,
              text: '',
              canOpen: m.canOpen,
              image: 'data:' + m.mime + ';base64,' + m.encoded,
            })
            modal('preview')
          } else {
            const raw = Uint8Array.from(atob(m.encoded), (x) => x.charCodeAt(0))
            void previewFile(
              new File([raw], m.path.split('/').at(-1), { type: m.mime }),
              m.path,
              m.canOpen,
            )
          }
          break
        }
        setPreview({ path: m.path, text: m.text, diff: m.diff, folder: m.folder, canOpen: m.canOpen })
        modal('preview')
        break
      case 'portable':
        if (!channel.owner) availableSkills(m.entries)
        break
      case 'extensions':
        lazyExtensions.current = !!m.lazy
        setExtensionBusy(false)
        setPicked((items) => items.filter((x) => x.instruction || x.portable))
        setExtensions(m.entries)
        if (m.warnings?.length) notify(m.warnings.join('，'))
        break
      case 'steered':
        if (inFlight.current && m.id === inFlight.current.id) {
          append({ role: 'user', text: inFlight.current.draft, steer: true })
          inFlight.current = undefined
          setSteering(undefined)
          notify('已补充到当前任务')
        }
        break
      case 'imageChunk':
        if (receiver.current && m.run === currentRun.current) {
          lastEvent.current = Date.now()
          setPhase('')
          void receiveImage(m)
        }
        break
      case 'imageSaved':
        if (native && pendingImageWrite.current?.id === m.id) pendingImageWrite.current?.finish(m.error)
        break
      case 'started':
        if (!activeRun.current) break
        currentRun.current = m.run || ''
        setRunKey(m.run || '')
        setBusyText(receiver.current ? '准备 ImageGen' : '思考中')
        break
      case 'activity':
        setBusyText(m.label)
        break
      case 'localActivity':
        if (activeRun.current) {
          append({ role: 'activity', text: m.label })
          setBusyText(m.label)
        }
        break
      case 'localChange': {
        if (!stopping.current) setBusyText('正在等待模型回复')
        const p = m.proposal
        const diff = p.folder ? '' : createPatch(p.path, p.previous || '', p.next).slice(0, 50000)
        append({
          role: 'activity',
          text: '已在本机应用 ' + p.path,
          changes: [{ path: p.path, diff, folder: !!p.folder }],
        })
        void list()
        break
      }
      case 'localOutputs':
        append({ role: 'activity', text: '运行期间变动的文件', outputs: m.paths })
        void list()
        break
      case 'delta':
      case 'message':
        changeChat(activeRun.current, (c) => {
          const i = c.messages.findIndex((x) => x.item === m.item)
          const a = [...c.messages]
          if (i < 0) a.push({ role: 'assistant', text: m.text, item: m.item })
          else a[i] = { ...a[i], text: m.type === 'message' ? m.text : a[i].text + m.text }
          return { ...c, messages: a }
        })
        setBusyText('正在回复')
        break
      case 'request':
        waiting.current.push(m)
        void requestNext()
        break
      case 'command':
        setLiveLog((old) => (old?.id === m.id ? undefined : old))
        if (!stopping.current) setBusyText('正在等待模型回复')
        append({
          role: 'activity',
          text: '执行命令',
          command: m.command,
          cwd: m.cwd,
          logId: m.id,
          output: m.output,
          code: m.code,
        })
        break
      case 'changes':
        append({ role: 'activity', text: '修改了 ' + m.files.length + ' 个文件', changes: m.files })
        void list()
        break
      case 'plan':
        append({ role: 'activity', text: '任务计划', steps: m.steps })
        break
      case 'done':
        if (m.run && currentRun.current && m.run !== currentRun.current) break
        final(m.reason, m.status, m.tokens)
        if (currentProject.current) {
          void list()
          if (native && git) send({ type: 'git' })
        }
        break
      case 'error':
        if (m.at === 'openness') setOpenness('failed')
        if (m.at === 'steer') {
          recoverSteer()
          break
        }
        if (m.at === 'windowList' || m.at === 'windowPreview') {
          setWindowBusy(false)
          setWindowError(m.reason)
          break
        }
        if (m.at === 'localInventory') {
          setInventory((old) => ({ ...old, loading: false, error: m.reason }))
          break
        }
        if (['computerAccess', 'capabilities'].includes(m.at)) setComputerBusy(false)
        if (m.at === 'selfTest') setDiagnostic(undefined)
        setOpening(false)
        setExtensionBusy(false)
        if (['connect', 'localAuth', 'retry'].includes(m.at)) {
          connectionFail(m.reason)
          if (role !== 'owner') modal('connect')
        } else if (m.at === 'start' || m.at === 'answer') {
          final(m.reason)
          notify(m.reason)
        } else notify(m.reason)
        break
    }
  }
  channel.on = handle
  useEffect(() => {
    if (!busy) return
    const observe = () => {
      if (!activeRun.current || stopping.current) return
      const age = Date.now() - lastEvent.current
      if (age > 18000 && Date.now() - lastProbe.current > 15000) checkTask()
      if (age > 26000)
        setPhase('已 ' + Math.floor(age / 1000) + ' 秒未收到任务状态，正在检查连接。请勿重复发送。')
    }
    const resume = () => {
      if (document.visibilityState === 'visible') {
        channel.socket?.checkPath?.()
        observe()
      }
    }
    const warn = (e: BeforeUnloadEvent) => {
      if (activeRun.current) {
        e.preventDefault()
        e.returnValue = true
      }
    }
    const id = window.setInterval(observe, 3000)
    document.addEventListener('visibilitychange', resume)
    window.addEventListener('online', resume)
    window.addEventListener('beforeunload', warn)
    return () => {
      clearInterval(id)
      window.removeEventListener('online', resume)
      window.removeEventListener('beforeunload', warn)
      document.removeEventListener('visibilitychange', resume)
    }
  }, [busy, channel, parallel, role])
  useEffect(() => {
    pane.update({
      label: chat?.title || project?.name,
      chat: chat?.id,
      busy,
      pending: !!approval,
      waiting: queue.length,
      dirty: !!(draft || files.length || picked.length || preparing || steering),
    })
  }, [
    chat?.title,
    chat?.id,
    project?.name,
    busy,
    !!approval,
    queue.length,
    !!draft,
    files.length,
    picked.length,
    preparing,
    !!steering,
  ])
  useEffect(() => {
    if (!busy && !paused && connected && !opening && queue[0] && !activeRun.current) {
      const timer = window.setTimeout(() => void dispatch(queue[0], true), 160)
      return () => clearTimeout(timer)
    }
  }, [busy, paused, connected, queue, opening])
  useEffect(() => {
    if (!steering) return
    const timer = window.setTimeout(recoverSteer, 22000)
    return () => clearTimeout(timer)
  }, [steering])
  useEffect(() => {
    if (!pane.visible || !loaded) return
    let live = true
    const refresh = async () => {
      try {
        const [records, folders] = await Promise.all([
          loadAll<Chat>('chats'),
          loadAll<Project>('projects'),
        ])
        if (!live) return
        const lookup = new Map(records.map((x) => [x.id, x]))
        const loadedViews = new Set(records)
        const latest = history.current
          .map((c) => {
            const saved = lookup.get(c.id)
            lookup.delete(c.id)
            if (c.id === activeRun.current || !saved || saved.updated <= c.updated) return c
            return saved
          })
          .concat([...lookup.values()])
        // Do not echo another tab's IndexedDB snapshots back over its newer stream.
        const old = new Set(savedViews.current)
        savedViews.current = latest.filter((x) => old.has(x) || loadedViews.has(x))
        history.current = latest
        setChats(latest)
        setProjects((old) => [...old, ...folders.filter((p) => !old.some((o) => o.id === p.id))])
      } catch {
        /* Local history can be disabled. */
      }
    }
    void refresh()
    window.addEventListener('focus', refresh)
    return () => {
      live = false
      window.removeEventListener('focus', refresh)
    }
  }, [loaded, pane.visible])
  useEffect(() => {
    if (
      !native ||
      !loaded ||
      !connected ||
      restoring.current ||
      busy ||
      opening ||
      currentProject.current
    )
      return
    restoring.current = true
    if (__HOST_UI__ && openAdmin && role === 'owner' && !pane.tab.initial) return
    const last = pane.tab.initial?.project || projects.find((x) => x.id === localGet('lastProject', ''))
    if (last?.kind === 'native' && last.path) void chooseProject(last, pane.tab.initial?.chat?.id)
  }, [native, loaded, connected, role, projects, busy, opening])
  useEffect(() => {
    let live = true
    Promise.all([loadAll<Chat>('chats'), loadAll<Project>('projects'), loadAll<Extension>('skills')])
      .then(([a, b, s]) => {
        if (!live) return
        const initial = pane.tab.initial
        if (initial?.chat && !a.some((c) => c.id === initial.chat!.id)) a.push(initial.chat)
        if (initial?.project && !b.some((p) => p.id === initial.project!.id)) b.push(initial.project)
        if (initial?.chat && !localMode) {
          setActive(initial.chat.id)
          setMode(initial.chat.mode)
        }
        savedViews.current = a
        history.current = a
        setChats(a)
        setProjects(b)
        setSkills(s)
        setLoaded(true)
        const last =
          initial?.project ||
          (!initial?.chat && b.find((x) => x.id === localGet('lastProject', ''))) ||
          undefined
        if (last?.folder && !localMode) {
          setSelected(last.id)
          currentProject.current = last
          void fs
            .canRead(last)
            .then((ok) => {
              if (ok) {
                setAuthorized(true)
                void list('', last)
              }
            })
            .catch(() => {})
        }
      })
      .catch(() => notify('浏览器存储不可用，无法保留本地对话'))
    if (localMode) channel.connect()
    else if (pane.tab.initial) {
      const saved = localGet<Entry>('contact', { name: '', url: '', code: '' })
      if (saved.url) channel.connect({ ...saved, code: '' })
      else modal('connect')
    } else if (!invited && hasSaved && entry.url) {
      channel.connect(entry)
    }
    const hide = () => channel.close()
    const restore = (e: PageTransitionEvent) => {
      if (e.persisted) window.location.reload()
    }
    window.addEventListener('pagehide', hide)
    window.addEventListener('pageshow', restore)
    return () => {
      live = false
      releaseChat.current?.()
      window.removeEventListener('pagehide', hide)
      window.removeEventListener('pageshow', restore)
      channel.close()
    }
  }, [])
  useEffect(() => {
    if (!loaded) return
    if (!prefs.save) {
      savedViews.current = chats
      return
    }
    const flush = () => {
      const seen = new Set(savedViews.current)
      for (const c of chats)
        if (!seen.has(c)) void put('chats', c).catch(() => notify('此浏览器空间不足，对话未保存'))
      savedViews.current = chats
      lastSnapshot.current = Date.now()
    }
    // Bound the trailing debounce so a continuous stream cannot starve storage.
    // Save immediately on send, completion and backgrounding.
    const remaining = 1600 - (Date.now() - lastSnapshot.current)
    if (!busy || remaining <= 0 || remaining > 1600) {
      flush()
      return
    }
    const onHide = () => {
      if (document.visibilityState === 'hidden') flush()
    }
    const timer = window.setTimeout(flush, Math.min(450, remaining))
    window.addEventListener('pagehide', flush)
    document.addEventListener('visibilitychange', onHide)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('pagehide', flush)
      document.removeEventListener('visibilitychange', onHide)
    }
  }, [chats, prefs.save, loaded, busy])
  useEffect(() => {
    if (!pane.visible) return
    const root = document.documentElement
    const media = matchMedia('(prefers-color-scheme: dark)')
    const apply = () => {
      root.dataset.theme = prefs.theme === 'system' ? (media.matches ? 'dark' : 'light') : prefs.theme
    }
    apply()
    media.addEventListener('change', apply)
    return () => media.removeEventListener('change', apply)
  }, [prefs.theme, pane.visible])
  useEffect(() => {
    if (!pane.visible) return
    const keys = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (!dialog) setMobile(false)
        return
      }
      if (!e.ctrlKey && !e.metaKey) return
      const k = e.key.toLowerCase()
      if (k === 'k') {
        e.preventDefault()
        modal('search')
      }
      if (k === 'o') {
        e.preventDefault()
        modal('project')
      }
      if (k === ',') {
        e.preventDefault()
        modal('settings')
      }
      if (k === '/') {
        e.preventDefault()
        modal('shortcuts')
      }
      if (k === 'b') {
        e.preventDefault()
        config({ collapsed: !prefs.collapsed })
      }
      if (k === 'n' && e.altKey) {
        e.preventDefault()
        resetChat()
      }
      if (k === 't' && e.altKey && connected && parallel) {
        e.preventDefault()
        pane.create(undefined, project)
      }
    }
    window.addEventListener('keydown', keys)
    return () => window.removeEventListener('keydown', keys)
  })
  const administration = { admin, adminOp, invite, pendingCount, catalog, skillPreview, setSkillPreview }
  return {
    ...(__HOST_UI__ ? administration : ({} as typeof administration)),
    preparing,
    preparingInfo,
    attachment,
    viewAttachment,
    purgeFiles,
    retrying,
    route,
    saveMemory,
    git,
    role,
    native,
    env,
    device,
    connection,
    setConnection,
    connect,
    check,
    status,
    reason,
    joinPhase,
    connected,
    notify,
    toast,
    dialog,
    modal,
    close,
    ensure,
    confirm,
    chat,
    chats,
    projects,
    project,
    files,
    setFiles,
    picked,
    extensions,
    skills,
    portable,
    attach,
    importSkill,
    forgetSkill,
    extension,
    refreshExt,
    extensionBusy,
    hasWindows: hasWindows && role === 'client' && native,
    projectsRoot,
    trusted,
    canComputer,
    computer,
    computerBusy,
    advanced,
    nativeAutomation,
    routine,
    setRoutine,
    browserControl,
    setBrowserControl,
    autoWindow,
    setAutoWindow,
    routing,
    routingRule,
    changeRouting(enabled: boolean) {
      if (canComputer && !busy) send({ type: 'routing', id: computerId, enabled })
    },
    openness,
    checkOpenness(action: 'check' | 'join') {
      if (!computer || !native || !hasWindows || busy || openness === 'busy') return
      if (
        action === 'join' &&
        (openness !== 'absent' ||
          !window.confirm(
            '只将当前 Windows 用户加入本机 Siemens TIA Openness 组。该组允许程序通过 Openness 操作博途工程。接下来可能显示 Windows 管理员确认。继续吗？',
          ))
      )
        return
      if (send({ type: 'openness', scope: project?.path, id: computerId, action })) setOpenness('busy')
    },
    places,
    capabilities,
    probeTools,
    toggleComputer,
    inventory,
    inspectMachine(topic: string, query = '', offset = 0) {
      if (!computer || role !== 'client' || !connected || !project?.path) return
      if (send({ type: 'localInventory', scope: project.path, topic, query, offset }))
        setInventory({ topic, query, offset, loading: true })
    },
    mentionMachine(value: string) {
      if (!computer || role !== 'client' || !connected || !project?.path) return
      setDraft(draft + (draft && ' ') + value + ' ')
      close()
      window.setTimeout(() => composer.current?.focus(), 80)
    },
    more,
    liveLog,
    commandLog,
    readLog,
    jump,
    browseLocal(path: string) {
      if (computer && connected && project?.path && path.trim())
        send({ type: 'browseLocal', scope: project.path, path: path.trim() })
    },
    changeAccess,
    parallel,
    canTrust: connected && !!project && (native ? !!accessId && role === 'client' : !!project.folder),
    acceptAndTrust,
    windowBusy,
    windowError,
    windowPreview,
    previewWindow(item?: WindowChoice) {
      setWindowPreview(undefined)
      setWindowError('')
      if (
        !item ||
        !native ||
        !hasWindows ||
        !connected ||
        !project ||
        busy ||
        windowBusy ||
        !windowList.some((x) => x.id === item.id)
      )
        return
      if (send({ type: 'windowPreview', id: item.id, scope: project.path })) setWindowBusy(true)
    },
    attachWindow() {
      if (!windowPreview || !windowList.some((x) => x.id === windowPreview.id)) return
      const bytes = Uint8Array.from(atob(windowPreview.jpeg), (x) => x.charCodeAt(0))
      setWindowPreview(undefined)
      void attach([new File([bytes], '窗口预览.jpg', { type: 'image/jpeg' })])
    },
    windowPick,
    windowList,
    listWindows,
    clearWindow,
    openLocal,
    pickWindow(item: WindowChoice) {
      if (
        !hasWindows ||
        role !== 'client' ||
        busy ||
        !connected ||
        !windowList.some((x) => x.id === item.id)
      )
        return
      setWindowPreview(undefined)
      setWindowPick(item)
      setWindowList([])
      setMode('agent')
      close()
      window.setTimeout(() => composer.current?.focus(), 80)
    },
    importProject,
    opening,
    diagnostic,
    testHere() {
      if (!native || !project?.path || busy || !connected) return
      if (send({ type: 'selfTest', scope: project.path }))
        setDiagnostic({ busy: true, scope: project.path, info: '' })
    },
    setOpening,
    showFiles,
    setShowFiles,
    tree,
    list,
    showFile,
    openItem,
    preview,
    chooseProject,
    openFolder,
    browseFolders,
    exitBrowse,
    folderList,
    removeProject,
    authorized,
    composer,
    mode,
    setMode,
    model,
    models,
    effort,
    prefs,
    config,
    draft,
    setDraft,
    submit,
    queue,
    paused,
    setPaused,
    steering,
    canSteer,
    imageAvailable,
    imageRequested,
    chooseImage,
    editGenerated,
    saveGenerated,
    editQueued,
    removeQueued,
    earlier,
    newTab: () => pane.create(undefined, project),
    openWindow: () => {
      const w = window.open(location.origin + location.pathname, '_blank', 'popup,width=1152,height=824')
      if (w) w.opener = null
      else notify('请允许本站打开新窗口，也可以使用新建对话标签')
    },
    stop,
    busy,
    busyText,
    phase,
    recovery,
    checkTask,
    clock,
    approval,
    answer,
    resetChat,
    openChat,
    removeChat,
    editChat,
    beginRename,
    rename,
    setRename,
    doRename,
    channel,
    send,
    archived,
    setArchived,
    mobile,
    setMobile,
    drag,
    setDrag,
  }
}
export type Desk = ReturnType<typeof useDesk>
