import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import {
  homedir,
  platform,
  release,
  arch,
  cpus,
  freemem,
  totalmem,
  availableParallelism,
  loadavg,
} from 'node:os'
import { join, basename, parse, isAbsolute } from 'node:path'
import { readdirSync, lstatSync, statfsSync, realpathSync, existsSync } from 'node:fs'
import { commandEnv, planCommand, redactOutput } from './commands.mjs'
import { guard, DeskError, safeMessage, secret } from './guards.mjs'
import { detectedTools, developerTools, source, locate } from './tool-paths.mjs'
import { psBinary, scanTools, localEnvironment } from './environment.mjs'
import { Locations } from './machine-paths.mjs'

const exec = promisify(execFile)
const win = process.platform === 'win32'
// Only constant queries are executed by PowerShell. No text from a model or
// document is ever interpolated, passed on stdin or evaluated as a command.
const queries = {
  wsl: "Get-ChildItem -LiteralPath 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss' -ErrorAction SilentlyContinue | Select-Object -First 1 -Property @{Name='installed';Expression={$true}}",
  places: String.raw`
  $dl=(Get-ItemProperty -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders' -ErrorAction SilentlyContinue).'{374DE290-123F-4565-9164-39C4925E467B}'
  [pscustomobject]@{
    drives=@([IO.DriveInfo]::GetDrives()| Where-Object {$_.DriveType -in 'Fixed','Removable','Ram' -and $_.IsReady} | ForEach-Object {$_.Name})
    desktop=[Environment]::GetFolderPath('DesktopDirectory')
    documents=[Environment]::GetFolderPath('MyDocuments')
    downloads=$dl
    pictures=[Environment]::GetFolderPath('MyPictures')
    music=[Environment]::GetFolderPath('MyMusic')
    videos=[Environment]::GetFolderPath('MyVideos')
  }`,
  graphics:
    'Get-CimInstance Win32_VideoController | Select-Object Name,AdapterRAM,DriverVersion,CurrentHorizontalResolution,CurrentVerticalResolution',
  devices: String.raw`
    Get-CimInstance Win32_PnPEntity -Filter "Present=TRUE" | Where-Object {$_.PNPClass -in 'Ports','Bluetooth' -or $_.DeviceID -like 'USB\*' -or $_.Name -match 'ST[- ]?LINK|J[- ]?LINK|DAPLink|CMSIS-DAP'} | Select-Object Name,PNPClass,Status
  `,
  apps: String.raw`
    foreach($folder in @('StartMenu','CommonStartMenu')){
      $dir=[Environment]::GetFolderPath($folder)
      if ($dir -and [IO.Directory]::Exists($dir)) {
        Get-ChildItem -LiteralPath $dir -File -Filter *.lnk -Recurse -ErrorAction SilentlyContinue | Select-Object -First 700 | ForEach-Object {
          if(($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0 -and $_.BaseName -notmatch '卸载|Uninstall'){
            [pscustomobject]@{name=$_.BaseName;source='开始菜单'}
          }
        }
      }
    }
    foreach($base in @('HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion','HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion','HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion')){
      Get-ItemProperty -Path ($base+'\Uninstall\*') -ErrorAction SilentlyContinue | Where-Object {$_.DisplayName -and $_.SystemComponent -ne 1} | ForEach-Object {
        $exe=([string]$_.DisplayIcon -replace ',\s*-?\d+$','').Trim('"')
        if ($exe -notmatch '\.exe$' -or $exe -match '(?i)unins|uninstall|setup\.exe$') {$exe=''}
        [pscustomobject]@{name=$_.DisplayName;version=$_.DisplayVersion;source='Uninstall';exe=$exe}
      }
      Get-ItemProperty -Path ($base+'\App Paths\*') -ErrorAction SilentlyContinue | ForEach-Object {
        [pscustomobject]@{name=$_.PSChildName;source='App Paths';exe=([string]$_.'(default)').Trim('"')}
      }
    }
  `,
  processes:
    'Get-Process | Group-Object ProcessName | ForEach-Object {[pscustomobject]@{name=$_.Name;count=$_.Count;memory=($_.Group | Measure-Object WorkingSet64 -Sum).Sum}} | Sort-Object memory -Descending',
}
async function queryWindows(name, signal) {
  guard(win && Object.hasOwn(queries, name), '本机不支持此 Windows 查询')
  signal?.throwIfAborted()
  const root = process.env.SystemRoot
  const script =
    "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); $items=@(& { " +
    queries[name] +
    ' });[Console]::WriteLine((ConvertTo-Json -InputObject $items -Compress -Depth 4))'
  try {
    const { stdout } = await exec(
      psBinary(),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
      {
        cwd: join(root, 'System32'),
        windowsHide: true,
        timeout: name === 'places' ? 12000 : 25000,
        signal,
        env: {
          ...commandEnv(),
          PATH: join(root, 'System32'),
          PSModulePath: join(root, 'System32/WindowsPowerShell/v1.0/Modules'),
        },
        maxBuffer: 5 * 1024 * 1024,
        encoding: 'utf8',
      },
    )
    const result = JSON.parse(stdout)
    guard(Array.isArray(result))
    return result
  } catch {
    signal?.throwIfAborted()
    throw new DeskError('Windows 查询未完成，请检查系统组件和访问权限')
  }
}
export async function machineLocations(cwd, signal) {
  if (!win) return new Locations(cwd)
  try {
    const [data] = await queryWindows('places', signal)
    guard(data?.drives?.length && Array.isArray(data.drives))
    return new Locations(cwd, data)
  } catch {
    signal?.throwIfAborted()
    const result = new Locations(cwd)
    result.warning = '未能读取 Windows 已知文件夹，仅列出默认位置'
    return result
  }
}
function disks(locations) {
  const result = []
  for (const [name, dir] of locations.places) {
    if (dir !== parse(dir).root) continue
    try {
      const s = statfsSync(dir)
      result.push({
        name: '@' + (win ? name.toUpperCase() : name),
        bytes: s.blocks * s.bsize,
        freeBytes: s.bavail * s.bsize,
      })
    } catch {
      result.push({ name: '@' + name, available: false })
    }
  }
  return result
}

