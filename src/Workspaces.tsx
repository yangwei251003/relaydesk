import { useEffect, useRef, useState } from 'react'
import { Plus, X, MessageSquare, CircleAlert } from 'lucide-react'
import { App } from './App'
import { spin } from './visual'
import type { Chat, Project } from './types'

type Tab = {
  key: number
  initial?: { chat?: Chat; project?: Project }
  chat?: string
  label?: string
  busy?: boolean
  pending?: boolean
  waiting?: number
  dirty?: boolean
}
export type Pane = {
  tab: Tab
  visible: boolean
  jump: (chat: string) => boolean
  create: (chat?: Chat, project?: Project) => boolean
  update: (fields: Partial<Tab>) => void
  close: () => void
}

// Each pane owns a separately authenticated channel. The hooks stay mounted
// when the user switches away, so tool responses never follow the active tab.
export function Workspaces() {
  const id = useRef(1)
  const [tabs, set] = useState<Tab[]>([{ key: 1 }])
  const [active, show] = useState(1)
  const [notice, warn] = useState('')
  const [toClose, confirmClose] = useState(0)
  function create(chat?: Chat, project?: Project) {
    if (tabs.length >= 8) {
      warn('请先关闭闲置的对话标签')
      return false
    }
    const tab = { key: ++id.current, initial: { chat, project } }
    set((old) => [...old, tab])
    show(tab.key)
    return true
  }
  function jump(chat: string) {
    const tab = tabs.find((t) => t.chat === chat)
    if (!tab) return false
    show(tab.key)
    return true
  }
  function close(key: number, confirmed = false) {
    const tab = tabs.find((t) => t.key === key)
    if (!tab || tabs.length < 2) return
    if (tab.busy) {
      show(key)
      warn('请先停止这个对话的任务')
      return
    }
    if (!confirmed && (tab.waiting || tab.dirty)) {
      confirmClose(key)
      return
    }
    const remaining = tabs.filter((t) => t.key !== key)
    set(remaining)
    if (key === active) show(remaining.at(-1)!.key)
    confirmClose(0)
  }
  useEffect(() => {
    const current = tabs.find((t) => t.key === active)
    const needs = tabs.filter((t) => t.pending).length
    document.title =
      (needs ? '(' + needs + ' 待处理) ' : '') + (current?.label || '工作台') + ' · Relaydesk'
  }, [tabs, active])
  useEffect(() => {
    if (!notice) return
    const t = window.setTimeout(() => warn(''), 3000)
    return () => clearTimeout(t)
  }, [notice])
  const many = tabs.length > 1
  return (
    <>
      {many && (
        <div className="thread-tabs" role="navigation" aria-label="打开的对话">
          {tabs.map((t) => (
            <div className={t.key === active ? 'tab-current' : ''} key={t.key}>
              <button
                aria-pressed={t.key === active}
                title={t.label || '新对话'}
                onClick={() => show(t.key)}
              >
                {t.pending ? (
                  <CircleAlert size={14} className="needs-action" />
                ) : t.busy ? (
                  spin
                ) : (
                  <MessageSquare size={14} />
                )}
                <span>{t.label || '新对话'}</span>
                {!!t.waiting && <small>{t.waiting}</small>}
              </button>
              <button aria-label={'关闭标签 ' + (t.label || '新对话')} onClick={() => close(t.key)}>
                <X size={13} />
              </button>
            </div>
          ))}
          <button
            className="icon"
            title="新建对话标签"
            aria-label="新建对话标签"
            onClick={() => create()}
          >
            <Plus size={16} />
          </button>
        </div>
      )}
      {!!toClose && (
        <div className="tab-alert">
          关闭将丢弃未发送内容 <button onClick={() => confirmClose(0)}>保留</button>
          <button onClick={() => close(toClose, true)}>确认关闭</button>
        </div>
      )}
      {notice && (
        <div role="status" className="tab-alert">
          {notice}
        </div>
      )}
      {tabs.map((tab) => (
        <App
          key={tab.key}
          pane={{
            tab,
            visible: active === tab.key,
            create,
            jump,
            close: () => close(tab.key),
            update: (fields) =>
              set((old) => old.map((t) => (t.key === tab.key ? { ...t, ...fields } : t))),
          }}
        />
      ))}
    </>
  )
}
