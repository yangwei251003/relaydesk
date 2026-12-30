import { checkOpenness } from './openness.mjs'
import { guard, safeMessage, secret, DeskError } from './guards.mjs'
import { inspectWorkspace, propose, commitLocal } from './workspace.mjs'
import { ComputerTurn } from './computer.mjs'
import { LogBook, ProcessBook } from './machine-process.mjs'
import { capabilities } from './machine-info.mjs'
import { SearchBook } from './workspace.mjs'
import { planCommand, executeCommand, excerpt } from './commands.mjs'
import { pluginRequest, runPlugin } from './device-plugins.mjs'
import { trackOutputs } from './project-files.mjs'

// Created only by a start action on the authenticated device. The host has
// neither the local approval IDs nor access to the UI action dispatcher.
export class LocalTurn {
  trace = secret(18)
  pending = new Map()
  received = new Set()
  controller = new AbortController()
  constructor({
    cwd,
    mode,
    emit,
    send,
    tools = new Map(),
    trusted = false,
    locations,
    images = false,
    automation = {},
    logs = new LogBook(),
  }) {
    this.automation = automation
    this.trusted = trusted === true && mode === 'agent'
    this.serial = Promise.resolve()
    this.tools = tools
    this.cwd = cwd
    this.mode = mode
    this.emit = emit
    this.send = send
    this.searches = new SearchBook()
    this.processes = new ProcessBook(
      logs,
      (x) => {
        if (this.active) this.emit(x)
      },
      this.controller.signal,
    )
    if (this.trusted && locations) this.computer = new ComputerTurn(this, locations, images)
  }
  get active() {
    return !this.controller.signal.aborted
  }
  stop() {
    this.controller.abort()
    this.pending.clear()
  }
  result(id, ok, text, answers, image) {
    if (!this.active) return
    if (text.length > 96000) {
      ok = false
      text = '结果超过传输限制，请缩小范围或分页查询'
    }
    this.send({ type: 'answer', id, ok, text, answers, ...(image ? { image } : {}) })
  }
  enableForPending(id) {
    const eligible = (job) => job && ['file', 'command', 'plugin'].includes(job.kind)
    guard(
      this.active && this.mode === 'agent' && !this.trusted && eligible(this.pending.get(id)),
      '当前审批已失效',
    )
    this.trusted = true
    const ids = []
    for (const [key, job] of this.pending) {
      if (!eligible(job)) continue
      ids.push(key)
      this.schedule(key, job)
    }
    return ids
  }
  offer(request, details, job) {
    guard(this.active, '任务已停止')
    guard(this.pending.size < 10, '待确认的操作过多')
    const id = secret(20)
    this.pending.set(id, { ...job, remote: request.id })
    // Only the authenticated local UI can opt into a trusted project. Never
    // take consent from a model, project file, remote peer or task arguments.
    if (
      this.trusted &&
      (['file', 'command', 'plugin'].includes(job.kind) ||
        (job.kind === 'computer' && job.routine === true && this.automation.routine === true))
    ) {
      this.schedule(id, this.pending.get(id))
      return
    }
    this.emit({ type: 'request', id, ...details })
  }
  schedule(id, job) {
    this.serial = this.serial
      .then(async () => {
        if (!this.active || !this.pending.has(id)) return
        this.emit({
          type: 'localActivity',
          label:
            job.kind === 'computer'
              ? '已自动批准 · ' + job.summary
              : '完全访问 · ' +
                (job.kind === 'file'
                  ? '写入 ' + job.proposal.path
                  : job.kind === 'command'
                    ? '运行 ' + job.plan.program
                    : job.job.plugin.name + ' / ' + job.job.name),
        })
        await this.answer({ id, ok: true })
      })
      .catch(() => {
        if (this.active) this.result(job.remote, false, '本机操作未能完成')
      })
  }
  async receive(x) {
    if (!this.active || x.trace !== this.trace) return
    if (x.type === 'started') {
      if (!this.started) {
        this.started = true
        this.run = typeof x.run === 'string' ? x.run.slice(0, 64) : ''
        this.emit({ type: 'started', run: this.run })
      }
      return
    }
    if (!this.started) return
    if (
      x.type === 'imageChunk' &&
      this.image &&
      x.run === this.run &&
      typeof x.data === 'string' &&
      x.data.length <= 1048576
    ) {
      this.emit({
        type: 'imageChunk',
        run: this.run,
        id: x.id,
        part: x.part,
        total: x.total,
        data: x.data,
      })
      return
    }
    if (x.type === 'progress' && x.run === this.run) {
      this.emit({
        type: 'progress',
        run: this.run,
        phase: this.executing
          ? 'command'
          : typeof x.phase === 'string'
            ? x.phase.slice(0, 15)
            : 'unknown',
        quiet: Number.isSafeInteger(x.quiet) ? x.quiet : 0,
      })
      return
    }
    if (this.image && x.type !== 'activity') return
    if (x.type === 'steered' && x.run === this.run && typeof x.id === 'string')
      this.emit({ type: 'steered', run: this.run, id: x.id.slice(0, 64) })
    if (x.type === 'activity' && typeof x.label === 'string')
      this.emit({ type: x.type, label: x.label.slice(0, 240) })
    if (
      ['delta', 'message'].includes(x.type) &&
      typeof x.text === 'string' &&
      typeof x.item === 'string'
    )
      this.emit({ type: x.type, text: x.text, item: x.item.slice(0, 180) })
    if (x.type === 'plan' && Array.isArray(x.steps))
      this.emit({
        type: 'plan',
        steps: x.steps
          .filter((s) => typeof s?.step === 'string' && typeof s?.status === 'string')
          .slice(0, 100),
      })
    if (x.type !== 'request') return
    if (typeof x.id !== 'string' || !/^[-\w]{1,64}$/.test(x.id) || this.received.has(x.id)) return
    this.received.add(x.id)
    try {
      guard(this.received.size <= 600, '工具调用次数已达上限')
      if (x.kind === 'input') {
        const question = x.questions?.[0]?.question
        guard(typeof question === 'string' && question.length <= 1000)
        this.offer(
          x,
          { kind: 'input', questions: [{ id: 'choice', question, required: true }] },
          { kind: 'input' },
        )
        return
      }
      guard(x.kind === 'file', '未知的设备操作')
      const args = typeof x.args === 'string' ? JSON.parse(x.args) : x.args
      guard(args && typeof args === 'object' && !Array.isArray(args))
      if (x.tool === 'get_capabilities') {
        const tiaOpenness =
          this.computer && this.automation.tia
            ? await checkOpenness('check', this.controller.signal).catch(() => 'unknown')
            : undefined
        this.result(
          x.id,
          true,
          JSON.stringify({
            tiaOpenness,
            ...(await capabilities(this.cwd, {
              mode: this.mode,
              tools: this.tools,
              trusted: this.trusted,
              locations: this.computer?.locations,
              machine: !!this.computer,
              checks: this.checks,
              automation: this.automation,
            })),
          }),
        )
        return
      }
      if (x.tool === 'read_command_log') {
        this.result(x.id, true, JSON.stringify(this.processes.log(args)))
        return
      }
      if (this.computer?.accepts(x.tool, args)) {
        await this.computer.receive(x, x.tool, args)
        return
      }
      if (x.tool === 'read_attachment') {
        this.offer(x, { kind: 'file', tool: 'read_attachment', args }, { kind: 'attachment' })
        return
      }
      if (['project_tree', 'read_file', 'find_text'].includes(x.tool)) {
        const name = {
          project_tree: '读取本机目录',
          read_file: '读取本机文件',
          find_text: '搜索本机项目',
        }[x.tool]
        this.emit({
          type: 'localActivity',
          label: name + ' ' + String(args.path || args.query || '.').slice(0, 200),
        })
        const value =
          x.tool === 'find_text'
            ? await this.searches.read(this.cwd, args, this.controller.signal)
            : await inspectWorkspace(this.cwd, x.tool, args, this.controller.signal)
        this.result(x.id, true, JSON.stringify(value))
        return
      }
      if (x.tool === 'call_device_plugin') {
        const job = pluginRequest(args, this.tools, this.cwd)
        guard(job.plugin.kind === 'local' || this.mode === 'agent', '外部插件只能在执行模式使用')
        this.offer(
          x,
          {
            kind: 'approval',
            command: job.display,
            cwd: job.plugin.kind === 'window' ? undefined : this.cwd,
            reason:
              job.plugin.kind === 'window'
                ? job.step.reason
                : job.plugin.kind === 'local'
                  ? '读取本机项目信息，结果将提交给模型。'
                  : '启动此电脑配置的 MCP 插件。程序拥有本机用户权限，工具结果将提交给模型。',
          },
          { kind: 'plugin', job },
        )
        return
      }
      guard(this.mode === 'agent', '只读模式不能写入或执行命令')
      if (x.tool === 'run_command') {
        const plan = planCommand(this.cwd, args)
        this.offer(
          x,
          {
            kind: 'approval',
            command: plan.display,
            cwd: this.cwd,
            reason:
              '在本机运行开发工具。它将使用当前用户的系统权限，可能访问项目外资源或联网。程序输出会发送给模型。',
          },
          { kind: 'command', plan },
        )
      } else {
        const proposal = propose(this.cwd, x.tool, args)
        this.offer(x, { kind: 'localFile', proposal }, { kind: 'file', proposal })
      }
    } catch (e) {
      this.result(x.id, false, safeMessage(e))
    }
  }
  async answer(m) {
    const item = this.pending.get(m.id)
    guard(this.active && item, '本机请求已失效或已处理')
    this.pending.delete(m.id)
    if (m.ok !== true) {
      this.result(
        item.remote,
        false,
        'The user declined this operation. Do not retry without their request.',
      )
      return
    }
    try {
      if (item.kind === 'computer') {
        const result = await item.execute()
        this.result(
          item.remote,
          true,
          JSON.stringify(result.webReport || result),
          undefined,
          result.webReport ? result.image : undefined,
        )
      } else if (item.kind === 'document') {
        guard(typeof m.text === 'string' && m.text.length <= 96000, '文档结果过长')
        if (item.image)
          guard(
            typeof m.image === 'string' &&
              m.image.length <= 3000000 &&
              /^data:image\/(?:jpeg|png|webp);base64,[a-zA-Z0-9+/]+=*$/.test(m.image),
            '无效的图片结果',
          )
        this.result(item.remote, true, m.text, undefined, item.image ? m.image : undefined)
      } else if (item.kind === 'attachment') {
        guard(typeof m.text === 'string' && m.text.length <= 96000)
        this.result(item.remote, true, m.text)
      } else if (item.kind === 'input') {
        const answer = m.answers?.choice?.answers?.[0]
        guard(typeof answer === 'string' && answer.length <= 4000, '答复过长')
        this.result(item.remote, true, answer, { choice: { answers: [answer] } })
      } else if (item.kind === 'file') {
        const path = commitLocal(this.cwd, item.proposal)
        this.emit({ type: 'localChange', proposal: item.proposal })
        this.result(item.remote, true, '已在用户设备上写入并核对 ' + path)
      } else if (item.kind === 'plugin') {
        const output = await runPlugin(item.job, this.controller.signal)
        if (!this.active) return
        if (item.job.plugin.kind === 'window') {
          this.emit({
            type: 'localActivity',
            label: item.job.name === 'inspect' ? '已检查选定窗口' : '已发出本机窗口操作',
          })
          this.result(item.remote, true, output)
          return
        }
        this.emit({
          type: 'command',
          command: item.job.plugin.name + ' / ' + item.job.name,
          code: 0,
          output,
        })
        this.result(item.remote, true, output)
      } else if (item.kind === 'command') {
        guard(!this.executing, '请等待当前命令执行完成')
        this.executing = true
        this.emit({ type: 'activity', label: '在本机执行 ' + item.plan.program })
        const outputs = trackOutputs(this.cwd)
        const { id, log } = this.processes.allocate(this.cwd, item.plan.display)
        let outcome
        try {
          outcome = await executeCommand(
            item.plan,
            this.controller.signal,
            (n, tail) => {
              this.emit({ type: 'localProgress', id, count: n, tail, program: item.plan.program })
              this.emit({ type: 'activity', label: '本机执行中 · 已收到 ' + n + ' 个字符' })
            },
            log,
          )
        } finally {
          const paths = outputs()
          if (this.active && paths.length) this.emit({ type: 'localOutputs', paths })
          this.executing = false
        }
        if (!this.active) return
        this.emit({ type: 'command', id, command: item.plan.display, cwd: this.cwd, ...outcome })
        this.result(
          item.remote,
          outcome.code === 0,
          JSON.stringify({
            id,
            exitCode: outcome.code,
            output: excerpt(outcome.output, 28000),
            length: log.text().length,
          }),
        )
      } else throw new DeskError('未知的操作')
    } catch (e) {
      if (!this.active) return
      this.emit({ type: 'localActivity', label: safeMessage(e) })
      this.result(item.remote, false, safeMessage(e))
    }
  }
}
