import { useEffect, useRef, useState } from 'react'
import { Channel, entry, invited, hasSaved, localMode, cleanLink, openAdmin } from './connection'
import { loadAll, put, remove, localGet, localSet, cleanError } from './data'
import * as fs from './files'
import { retain, removeSources, getSource, clearSources } from './attachments'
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
export function useDesk() {
  const [channel] = useState(() => new Channel())
  const [prefs, setPrefs] = useState(() => ({
    ...settings,
    ...localGet<Preferences>('prefs', settings),
  }))
  const [role, setRole] = useState<Role>(localMode ? 'client' : 'web')
  const [status, setStatus] = useState<Status>('idle')
  const [connection, setConnection] = useState<Entry>(entry)
  const [reason, setReason] = useState('')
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
  const [dialog, setDialog] = useState<Dialog>(!localMode && invited ? 'connect' : '')
  const [toast, setToast] = useState('')
  const toastTimer = useRef(0)
  const [busy, setBusy] = useState(false)
  const [busyText, setBusyText] = useState('')
  const [clock, setClock] = useState(0)
  const [projects, setProjects] = useState<Project[]>([])
  const [selected, setSelected] = useState('')
  const [chats, setChats] = useState<Chat[]>([])
  const [active, setActive] = useState('')
  const [extensions, setExtensions] = useState<Extension[]>([])
  const [skills, setSkills] = useState<Extension[]>([])
  const [picked, setPicked] = useState<Extension[]>([])
  const [extensionBusy, setExtensionBusy] = useState(false)
  const [files, setFiles] = useState<DataFile[]>([])
  const [attachment, setAttachment] = useState<DataFile>()
  const [preparing, setPreparing] = useState(false)
  const preparingNow = useRef(false)
  const fileGeneration = useRef(0)
  const [tree, setTree] = useState<Record<string, TreeEntry[]>>({})
  const [preview, setPreview] = useState<{ path: string; text: string; diff?: boolean }>()
  const [git, setGit] = useState<GitStatus>()
  const [showFiles, setShowFiles] = useState(false)
  const [approval, setApproval] = useState<Approval>()
  const [draft, setDraft] = useState('')
  const [mode, setMode] = useState<Mode>(prefs.mode)
  const [mobile, setMobile] = useState(false)
  const [opening, setOpening] = useState(false)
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
  const savedConnection = useRef<Entry | undefined>(undefined)
  const paired = useRef(false)
  const native = localMode
  const project = projects.find((x) => x.id === selected)
  const chat = chats.find((x) => x.id === active)
  const model = models.find((m) => m.id === prefs.model) || models.find((m) => m.default) || models[0]
  const effort = model?.efforts.includes(prefs.effort) ? prefs.effort : model?.effort || ''
  const pendingCount = admin?.devices.filter((d) => d.status === 'pending').length || 0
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
    setDialog(d)
    setMobile(false)
  }
  function close() {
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
    send({ type: 'admin', action, ...fields })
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
    if (reason || status === 'interrupted') append({ role: 'event', text: reason || '已停止当前任务' })
    changeChat(id, (c) => ({ ...c, updated: Date.now(), usage: (c.usage || 0) + tokens }))
    setBusy(false)
    setBusyText('')
    setApproval(undefined)
    activeRun.current = ''
    waiting.current = []
    processing.current = false
  }
  function connectionFail(msg: string) {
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
    if (busy) {
      notify('请先停止当前任务')
      return
    }
    fileGeneration.current++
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
  async function list(path = '', p = currentProject.current) {
    if (!p) return
    try {
      if (p.kind === 'native') {
        send({ type: 'list', path })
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
      if (native) {
        send({ type: 'read', path })
        return
      }
      const text = await fs.read(project!.folder!, path)
      setPreview({ path, text })
      modal('preview')
    } catch (e) {
      notify(cleanError(e))
    }
  }
  function startProject(p: Project) {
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
    } else resetChat()
    if (p.folder) void list('', p)
  }
  async function chooseProject(p: Project, resume = '') {
    if (busy || opening) return
    pendingChat.current = resume
    if (p.kind === 'native') {
      if (!connected) {
        notify('请先连接主机')
        modal('connect')
        return
      }
      setOpening(true)
      send({ type: 'folder', path: p.path })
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
    const next = { ...project, memory: memory.trim(), recall }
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
  async function openFolder(kind: 'private' | 'disk' | 'native', value = '', newName?: string) {
    if (busy || opening) return
    setOpening(true)
    pendingChat.current = ''
    try {
      if (kind === 'native') {
        if (!connected) {
          setOpening(false)
          modal('connect')
          return
        }
        send({ type: 'folder', path: value, newName })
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
  function removeProject(p: Project) {
    ensure(
      '从列表移除项目？',
      p.name + ' 的磁盘文件不会删除。已有对话仍保留在此浏览器。',
      '移除',
      () => {
        void remove('projects', p.id)
        setProjects((old) => old.filter((x) => x.id !== p.id))
        if (selected === p.id) {
          setSelected('')
          currentProject.current = undefined
          setTree({})
          setShowFiles(false)
          setActive('')
          localSet('lastProject', '')
        }
      },
    )
  }
  async function openChat(c: Chat) {
    if (busy) {
      notify('请先停止当前任务')
      return
    }
    const p = projects.find((x) => x.id === c.project)
    if (p && (p.id !== selected || !authorized)) {
      await chooseProject(p, c.id)
      return
    }
    if (!p) {
      currentProject.current = undefined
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
      if (files.length + incoming.length > 8) throw Error('最多可添加 8 个附件')
      const a: DataFile[] = []
      for (let i = 0; i < incoming.length; i += 2) {
        const items = await Promise.all(
          incoming
            .slice(i, i + 2)
            .map(async (source) => ({ ...(await fs.attach(source)), id: crypto.randomUUID(), source })),
        )
        a.push(...items)
      }
      if (generation !== fileGeneration.current) return
      setFiles((old) => {
        const next = old.concat(a)
        if (next.length > 8 || next.reduce((n, f) => n + f.data.length, 0) > 8500000) {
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
  function refreshExt() {
    if (connected && native && !extensionBusy) {
      setExtensionBusy(true)
      send({ type: 'extensions' })
    }
  }
  async function handleFile(m: Wire) {
    const p = currentProject.current
    const run = activeRun.current
    const answer = (ok: boolean, text: string) => {
      if (run && activeRun.current === run) send({ type: 'answer', id: m.id, text, ok })
    }
    try {
      if (native || !p?.folder || !run) throw Error('没有授权的浏览器目录')
      const args = typeof m.args === 'string' ? JSON.parse(m.args) : m.args
      if (['write_file', 'replace_text', 'make_folder'].includes(m.tool)) {
        if (history.current.find((x) => x.id === run)?.mode !== 'agent') throw Error('当前模式为只读')
        const proposal = await fs.prepare(p.folder, m.tool, args)
        if (run !== activeRun.current) return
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
        processing.current = false
        void requestNext()
      }
    } else {
      setApproval(m as Approval)
      setBusyText('等待你的确认')
    }
  }
  async function answer(ok: boolean, answers?: Record<string, { answers: string[] }>) {
    if (!approval || !busy) return
    const { id, proposal } = approval
    setApproval(undefined)
    let text = ok ? '用户已同意' : '用户拒绝了此操作。请不要重复请求。'
    if (ok && proposal && !native) {
      try {
        if (!currentProject.current?.folder) throw Error('项目已断开')
        await fs.commit(currentProject.current.folder, proposal)
        text = '已在用户设备写入并核实 ' + proposal.path
        const diff = proposal.folder
          ? ''
          : createPatch(proposal.path, proposal.previous || '', proposal.next).slice(0, 50000)
        append({
          role: 'activity',
          text: '已应用 ' + proposal.path,
          changes: [{ path: proposal.path, diff }],
        })
        void list()
      } catch (e) {
        ok = false
        text = cleanError(e)
        notify(text)
      }
    }
    if (activeRun.current) send({ type: 'answer', id, ok, text, answers: answers || {} })
    setBusyText('正在处理')
    processing.current = false
    void requestNext()
  }
  async function submit() {
    if (busy || activeRun.current || preparingNow.current) return
    const prompt = draft.trim() || (files.length ? '请分析这些附件。' : '')
    if (!prompt) {
      composer.current?.focus()
      return
    }
    if (!connected) {
      modal('connect')
      return
    }
    if (native && !project) {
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
    changeChat(c.id, (x) => ({ ...x, updated: now, mode, messages: [...x.messages, msg] }))
    activeRun.current = c.id
    setBusy(true)
    setClock(now)
    setBusyText('正在连接模型')
    waiting.current = []
    processing.current = false
    const task = {
      chat: c.id,
      prompt,
      context,
      memory: [project?.memory, recall].filter(Boolean).join('\n\n').slice(0, 11000),
      mode,
      project: !!project,
      scope: native ? project?.path : project?.id,
      model: model?.id,
      effort,
      files: files.map(({ name, data, kind }) => ({ name, data, kind })),
      extensions: picked.filter((x) => !x.instruction).map((x) => x.id),
      skill: activeSkills,
    }
    if (send({ type: 'start', task })) {
      if (remember && files.length)
        void retain(c.id, files).catch(() => notify('本机存储不可用，此次附件未保存'))
      setDraft('')
      setFiles([])
      setPicked([])
    }
  }
  function stop() {
    setBusyText('正在停止')
    send({ type: 'stop' })
  }
  function handle(m: Wire) {
    switch (m.type) {
      case 'connecting':
        setRetrying(false)
        setReason('')
        setStatus('connecting')
        break
      case 'localReady':
        setRole(m.role)
        if (m.role === 'owner') {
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
      case 'pending':
        setRetrying(false)
        setStatus('pending')
        setCheck(m.check)
        setReason('')
        modal('connect')
        break
      case 'ready':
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
        connectionFail(m.reason)
        if (!localMode || role !== 'owner') modal('connect')
        break
      case 'retrying':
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
        if (activeRun.current && m.remaining > 0)
          setBusyText('加密传输中 · 剩余 ' + Math.ceil(m.remaining / 1024) + ' KB')
        break
      case 'notice':
        notify(m.name + ' · ' + m.action)
        if (m.action === '申请配对' && !activeRun.current) modal('admin')
        break
      case 'showInvite':
        if (openAdmin) inviteBoot.current = true
        break
      case 'admin':
        setAdmin(m as AdminInfo)
        setInvite((old) => (old?.expires === m.codeExpiry ? old : undefined))
        if (inviteBoot.current && m.plan && ['online', 'fixed'].includes(m.network)) {
          inviteBoot.current = false
          if (!m.codeExpiry) adminOp('newCode', { days: 30, minutes: 60 })
        }
        if (role === 'owner' && m.problem && !m.plan) {
          setReason(m.problem)
          setStatus('offline')
        } else if (role === 'owner' && m.plan && status === 'offline') send({ type: 'retry' })
        break
      case 'invitation':
        setInvite(m as Invite)
        break
      case 'folder': {
        setDiagnostic(undefined)
        const existing = projects.find((x) => x.path === m.path)
        startProject({
          ...existing,
          id: existing?.id || crypto.randomUUID(),
          kind: 'native',
          path: m.path,
          name: m.name,
        })
        setTree({ '': m.entries })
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
        updateTree(m.path, m.entries)
        break
      case 'preview':
        setPreview({ path: m.path, text: m.text, diff: m.diff })
        modal('preview')
        break
      case 'extensions':
        setExtensionBusy(false)
        setPicked((items) => items.filter((x) => x.instruction))
        setExtensions(m.entries)
        if (m.warnings?.length) notify(m.warnings.join('，'))
        break
      case 'started':
        setBusyText('思考中')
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
        const p = m.proposal
        const diff = p.folder ? '' : createPatch(p.path, p.previous || '', p.next).slice(0, 50000)
        append({ role: 'activity', text: '已在本机应用 ' + p.path, changes: [{ path: p.path, diff }] })
        void list()
        break
      }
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
        append({
          role: 'activity',
          text: '执行命令',
          command: m.command,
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
        final(m.reason, m.status, m.tokens)
        if (currentProject.current) {
          void list()
          if (native && git) send({ type: 'git' })
        }
        break
      case 'error':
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
    if (openAdmin && role === 'owner') return
    const last = projects.find((x) => x.id === localGet('lastProject', ''))
    if (last?.kind === 'native' && last.path) void chooseProject(last)
  }, [native, loaded, connected, role, projects, busy, opening])
  useEffect(() => {
    let live = true
    Promise.all([loadAll<Chat>('chats'), loadAll<Project>('projects'), loadAll<Extension>('skills')])
      .then(([a, b, s]) => {
        if (!live) return
        savedViews.current = a
        history.current = a
        setChats(a)
        setProjects(b)
        setSkills(s)
        setLoaded(true)
        const last = b.find((x) => x.id === localGet('lastProject', ''))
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
    else if (!invited && hasSaved && entry.url) {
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
    }
    if (!busy) {
      flush()
      return
    }
    const timer = window.setTimeout(flush, 450)
    window.addEventListener('pagehide', flush)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('pagehide', flush)
    }
  }, [chats, prefs.save, loaded, busy])
  useEffect(() => {
    const root = document.documentElement
    const media = matchMedia('(prefers-color-scheme: dark)')
    const apply = () => {
      root.dataset.theme = prefs.theme === 'system' ? (media.matches ? 'dark' : 'light') : prefs.theme
    }
    apply()
    media.addEventListener('change', apply)
    return () => media.removeEventListener('change', apply)
  }, [prefs.theme])
  useEffect(() => {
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
    }
    window.addEventListener('keydown', keys)
    return () => window.removeEventListener('keydown', keys)
  })
  return {
    preparing,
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
    admin,
    adminOp,
    device,
    connection,
    setConnection,
    connect,
    check,
    status,
    reason,
    connected,
    invite,
    pendingCount,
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
    attach,
    importSkill,
    forgetSkill,
    extension,
    refreshExt,
    extensionBusy,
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
    preview,
    chooseProject,
    openFolder,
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
    stop,
    busy,
    busyText,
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
