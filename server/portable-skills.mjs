// The host inserts reviewed Markdown into explicitly selected tasks. A client
// receives names, descriptions and opaque content IDs, never local bindings.
// No project-provided skills, script directories, plugin secrets or paths.
import { localSkills, selectedGuidance } from './workspace.mjs'
import { guard, sha } from './security.mjs'

import { guidanceText, sensitive } from './skill-text.mjs'
export { guidanceText }
const settingsKey = 'portable-skills-v1'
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