// List runtimes without starting a distribution or changing Docker context.
// Only the local default daemon socket is permitted, never a remote endpoint.
export function parseWslRows(bytes) {
  const text = bytes.toString(bytes.includes(0) ? 'utf16le' : 'utf8').replace(/^\uFEFF/, '')
  return text
    .trimEnd()
    .split(/\r?\n/)
    .map((l) => l.match(/^\s*(\*)?\s*(.+?)\s{2,}(.+?)\s{2,}([12])\s*$/))
    .filter(Boolean)
    .map((m) => ({
      name: redactOutput(m[2].trim().slice(0, 110)),
      source: m[1] ? 'WSL 默认' : 'WSL',
      version: 'WSL ' + m[4],
      Status: m[3].trim().slice(0, 55),
    }))
}
export function localDockerEndpoint(host) {
  return win
    ? host === 'npipe:////./pipe/docker_engine' || host === 'npipe:////./pipe/dockerDesktopLinuxEngine'
    : host === 'unix:///var/run/docker.sock'
}
async function runtimes(cwd, signal) {
  const rows = []
  const read = async (file, args) => {
    signal?.throwIfAborted()
    return (
      await exec(file, args, {
        env: commandEnv(),
        cwd: parse(file).root,
        timeout: 8000,
        windowsHide: true,
        maxBuffer: 512 * 1024,
        encoding: 'buffer',
        signal,
      })
    ).stdout
  }
  if (win) {
    try {
      const file = join(process.env.SystemRoot, 'System32', 'wsl.exe')
      // Do not run the WSL installer stub on machines without a distribution.
      const ready = await queryWindows('wsl', signal)
      if (!ready.length) rows.push({ name: 'WSL', Status: '当前用户下未发现已注册的发行版' })
      else {
        const list = parseWslRows(await read(file, ['--list', '--verbose']))
        rows.push(...(list.length ? list : [{ name: 'WSL', Status: '未能解析已注册的发行版状态' }]))
      }
    } catch {
      signal?.throwIfAborted()
      rows.push({ name: 'WSL', Status: '无法核对状态' })
    }
  }
  let docker
  try {
    docker = locate('docker', cwd)
  } catch {}
  if (!docker || (win && !/\.exe$/i.test(docker)))
    rows.push({ name: 'Docker', Status: '未找到可用的命令行程序' })
  else {
    try {
      const context = (await read(docker, ['context', 'show'])).toString().trim()
      guard(/^[\w.-]{1,90}$/.test(context) && !context.startsWith('-'), '上下文名称不可用')
      const host = (
        await read(docker, ['context', 'inspect', context, '--format', '{{.Endpoints.docker.Host}}'])
      )
        .toString()
        .trim()
      const info = { name: 'Docker · ' + context, source: 'Docker CLI' }
      if (!localDockerEndpoint(host)) rows.push({ ...info, Status: '不是支持的本机端点，未连接' })
      else {
        try {
          const data = await read(docker, [
            '--host',
            host,
            'ps',
            '--all',
            '--format',
            '{{.Names}}\t{{.State}}',
          ])
          const list = data.toString().trim().split(/\r?\n/).filter(Boolean)
          rows.push({ ...info, Status: '可连接 · ' + list.length + ' 个本机容器' })
          for (const line of list.slice(0, 500)) {
            const [name, state] = line.split('\t')
            if (name && state)
              rows.push({
                name: redactOutput(name.slice(0, 120)),
                Status: state.slice(0, 32),
                source: info.name,
              })
          }
        } catch {
          signal?.throwIfAborted()
          rows.push({ ...info, Status: '未能连接本机引擎' })
        }
      }
    } catch {
      signal?.throwIfAborted()
      rows.push({ name: 'Docker', Status: '已找到命令行程序，无法核对当前环境' })
    }
  }
  return rows
}
export async function machineInfo(locations, a, signal) {
  const topic = a.topic || 'system'
  if (topic === 'places')
    return { locations: locations.labels(), disks: disks(locations), warning: locations.warning }
  if (topic === 'system') {
    const cpu = cpus()
    return {
      os: platform(),
      release: release(),
      arch: arch(),
      cpu: cpu[0]?.model,
      logicalCpus: cpu.length,
      parallelism: availableParallelism(),
      load: win ? undefined : loadavg(),
      memoryBytes: totalmem(),
      freeMemoryBytes: freemem(),
      disks: disks(locations),
      checkedAt: new Date().toISOString(),
    }
  }
  guard(['graphics', 'devices', 'processes', 'apps', 'runtimes'].includes(topic), '未知的本机信息类型')
  const needle = String(a.query || '')
    .trim()
    .toLowerCase()
    .slice(0, 90)
  const offset = a.offset ?? 0
  guard(Number.isSafeInteger(offset) && offset >= 0, '页码无效')
  const items =
    topic === 'runtimes' ? await runtimes(locations.cwd, signal) : await queryWindows(topic, signal)
  signal?.throwIfAborted()
  if (topic === 'apps') {
    if (win)
      for (const [drive, root] of locations.places) {
        if (!/^[a-z]$/i.test(drive)) continue
        for (const base of ['Program Files', 'Program Files (x86)']) {
          const folder = join(root, base, 'Siemens', 'Automation')
          try {
            for (const entry of readdirSync(folder, { withFileTypes: true }).slice(0, 150)) {
              if (!entry.isDirectory() || !/^Portal V\d{1,2}(?:[._]\d+)?$/i.test(entry.name)) continue
              const file = join(folder, entry.name, 'Bin', 'Siemens.Automation.Portal.exe')
              if (validProgram(file))
                items.push({
                  name: 'Siemens TIA ' + entry.name + ' 博途',
                  exe: file,
                  source: '常用安装位置',
                })
            }
          } catch {}
        }
      }
    for (const [name, path] of knownApps()) items.push({ name, exe: path, source: '常用安装位置' })
    for (const name of detectedTools) {
      try {
        items.push({ name, source: '命令行', exe: locate(name, locations.cwd) })
      } catch {}
    }
  }
  const seen = new Set()
  const results = []
  for (const row of items) {
    if (!row || typeof row !== 'object') continue
    if (needle && !JSON.stringify(row).toLowerCase().includes(needle)) continue
    if (topic === 'apps') {
      const key = String(row.name) + '|' + String(row.exe || '')
      if (typeof row.name !== 'string' || seen.has(key)) continue
      seen.add(key)
      // Resolve only the visible page. Don't probe other drives or disclose
      // unrelated programs when a query asks for a single name.
      if (results.length < offset || results.length >= offset + 50) {
        results.push(null)
        continue
      }
      const exe = validProgram(row.exe)
      row.exe = undefined
      if (exe) {
        try {
          row.path = locations.label(exe)
        } catch {}
        const match = [...locations.apps].find(([, value]) => value === exe)
        if (match) row.launchKey = match[0]
        else {
          if (locations.apps.size >= 1000) locations.apps.delete(locations.apps.keys().next().value)
          row.launchKey = 'app-' + secret(12)
          locations.apps.set(row.launchKey, exe)
        }
      }
      row.executableVerified = !!exe
      row.cli =
        row.source === '命令行' ||
        (!!exe && /^(?:UV4|stm32cubeidec|STM32_Programmer_CLI)\.exe$/i.test(basename(exe)))
    }
    results.push(row)
  }
  return {
    topic,
    total: results.length,
    items: results.slice(offset, offset + 50),
    nextOffset: offset + 50 < results.length ? offset + 50 : null,
    coverage:
      topic === 'runtimes'
        ? '仅读取发行版及当前 Docker 上下文，最多列出 500 个本机容器，不切换环境。'
        : topic === 'apps'
          ? '开始菜单、注册表、常用路径和 PATH 候选，可能遗漏便携版。已定位文件不代表已启动或具备 SDK。'
          : undefined,
  }
}
function knownApps() {
  const paths = new Map()
  if (!win) return paths
  const root = process.env.SystemRoot
  const disk = parse(root).root
  for (const [name, file] of [
    ['Notepad', join(root, 'System32', 'notepad.exe')],
    ['Calculator', join(root, 'System32', 'calc.exe')],
    ['Paint', join(root, 'System32', 'mspaint.exe')],
    ['Keil µVision', join(disk, 'Keil_v5', 'UV4', 'UV4.exe')],
    ['Keil µVision', join(disk, 'Keil', 'UV4', 'UV4.exe')],
    [
      'Visual Studio Code',
      join(process.env.LOCALAPPDATA || homedir(), 'Programs', 'Microsoft VS Code', 'Code.exe'),
    ],
  ])
    if (existsSync(file)) paths.set(name, file)
  for (const base of [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean)) {
    for (const [name, rel] of [
      ['Visual Studio Code', 'Microsoft VS Code/Code.exe'],
      ['Notepad++', 'Notepad++/notepad++.exe'],
      ['Word', 'Microsoft Office/root/Office16/WINWORD.EXE'],
      ['Excel', 'Microsoft Office/root/Office16/EXCEL.EXE'],
      ['PowerPoint', 'Microsoft Office/root/Office16/POWERPNT.EXE'],
      ['LibreOffice', 'LibreOffice/program/soffice.exe'],
      [
        'STM32CubeProgrammer',
        'STMicroelectronics/STM32Cube/STM32CubeProgrammer/bin/STM32_Programmer_CLI.exe',
      ],
    ]) {
      const file = join(base, rel)
      if (existsSync(file)) paths.set(name, file)
    }
  }
  // The CubeIDE installer uses a versioned directory on the local system drive.
  try {
    const st = join(disk, 'ST')
    if (!lstatSync(st).isSymbolicLink()) {
      const list = readdirSync(st, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !d.isSymbolicLink() && /^STM32CubeIDE[_\d.-]*$/i.test(d.name))
        .sort((a, b) => b.name.localeCompare(a.name, undefined, { numeric: true }))
        .slice(0, 10)
      for (const item of list)
        for (const suffix of ['stm32cubeidec.exe', 'stm32cubeide.exe']) {
          const exe = join(st, item.name, 'STM32CubeIDE', suffix)
          if (existsSync(exe)) paths.set(item.name + ' ' + suffix.slice(0, -4), exe)
        }
    }
  } catch {}
  return paths
}
export function validProgram(path) {
  if (typeof path !== 'string' || !isAbsolute(path) || /^[/\\]{2}/.test(path) || /[\0-\x1f]/.test(path))
    return
  try {
    const real = realpathSync.native(path)
    if (!lstatSync(real).isFile() || (win && !/\.exe$/i.test(real))) return
    return real
  } catch {}
}
export function standardApp(name) {
  const needle = String(name).toLowerCase()
  for (const [key, exe] of knownApps())
    if ([key.toLowerCase(), basename(exe, '.exe').toLowerCase()].includes(needle)) return exe
}
const probes = new Map([
  ['node', ['--version']],
  ['python', ['--version']],
  ['python3', ['--version']],
  ['git', ['--version']],
  ['gcc', ['--version']],
  ['g++', ['--version']],
  ['clang', ['--version']],
  ['arm-none-eabi-gcc', ['--version']],
  ['dotnet', ['--list-sdks']],
  ['cmake', ['--version']],
  ['ffmpeg', ['-version']],
  ['ffprobe', ['-version']],
  ['java', ['-version']],
  ['javac', ['-version']],
  ['ninja', ['--version']],
  ['go', ['version']],
  ['rustc', ['--version']],
])
// Versions are active, explicit checks, never run by the ambient PATH scan.
export async function verifyTools(cwd, names, signal) {
  guard(
    Array.isArray(names) &&
      names.length > 0 &&
      names.length <= 12 &&
      names.every((x) => detectedTools.includes(x)),
    '请选择已支持的工具，每次最多 12 项',
  )
  const result = []
  let next = 0
  const check = async () => {
    while (next < names.length) {
      const i = next++,
        name = names[i],
        args = probes.get(name)
      signal?.throwIfAborted()
      const row = (result[i] = {
        name,
        detected: false,
        enabled: developerTools.includes(name),
        callable: null,
        checkedAt: new Date().toISOString(),
      })
      try {
        const file = locate(name, cwd)
        row.detected = true
        row.source = source(name, file)
        if (!args) {
          row.detail = '已定位，未运行版本探测'
          continue
        }
        const checkArgs = async (args) => {
          const plan = planCommand(cwd, { program: name, args })
          const { stdout, stderr } = await exec(plan.exe, plan.args, {
            windowsHide: true,
            signal,
            timeout: 9500,
            maxBuffer: 120000,
            cwd,
            env: commandEnv(),
          })
          return redactOutput((stdout || stderr).trim(), cwd)
        }
        const out = await checkArgs(args)
        row.callable = true
        row.version = out.split(/\r?\n/)[0].slice(0, 210)
        if (name === 'dotnet') {
          row.sdk = /^\d+\.\d+\.\d+\S*\s+\[.+\]\s*$/m.test(out)
          row.version = out
            .split(/\r?\n/)
            .filter(Boolean)
            .map((s) => s.split(' ')[0])
            .slice(0, 12)
            .join(', ')
          row.detail = row.sdk ? '已列出 .NET SDK' : '可启动 .NET，但未列出 SDK'
        }
        if (['gcc', 'g++', 'arm-none-eabi-gcc'].includes(name)) {
          try {
            row.target = (await checkArgs(['-dumpmachine'])).slice(0, 120)
          } catch {
            row.detail = '版本可查，目标架构未核实'
          }
        }
      } catch (e) {
        signal?.throwIfAborted()
        row.callable = false
        row.detail =
          e instanceof DeskError ? safeMessage(e) : e.killed ? '探测超时' : '程序启动或版本查询失败'
      }
    }
  }
  await Promise.all([check(), check(), check()])
  return result
}
export async function capabilities(
  cwd,
  {
    machine = false,
    mode = 'agent',
    tools = new Map(),
    trusted = false,
    locations,
    checks,
    automation = {},
  } = {},
) {
  await scanTools()
  const info = localEnvironment(cwd)
  return {
    os: info.os,
    mode,
    scope: machine ? 'computer' : 'project',
    canWrite: mode === 'agent',
    autoApprove: trusted,
    ...(machine
      ? {
          routineApprovals: automation.routine === true,
          automaticRouting: automation.routing === true,
          controlledBrowser: !!automation.browser,
          windowImage: !!automation.window,
        }
      : {}),
    locations: machine ? locations?.labels() : undefined,
    candidates: info.tools,
    allowed: info.tools.filter((x) => developerTools.includes(x)),
    selected: [...tools.keys()],
    checks,
    windows: win,
    windowSelected: tools.has('window.inspect'),
    note: '候选只代表已找到程序。版本、SDK、目标架构和运行结果需分别核实。',
  }
}
