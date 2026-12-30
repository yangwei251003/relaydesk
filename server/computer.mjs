import { basename, parse, join } from 'node:path'
import { lstatSync } from 'node:fs'
import { guard, DeskError } from './guards.mjs'
import { inspectWorkspace, propose, commitLocal, SearchBook } from './workspace.mjs'
import { previewItem, openItem, launchPlan, trackOutputs } from './project-files.mjs'
import { capabilities, verifyTools, machineInfo } from './machine-info.mjs'
import { machinePlan, launchApp, routineApp, routineCommand } from './machine-process.mjs'
import {
  prepareTransfer,
  commitTransfer,
  recoveryList,
  prepareGroup,
  commitGroup,
  identifyDuplicates,
} from './machine-files.mjs'
import { saveOffice } from './office-output.mjs'
import { databasePlan } from './local-data.mjs'
import { reviewGit } from './git.mjs'
import { buildPlan } from './build-project.mjs'
import { webPlan, checkWeb } from './local-web.mjs'
import { computerNames } from '../shared/computer-tools.mjs'

const readers = new Set(['project_tree', 'read_file', 'find_text'])
const writers = new Set(['write_file', 'replace_text', 'make_folder'])
const titles = {
  browser_page: '操作本机浏览器',
  window_view: '查看或点击选定窗口',
  project_tree: '列出目录',
  read_file: '读取文件',
  find_text: '搜索正文',
  search_local: '搜索本机',
  file_info: '检查文件',
  computer_info: '查询本机',
  verify_tools: '验证开发工具',
  read_document: '读取文档',
  manage_file: '管理文件',
  open_local: '打开本机项目或程序',
  create_office: '新建 Office 文件',
  inspect_sqlite: '只读检查数据库',
  compare_files: '核对重复文件',
  organize_files: '整理多份文件',
  project_build: '核对本机构建',
  test_local_page: '验证本机页面',
  run_local: '执行本机程序',
  process_io: '读写运行中的程序',
  write_file: '写入文件',
  replace_text: '修改文件',
  make_folder: '创建文件夹',
  get_capabilities: '检查本机能力',
  read_command_log: '查看命令日志',
}
const external = (path) =>
  typeof path === 'string' &&
  /^(?:@(?:project|home|temp|desktop|documents|pictures|downloads|videos|music|root|[a-z])(?:[\\/]|$)|~[\\/]|[a-z]:[\\/]|\/)/i.test(
    path,
  )
