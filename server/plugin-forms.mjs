// Only a small, explicit subset of local MCP forms is supported. Never open a
// verification URL automatically or collect login challenges in the workspace.
import { guard } from './security.mjs'
const sensitive =
  /(?:password|private.?key|passcode|secret|api.?key|credential|access.?token|auth.?token|one.?time.?code|验证码|私钥|密钥|口令|密码)/i
const allowed = ['string', 'integer', 'number', 'boolean']
export function localForm(p) {
  if (
    p.mode !== 'form' ||
    !p.serverName ||
    typeof p.message !== 'string' ||
    p.message.length > 2600 ||
    sensitive.test(p.message)
  )
    return null
  const schema = p.requestedSchema
  if (
    schema?.type !== 'object' ||
    !schema.properties ||
    typeof schema.properties !== 'object' ||
    Array.isArray(schema.properties)
  )
    return null
  const fields = Object.entries(schema.properties)
  if (fields.length > 8 || !Array.isArray(schema.required || [])) return null
  const questions = []
  for (const [id, item] of fields) {
    if (
      !/^[a-zA-Z0-9_][\w.-]{0,79}$/.test(id) ||
      Object.hasOwn(Object.prototype, id) ||
      !allowed.includes(item?.type)
    )
      return null
    if (
      sensitive.test([id, item.title, item.description].join(' ')) ||
      item.format ||
      item.oneOf ||
      item.anyOf
    )
      return null
    if (
      item.enum &&
      (!Array.isArray(item.enum) ||
        item.enum.length > 12 ||
        item.enum.some((x) => typeof x !== 'string' || x.length > 160))
    )
      return null
    if (
      (item.title && typeof item.title !== 'string') ||
      (item.description && typeof item.description !== 'string')
    )
      return null
    const options = item.type === 'boolean' ? ['true', 'false'] : item.enum
    const required = schema.required?.includes(id) || false
    questions.push({
      id,
      question: (item.title || id).slice(0, 140) + (required ? ' *' : ''),
      help: (item.description || '').slice(0, 300),
      type: item.type,
      required,
      options: options?.map((label) => ({ label, description: label })),
    })
  }
  if (schema.required?.some((x) => !Object.hasOwn(schema.properties, x))) return null
  return { server: p.serverName, reason: p.message, questions }
}
export const declineForm = () => ({ action: 'decline', content: null, _meta: null })
export function localAnswer(form, msg) {
  if (msg.ok !== true) return declineForm()
  const content = Object.create(null)
  for (const [id, field] of Object.entries(form.properties)) {
    const text = msg.answers?.[id]?.answers?.[0]
    if (!text && !(form.required || []).includes(id)) continue
    guard(typeof text === 'string' && text.length > 0 && text.length <= 2048, '请填写插件所需字段')
    guard(!field.enum || field.enum.includes(text), '选项无效')
    if (field.type === 'boolean') {
      guard(text === 'true' || text === 'false', '请输入布尔值')
      content[id] = text === 'true'
    } else if (field.type === 'string') {
      guard(
        text.length >= (field.minLength ?? 0) && text.length <= (field.maxLength ?? 2048),
        '超出插件长度要求',
      )
      content[id] = text
    } else {
      const value = Number(text)
      guard(
        text.trim() &&
          Number.isFinite(value) &&
          (field.type !== 'integer' || Number.isSafeInteger(value)) &&
          value >= (field.minimum ?? -Infinity) &&
          value <= (field.maximum ?? Infinity),
        '数字不符合插件要求',
      )
      content[id] = value
    }
  }
  return { action: 'accept', content, _meta: null }
}
