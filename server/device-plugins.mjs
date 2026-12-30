import { release } from '../shared/release.mjs'
// Local plugins are selected on the target. The model sees only the configured
// tool names and descriptions. It cannot configure a server or supply argv.
import { readFileSync, realpathSync, lstatSync, existsSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { isAbsolute, relative, join } from 'node:path'
import { secret, guard, DeskError } from './guards.mjs'
import { describeProject } from './project.mjs'
import { status, gitDiff } from './git.mjs'
import { validateFolder } from './environment.mjs'
import { commandEnv, redactOutput, stopTree } from './commands.mjs'
import { inspectWorkspace } from './workspace.mjs'
const simple = /^[A-Za-z][a-zA-Z0-9_-]{0,45}$/
const forbidden = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/
function loadConfig(file) {
  const s = lstatSync(file)
  guard(s.isFile() && s.nlink === 1 && s.size <= 60000 && !s.isSymbolicLink(), '插件配置文件无效')
  const config = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
  guard(Array.isArray(config.servers) && config.servers.length <= 20, '最多配置 20 个本地插件')
  const plugins = [],
    names = new Set()
  for (const server of config.servers) {
    const { name, command, args = [], tools } = server
    guard(typeof name === 'string' && simple.test(name) && !names.has(name), '插件名称无效或重复')
    names.add(name)
    guard(
      typeof command === 'string' &&
        isAbsolute(command) &&
        !forbidden.test(command) &&
        !/^[/\\]{2}/.test(command),
      '请使用本机程序的绝对路径',
    )
    const exe = realpathSync(command)
    guard(
      lstatSync(exe).isFile() && !/\.(?:bat|cmd|ps1|vbs|lnk)$/i.test(exe),
      '请直接指定本机可执行文件',
    )
    guard(
      Array.isArray(args) &&
        args.length <= 30 &&
        args.every((x) => typeof x === 'string' && x.length < 900 && !forbidden.test(x)),
      '插件启动参数无效',
    )
    guard(
      tools &&
        typeof tools === 'object' &&
        !Array.isArray(tools) &&
        Object.keys(tools).length > 0 &&
        Object.keys(tools).length <= 12,
    )
    const allowed = {}
    for (const [tool, description] of Object.entries(tools)) {
      guard(
        simple.test(tool) &&
          typeof description === 'string' &&
          description.length <= 300 &&
          !forbidden.test(description),
      )
      allowed[tool] = description
    }
    plugins.push({
      name: 'MCP · ' + name,
      prefix: 'mcp_' + name,
      kind: 'mcp',
      exe,
      args,
      tools: allowed,
      autoTools: Array.isArray(server.autoTools)
        ? server.autoTools.filter((k) => Object.hasOwn(allowed, k))
        : [],
    })
  }
  return plugins
}
export function devicePlugins(root, file, skills) {
  if (!root) return { ...skills, warnings: [] }
  const items = [
    {
      name: '本机项目分析',
      prefix: 'workspace',
      kind: 'local',
      tools: {
        environment: 'Inspect framework and dependency markers and installed tool names. No parameters.',
        scripts: 'List scripts from package.json without running them. No parameters.',
      },
    },
  ]
  if (existsSync(join(root, '.git')))
    items.push({
      name: 'Git 变更审阅',
      prefix: 'git',
      kind: 'local',
      tools: {
        status: 'List current branch and changed project paths. No parameters.',
        diff: 'Inspect the current staged and unstaged diff for one changed file. Required string path.',
      },
    })
  const warnings = []
  if (file && existsSync(file)) {
    try {
      items.push(...loadConfig(file))
    } catch {
      warnings.push('本机 plugins.json 配置无效，未运行任何外部插件')
    }
  }
  for (const entry of items) {
    const id = secret(12)
    skills.bindings.set(id, { plugin: entry })
    const description =
      entry.kind === 'mcp'
        ? '本机 stdio · ' + Object.keys(entry.tools).join('、')
        : entry.prefix === 'git'
          ? '核对当前分支、变更文件与暂存区差异。仅查看。'
          : '读取本机可用工具、项目技术栈和 package.json 脚本。'
    skills.entries.push({ id, name: entry.name, kind: 'plugin', description, enabled: true })
  }
  return { ...skills, warnings }
}
export function selectPlugins(ids, bindings, mode, windowGrant = null) {
  guard(Array.isArray(ids) && ids.length <= 6)
  const skills = [],
    tools = new Map()
  for (const id of ids) {
    const binding = bindings.get(id)
    guard(binding, '所选扩展已过期，请重新选择')
    if (!binding.plugin) {
      skills.push(id)
      continue
    }
    const plugin = binding.plugin
    guard(plugin.kind !== 'mcp' || mode === 'agent', '外部插件只能在执行模式使用')
    for (const [name, description] of Object.entries(plugin.tools)) {
      const key = plugin.prefix + '.' + name
      tools.set(key, { plugin, name, description })
    }
  }
  if (windowGrant) {
    guard(windowGrant.kind === 'window' && mode === 'agent', '请选择执行模式')
    for (const [name, description] of Object.entries(windowGrant.tools))
      tools.set(windowGrant.prefix + '.' + name, { plugin: windowGrant, name, description })
  }
  guard(tools.size <= 24, '单次最多启用 24 个插件工具')
  const guidance = tools.size
    ? 'Use call_device_plugin only with the following actions enabled on this device for this turn. The local connector handles approvals. Supply arguments_json as JSON object text.\n' +
      [...tools].map(([name, t]) => name + ' — ' + t.description).join('\n')
    : ''
  return { skills, tools, guidance }
}
export function pluginRequest(a, tools, cwd) {
  const item = tools.get(a?.action)
  guard(
    item && typeof a.arguments_json === 'string' && a.arguments_json.length <= 8000,
    '未在本轮启用该插件工具',
  )
  const args = JSON.parse(a.arguments_json)
  guard(args && typeof args === 'object' && !Array.isArray(args))
  const { plugin, name } = item
  if (plugin.kind === 'window') {
    const step = plugin.prepare(name, args)
    return { plugin, name, cwd, step, display: step.display }
  }
  if (plugin.kind === 'mcp') {
    const rel = relative(cwd, plugin.exe)
    guard(isAbsolute(rel) || rel.startsWith('..'), '插件程序必须位于项目以外')
  } else if (name === 'diff') guard(Object.keys(args).length === 1 && typeof args.path === 'string')
  else guard(!Object.keys(args).length, '这项操作不接受参数')
  const display = [
    plugin.name + ' / ' + name,
    ...(plugin.exe ? [[plugin.exe, ...plugin.args].map((s) => JSON.stringify(s)).join(' ')] : []),
    JSON.stringify(args, null, 2),
  ].join('\n')
  guard(!forbidden.test(display.replaceAll('\n', '')), '无法安全显示此请求')
  return { plugin, name, args, cwd, display }
}
export async function runPlugin(job, signal) {
  const { plugin, name, args, cwd } = job
  signal.throwIfAborted()
  guard(validateFolder(cwd) === cwd, '项目目录已变更')
  let result
  if (plugin.kind === 'window') result = await plugin.execute(job.step, signal, cwd)
  else if (plugin.kind === 'mcp') result = await stdio(job, signal)
  else if (name === 'environment') result = describeProject(cwd)
  else if (name === 'status') result = await status(cwd)
  else if (name === 'diff') result = await gitDiff(cwd, args.path)
  else if (name === 'scripts') {
    const data = await inspectWorkspace(cwd, 'read_file', { path: 'package.json', offset: 0 }, signal)
    guard(data.nextOffset === null, 'package.json 过长，请按段查看')
    result = JSON.parse(data.content).scripts || {}
  } else throw new DeskError('未启用的工具')
  signal.throwIfAborted()
  return redactOutput(typeof result === 'string' ? result : JSON.stringify(result), cwd).slice(0, 36000)
}

// Bounded one-shot MCP stdio client. No HTTP, environment imports, delegated
// credentials, server-side sampling, resource links or implicit approvals.
function stdio({ plugin, name, args, cwd }, signal) {
  return new Promise((resolve, reject) => {
    guard(realpathSync(plugin.exe) === plugin.exe, '插件位置已变更')
    const child = spawn(plugin.exe, plugin.args, {
      shell: false,
      cwd,
      windowsHide: true,
      env: commandEnv(),
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    let buf = '',
      total = 0,
      stage = 1,
      done = false,
      exited = false
    const finish = (reason, text) => {
      if (done) return
      done = true
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      const settle = () => {
        if (reason) reject(new DeskError(reason))
        else resolve(text)
      }
      if (exited) return settle()
      child.once('close', settle)
      child.stdin.end()
      const limit = setTimeout(
        () => {
          if (!exited) stopTree(child)
        },
        reason ? 0 : 200,
      )
      limit.unref()
      child.once('close', () => clearTimeout(limit))
    }
    const abort = () => finish('本机插件已中断')
    const timer = setTimeout(() => finish('本机插件等待超时'), 60000)
    signal.addEventListener('abort', abort, { once: true })
    child.on('error', () => finish('插件程序无法启动'))
    child.stdin.on('error', () => finish('插件通信已结束'))
    child.on('close', () => {
      exited = true
      finish('插件在返回结果前退出')
    })
    const send = (m) => {
      if (!done) child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n')
    }
    const receive = (m) => {
      guard(m.jsonrpc === '2.0')
      if (m.method) {
        if (m.id != null)
          send(
            m.method === 'ping'
              ? { id: m.id, result: {} }
              : { id: m.id, error: { code: -32601, message: 'Not supported' } },
          )
        return
      }
      guard(m.id === stage && m.result && !m.error)
      if (stage === 1) {
        guard(
          ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'].includes(m.result.protocolVersion) &&
            m.result.capabilities?.tools,
        )
        send({ method: 'notifications/initialized' })
        send({ id: ++stage, method: 'tools/list', params: {} })
      } else if (stage === 2) {
        guard(m.result.tools?.some((t) => t.name === name))
        send({ id: ++stage, method: 'tools/call', params: { name, arguments: args } })
      } else {
        guard(!m.result.isError)
        const text = (m.result.content || [])
          .filter((x) => x.type === 'text' && typeof x.text === 'string')
          .map((x) => x.text)
          .join('\n')
        guard(text || m.result.structuredContent)
        finish(null, text || JSON.stringify(m.result.structuredContent))
      }
    }
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (s) => {
      if (done) return
      total += s.length
      if (total > 700000) return finish('插件结果过长')
      buf += s
      try {
        let at
        while (!done && (at = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, at).trim()
          buf = buf.slice(at + 1)
          if (line) receive(JSON.parse(line))
        }
      } catch {
        finish('本地插件响应异常，或工具未列在允许清单中')
      }
    })
    send({
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 'relaydesk', version: release },
      },
    })
  })
}