const localLabel = (value) =>
  String(value || '')
    .replace(/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .slice(0, 320)
export class ComputerTurn {
  searches = new SearchBook()
  sequence = Promise.resolve()
  constructor(turn, locations, images = false) {
    this.turn = turn
    this.locations = locations
    this.signal = turn.controller.signal
    this.images = images
  }
  accepts(tool, args) {
    return computerNames.has(tool) || ((readers.has(tool) || writers.has(tool)) && external(args.path))
  }
  async receive(request, tool, args) {
    guard(this.turn.active && this.turn.mode === 'agent' && this.turn.trusted, '本机访问已关闭')
    guard(Object.hasOwn(titles, tool), '未启用这项本机操作')
    const label =
      titles[tool] +
      ' ' +
      localLabel(
        (tool === 'manage_file' && args.to ? args.path + ' → ' + args.to : args.path) ||
          args.program ||
          args.topic ||
          args.operation ||
          args.query ||
          args.url,
      )
    const t = this.turn
    t.emit({ type: 'localActivity', label })
    const activity = async () => {
      this.signal.throwIfAborted()
      const value = await this.perform(request, tool, args)
      if (value !== undefined) t.result(request.id, true, JSON.stringify(value))
    }
    // A poll can run alongside a build. File mutations are always serialized.
    if (writers.has(tool) || tool === 'manage_file' || tool === 'create_office') {
      const op = this.sequence.then(activity)
      this.sequence = op.catch(() => {})
      await op
    } else await activity()
  }
  confirm(request, command, reason, execute, cwd, routine = false) {
    this.turn.offer(
      request,
      { kind: 'approval', command, reason, cwd },
      { kind: 'computer', execute, routine, summary: localLabel(command) },
    )
  }
  async perform(request, tool, a) {
    const loc = this.locations,
      t = this.turn,
      signal = this.signal
    if (tool === 'browser_page' || tool === 'window_view') {
      const isPage = tool === 'browser_page'
      const target = isPage ? t.automation.browser : t.automation.window
      guard(
        target,
        isPage
          ? '请在副机开启浏览器操作，并在对话中说明网页任务'
          : '请在副机选择本次任务要操作的应用窗口',
      )
      guard(this.images || (isPage && !a.screenshot), '此模型不支持截图，请使用文字或可访问控件')
      const { report, image } = isPage ? await target.perform(a, signal) : await target.visual(a, signal)
      signal.throwIfAborted()
      t.emit({
        type: 'localActivity',
        label: isPage
          ? '浏览器 · ' + localLabel(report.title || report.status)
          : '选定窗口 · ' + (a.operation === 'view' ? '已读取画面' : '已点击，请核对变化'),
      })
      t.result(request.id, true, JSON.stringify(report), undefined, image)
      return
    }
    if (tool === 'get_capabilities') return capabilities(t.cwd, { ...t, machine: true, locations: loc })
    if (tool === 'computer_info') return machineInfo(loc, a, signal)
    if (tool === 'verify_tools') {
      t.checks = await verifyTools(t.cwd, a.names, signal)
      return t.checks
    }
    if (tool === 'read_command_log') return t.processes.log(a)
    if (tool === 'file_info') {
      const target = loc.resolve(a.path)
      const info = lstatSync(target)
      return {
        path: loc.label(target),
        directory: info.isDirectory(),
        bytes: info.size,
        modified: info.mtime.toISOString(),
      }
    }
    if (tool === 'project_tree')
      return inspectWorkspace(
        loc.directory(a.path),
        'project_tree',
        { path: '', offset: a.offset ?? 0, page: true },
        signal,
      )
    if (tool === 'find_text' || tool === 'search_local') {
      return this.searches.read(a.cursor ? null : loc.directory(a.path || '@project'), a, signal)
    }
    if (tool === 'read_file') {
      const { root, path } = loc.file(a.path)
      return inspectWorkspace(root, tool, { ...a, path }, signal)
    }
    if (tool === 'read_document') {
      const { root, path, target } = loc.file(a.path)
      const offset = a.offset ?? 0,
        page = a.page ?? 0
      guard(
        Number.isSafeInteger(offset) &&
          offset >= 0 &&
          Number.isSafeInteger(page) &&
          page >= 0 &&
          page <= 1200,
        '无效的文档位置',
      )
      const item = previewItem(root, path)
      guard(
        item.mime && item.encoded,
        '仅支持 5 MiB 内的 PNG、JPEG、WebP、PDF 和 Office 文档，更大文件请使用附件',
      )
      guard(!page || item.mime === 'application/pdf', '仅 PDF 可以指定页码')
      const image = item.mime.startsWith('image/') || page > 0
      guard(!image || this.images, '此主机或模型不支持返回图片，请添加图片附件或升级主机')
      t.offer(
        request,
        {
          kind: 'file',
          tool: 'local_document',
          args: { name: basename(target), mime: item.mime, encoded: item.encoded, offset, page },
        },
        { kind: 'document', image },
      )
      return
    }
    if (writers.has(tool)) {
      const { root, path, target } = loc.file(a.path, true, true)
      const change = propose(root, tool, { ...a, path })
      signal.throwIfAborted()
      commitLocal(root, change)
      t.emit({ type: 'localChange', proposal: { ...change, path: target } })
      return { path: loc.label(target), verified: true }
    }
    if (tool === 'create_office') {
      const { file, report } = saveOffice(loc, a, signal)
      t.emit({ type: 'localOutputs', paths: [file] })
      return report
    }
    if (tool === 'inspect_sqlite') {
      const plan = databasePlan(loc, a)
      if (a.operation === 'sample')
        return this.confirm(
          request,
          plan.display,
          '将从本机数据库副本读取最多 12 列的样例并交给模型。即使过滤了常见敏感列，也请先确认内容适合发送。',
          () => plan.read(signal),
        )
      return plan.read(signal)
    }
    if (tool === 'compare_files') return identifyDuplicates(loc, a.paths, signal)
    if (tool === 'organize_files') {
      const plan = prepareGroup(loc, a.operation, a.files, a.reason)
      return this.confirm(
        request,
        plan.display,
        '将依次操作已列文件，目标同名时不覆盖。回收会保留可恢复的副本，不释放空间。遇到错误会停止，已完成的项目将保留。',
        () =>
          commitGroup(loc, plan, signal, (entry, result) => {
            if (result.output) t.emit({ type: 'localOutputs', paths: [entry.dest] })
            if (result.undo) t.emit({ type: 'recycled', path: entry.src, undo: result.undo })
          }),
        undefined,
        ['copy', 'move'].includes(a.operation),
      )
    }
    if (tool === 'manage_file') {
      if (a.operation === 'list_recovery') return recoveryList(loc, a.path)
      const plan = prepareTransfer(loc, a)
      const execute = async () => {
        const result = await commitTransfer(loc, plan, signal)
        if (result.output) t.emit({ type: 'localOutputs', paths: [plan.dest] })
        if (result.undo) t.emit({ type: 'recycled', path: plan.src, undo: result.undo })
        return result
      }
      if (plan.operation === 'copy') return execute()
      return this.confirm(
        request,
        plan.display,
        plan.operation === 'recycle'
          ? '核对副本后，原文件将移入同目录的 .relaydesk-recovery，可以恢复，不会释放磁盘空间。'
          : '仅操作所列文件，不覆盖已有目标。请核对来源和去向。',
        execute,
        undefined,
        ['move', 'restore'].includes(plan.operation),
      )
    }
    if (tool === 'process_io') return t.processes.control(a)
    if (tool === 'project_build') {
      const job = buildPlan(loc, a)
      if (!job.plan) return job.view
      return this.confirm(
        request,
        job.plan.display,
        '将构建所选工程。项目中的构建脚本会以本机用户身份执行，请确认来源可信。此操作未请求烧录或启动调试。',
        () => job.run(t, signal),
        job.plan.cwd,
        true,
      )
    }
    if (tool === 'test_local_page') {
      const plan = webPlan(a)
      guard(!plan.screenshot || this.images, '此模型不支持页面截图，请仅验证文字和交互')
      return this.confirm(
        request,
        plan.display,
        '在临时浏览器中验证你指定的本机开发页面。请核对端口和动作。页面内容、错误及选中的截图会发给模型。',
        async () => {
          const { report, image } = await checkWeb(plan, signal)
          t.emit({
            type: 'localActivity',
            label:
              '页面验证完成 · HTTP ' +
              (report.status || '未知') +
              ' · ' +
              report.steps.filter((x) => x.passed).length +
              '/' +
              report.steps.length +
              ' 步通过 · ' +
              report.diagnostics.length +
              ' 条诊断',
          })
          return { webReport: report, image }
        },
        undefined,
        true,
      )
    }
    if (tool === 'run_local') {
      const plan = machinePlan(loc, a)
      const execute = () =>
        t.processes.start(plan, a, () => {
          // Keep paths on the local connector. Never watch a whole drive, home
          // or any ancestor of home. A file event does not prove authorship.
          const home = loc.places.get('home')
          if (
            plan.cwd === parse(plan.cwd).root ||
            home === plan.cwd ||
            home.startsWith(join(plan.cwd, '/'))
          )
            return () => []
          const broad = [...loc.places].some(([key, path]) => key !== 'project' && path === plan.cwd)
          const finish = trackOutputs(plan.cwd, !broad)
          return () =>
            finish().flatMap((path) => {
              try {
                return [loc.resolve(join(plan.cwd, path))]
              } catch {
                return []
              }
            })
        })
      if (plan.review) {
        const git = await reviewGit(plan, signal)
        if (git)
          return this.confirm(
            request,
            plan.display + '\n\n' + git.preview,
            '本次操作可能修改仓库、调用钩子或联系远端。核对分支、文件和命令。分支及文件状态摘要不能替代逐行检查。',
            () => git.run(execute),
            plan.cwd,
          )
      }
      if (plan.review)
        return this.confirm(
          request,
          plan.display,
          '这是交互任务或自定义程序。请核对参数和目录。允许后它会以本机用户身份运行，输出将交给模型。',
          execute,
          plan.cwd,
          routineCommand(plan, a),
        )
      return execute()
    }
    if (tool === 'open_local') {
      if (a.operation === 'app') {
        const plan = machinePlan(loc, a, true)
        return this.confirm(
          request,
          plan.display,
          '此应用将显示在本机桌面，可能在任务结束后继续运行。请检查程序和参数。',
          () => launchApp(plan, signal),
          plan.cwd,
          routineApp(plan),
        )
      }
      guard(a.operation === 'open' || a.operation === 'reveal', '请选择 open、reveal 或 app')
      const { root, path, target } = loc.file(a.path)
      const plan = launchPlan(root, path, a.operation)
      return this.confirm(
        request,
        plan.file,
        '将在这台电脑上打开文件或文件夹。请先确认内容可信。',
        async () => {
          signal.throwIfAborted()
          await openItem(root, path, a.operation)
          return { path: loc.label(target), status: 'requested', windowVerified: false }
        },
        undefined,
        plan.kind === 'folder' || /\.(?:txt|md|pdf|png|jpe?g|webp|csv|xlsx|docx|pptx)$/i.test(target),
      )
    }
    throw new DeskError('未启用该本机操作')
  }
}
