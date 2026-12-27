// The host inserts reviewed Markdown into explicitly selected tasks. A client
// receives names, descriptions and opaque content IDs, never local bindings.
// No project-provided skills, script directories, plugin secrets or paths.
import { localSkills, selectedGuidance } from './workspace.mjs'
import { guard, sha } from './security.mjs'

const sensitive =
  /(?:[a-z]:[\\/]|~[\\/]|\/(?:home|Users|etc|var|mnt|tmp)\/|(?:scripts|references|assets|node_modules)[\\/]|authorization|secret|password|sk-[\w-]{7,}|gh[pousr]_|sb_secret_|bearer |(?:api|access)[\s_-]?(?:key|token)|(?:token|[_-]key)\s*[:=]|private key|\.env\b|\.codex\b|\.agents\b|mcp__|plugin:\/\/|[\w.+-]+@[\w.-]+\.[a-z]{2}|\.exe|\.ps1|\.bat|\.sh\b|curl |npx |pip install|rm -rf|chmod|\$HOME|\$env:|[\u0000-\u0008\u000b\u000c\u000e-\u001f\u202a-\u202e\u2066-\u2069]|https?:\/\/|data:.*?base64|[A-Za-z0-9+/]{80,}|密钥|口令|密码)/i
const settingsKey = 'portable-skills-v1'
export function guidanceText(raw) {
  const clean = raw
    .replace(/\r\n/g, '\n')
    .split(/^##\s+(?:references|related skills|resources|further reading)\b/im)[0]
    .trim()
  guard(
    clean.length >= 50 && clean.length <= 16000 && !sensitive.test(clean),
    '仅支持不含凭据、外部链接和本机路径的独立技能文本',
  )
  return clean
}
export class PortableSkills {
  choices = new Map()
  enabled = new Set()
  constructor(db, discover = localSkills) {
    this.db = db
    this.discover = discover
    try {
      const stored = JSON.parse(db.get(settingsKey) || '[]')
      if (Array.isArray(stored))
        this.enabled = new Set(
          stored.filter((x) => typeof x === 'string' && /^portable-[a-f0-9]{32}$/.test(x)).slice(0, 16),
        )
    } catch {}
    if (this.enabled.size) this.scan()
  }
  scan() {
    const { entries, bindings } = this.discover()
    this.choices.clear()
    for (const entry of entries) {
      if (!entry.enabled || !bindings.has(entry.id)) continue
      try {
        const name = entry.name.replace(/^["']|["']$/g, '')
        guard(/^[\p{L}\p{N} _.-]{1,70}$/u.test(name) && !sensitive.test(name))
        const body = guidanceText(selectedGuidance([entry.id], bindings))
        const id = 'portable-' + sha(name + '\n' + body).slice(0, 32)
        const summary = body.match(/^description:\s*(?:[>|][-+]?\s*)?([^\n]+)/m)?.[1]?.trim()
        const description = (summary && summary.length > 3 ? summary : '主机选定的技能指引').slice(
          0,
          140,
        )
        this.choices.set(id, { id, name, description, binding: bindings.get(entry.id) })
      } catch {
        /* Unsupported or changing skills are left out. */
      }
    }
    return this.list(true)
  }
  list(owner = false) {
    return [...this.choices.values()]
      .filter((x) => owner || this.enabled.has(x.id))
      .map(({ id, name, description }) => ({
        id,
        name,
        description,
        kind: 'skill',
        portable: true,
        enabled: this.enabled.has(id),
      }))
  }
  read(id) {
    const c = this.choices.get(id)
    guard(c, '技能已更新，请在主机重新选择')
    const raw = selectedGuidance([id], new Map([[id, c.binding]]))
    const text = guidanceText(raw)
    guard(id === 'portable-' + sha(c.name + '\n' + text).slice(0, 32), '技能已变更，请核实后再启用')
    return text
  }
  select(id, enable) {
    guard(this.choices.has(id) && typeof enable === 'boolean', '技能选择无效')
    const next = new Set([...this.enabled].filter((v) => this.choices.has(v)))
    if (enable) {
      this.read(id)
      next.add(id)
      guard(next.size <= 16, '最多启用 16 个主机技能')
    } else next.delete(id)
    this.db.set(settingsKey, JSON.stringify([...next]))
    this.enabled = next
    this.db.record(enable ? '启用副机技能' : '停用副机技能')
  }
  apply(task) {
    const ids = task?.portable
    if (ids === undefined) return task
    guard(
      Array.isArray(ids) && ids.length <= 6 && new Set(ids).size === ids.length,
      '一次最多选择 6 个不同的主机技能',
    )
    if (!ids.length) return task
    const items = ids.map((id) => {
      guard(this.enabled.has(id), '所选主机技能已停用，请重新选择')
      return this.read(id)
    })
    guard(!task.skill || typeof task.skill === 'string')
    const skill = [task.skill, ...items].filter(Boolean).join('\n\n')
    guard(skill.length <= 48000, '技能文本过长，请减少选择')
    return { ...task, skill }
  }
}
