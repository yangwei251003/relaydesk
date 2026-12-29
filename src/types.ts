export type Mode = 'agent' | 'plan' | 'ask' | 'review'
export type Role = 'owner' | 'client' | 'web'
export type Status = 'idle' | 'connecting' | 'pending' | 'connected' | 'offline'
export type Model = {
  id: string
  label: string
  efforts: string[]
  effort: string
  default: boolean
  images: boolean
  imageGeneration?: boolean
}
export type Device = {
  id: string
  name: string
  kind: 'web' | 'native'
  status: string
  online: boolean
  active: boolean
  windows?: number
  recovering?: boolean
  running?: number
  stopping: boolean
  since: number
  created: number
  seen: number
  until: number
  tokens: number
  turns: number
  check: string
  path?: string
  liveTokens?: number
  uploading?: boolean
}
export type AdminInfo = {
  devices: Device[]
  audit: { time: number; action: string; device: string }[]
  limits: { used: number; mins: number; reset: number }[]
  codeExpiry: number
  plan: string
  problem: string
  endpoint: string
  network: string
  standby?: boolean
}
export type Extension = {
  id: string
  name: string
  description: string
  kind: 'skill' | 'plugin'
  enabled: boolean
  instruction?: string
  local?: boolean
  portable?: boolean
}
export type DataFile = {
  name: string
  kind: 'image' | 'text'
  data: string
  size: number
  source?: File
  id?: string
}
export type GitStatus = {
  repo: boolean
  branch: string
  hidden?: number
  changes: { path: string; state: string; isDir: boolean }[]
}
export type TreeEntry = { dir: boolean; name: string }
export type Project = {
  id: string
  name: string
  kind: 'disk' | 'private' | 'native'
  path?: string
  memory?: string
  memoryUpdated?: number
  recall?: boolean
  folder?: FileSystemDirectoryHandle
}
export type Change = { path: string; diff: string; folder?: boolean }
export type Message = {
  generated?: import('./generated').Generated
  steer?: boolean
  role: 'user' | 'assistant' | 'activity' | 'event'
  text: string
  item?: string
  files?: { name: string; kind: string; id?: string }[]
  changes?: Change[]
  outputs?: string[]
  command?: string
  logId?: string
  cwd?: string
  undo?: { path: string; id: string }
  output?: string
  code?: number
  steps?: { step: string; status: string }[]
  at?: number
}
export type Chat = {
  id: string
  title: string
  project: string
  created: number
  updated: number
  mode: Mode
  messages: Message[]
  pinned?: boolean
  archived?: boolean
  unconfirmed?: boolean
  usage?: number
}
export type Approval = {
  id: string
  kind: string
  command?: string
  reason?: string
  cwd?: string
  network?: string
  server?: string
  questions?: {
    id: string
    header?: string
    question: string
    required?: boolean
    type?: string
    help?: string
    options?: { label: string; description: string }[]
  }[]
  proposal?: Proposal
}
export type Proposal = { path: string; folder: boolean; previous: string | null; next: string }
export type Entry = { name: string; url: string; code: string }
export type WindowChoice = { id: string; program: string; title: string; expires: number }
export type Invite = { expires: number; days: number; code: string }
export type Dialog =
  | ''
  | 'connect'
  | 'admin'
  | 'extensions'
  | 'windows'
  | 'computer'
  | 'commandLog'
  | 'project'
  | 'settings'
  | 'search'
  | 'device'
  | 'confirm'
  | 'new'
  | 'shortcuts'
  | 'preview'
  | 'rename'
  | 'download'
  | 'memory'
  | 'attachment'
export type Wire = Record<string, any>
export type Preferences = {
  followup?: 'queue' | 'steer'
  sendShortcut?: 'enter' | 'modifier'
  theme: 'light' | 'dark' | 'system'
  model: string
  effort: string
  save: boolean
  attachments: boolean
  collapsed: boolean
  mode: Mode
}
