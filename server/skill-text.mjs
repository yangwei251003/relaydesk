import { guard } from './guards.mjs'
export const sensitive =
  /(?:[a-z]:[\\/]|~[\\/]|\/(?:home|Users|etc|var|mnt|tmp)\/|(?:scripts|references|assets|node_modules)[\\/]|authorization|secret|password|sk-[\w-]{7,}|gh[pousr]_|sb_secret_|bearer |(?:api|access)[\s_-]?(?:key|token)|(?:token|[_-]key)\s*[:=]|private key|\.env\b|\.codex\b|\.agents\b|mcp__|plugin:\/\/|[\w.+-]+@[\w.-]+\.[a-z]{2}|\.exe|\.ps1|\.bat|\.sh\b|curl |npx |pip install|rm -rf|chmod|\$HOME|\$env:|[\u0000-\u0008\u000b\u000c\u000e-\u001f\u202a-\u202e\u2066-\u2069]|https?:\/\/|data:.*?base64|[A-Za-z0-9+/]{80,}|密钥|口令|密码)/i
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
