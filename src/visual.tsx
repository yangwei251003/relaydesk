import { useEffect, useRef, type ReactNode } from 'react'
import {
  X,
  Check,
  Copy,
  LoaderCircle,
  SquareTerminal,
  Folder,
  FileCode2,
  Braces,
  FileText,
  FileImage,
  File,
} from 'lucide-react'
import { useState } from 'react'
export function Logo({ size = 24 }: { size?: number }) {
  return (
    <svg className="logo" width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden>
      <path
        d="M15.3 2.2a1.6 1.6 0 0 1 1.5 0L29 9.1a1.4 1.4 0 0 1 0 2.5l-5.2 3L16 10l-7.9 4.6-5.2-3a1.4 1.4 0 0 1 0-2.5L15.3 2.2Z"
        fill="currentColor"
      />
      <path
        d="m2.8 15.4 5.4 3.1 7.8 4.6 7.8-4.6 5.4-3.1v6.4c0 .6-.3 1.1-.8 1.4l-11.6 6.6c-.5.3-1.1.3-1.6 0L3.6 23.2a1.6 1.6 0 0 1-.8-1.4Z"
        fill="currentColor"
      />
      <path fill="#3675f6" d="m16 13.2 5.7 3.3-5.7 3.3-5.7-3.3z" />
    </svg>
  )
}
export function Hero() {
  return (
    <svg className="hero" viewBox="0 0 172 99" fill="none" aria-hidden>
      <defs>
        <pattern id="dots" width="10" height="10" patternUnits="userSpaceOnUse">
          <circle cx="2" cy="2" r=".9" fill="currentColor" opacity=".23" />
        </pattern>
        <radialGradient id="fade">
          <stop offset=".3" stopColor="#fff" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </radialGradient>
        <mask id="fader">
          <rect width="172" height="99" fill="url(#fade)" />
        </mask>
      </defs>
      <rect width="172" height="99" fill="url(#dots)" mask="url(#fader)" />
      <g strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.75">
        <path d="m40 68 45 19 48-20-45-20z" fill="#628ff9" opacity=".14" />
        <g stroke="currentColor" fill="var(--paper)">
          <path d="M46 49v18l29 14 32-15V48L80 36z" />
          <path d="M46 49l29 14 32-15M75 63v18" />
          <path d="M64 58V23l44-12 13 7v37L78 68l-14-7z" fill="var(--soft)" />
          <path d="m64 23 14 7 43-12M78 30v38" />
          <path d="M78 30 121 18v37L78 68z" fill="var(--paper)" />
          <path d="m84 35 31-9v23l-31 9Z" fill="#3d73f1" stroke="#2353c9" />
          <path d="m90 40 4.4 2.6-4.4 5M98 46.2l6-1.8" stroke="#fff" strokeWidth="2.2" />
          <path d="m67 30 6 3m-6 1 6 3m-6 1 6 3M107 56l6-2" />
          <path d="m52 53 12 6 11-6v8l-11 6-12-6Z" fill="var(--paper)" />
          <path d="m52 53 12-6 11 6-11 6z" fill="var(--soft)" />
          <path d="M64 59v8" />
          <path d="m87 73 32-13 13 7v4l-32 13-13-7z" fill="var(--paper)" />
          <path d="m87 73 13 7 32-13m-32 13v4m-5-11 24-10m-21 12 24-10m-18 10 16-7" />
        </g>
        <path d="M43 29h8m-4-4v8m82 6h6m-3-3v6m-2-30v-5m5 10 5-2M40 62h-6" stroke="#4278ee" />
      </g>
    </svg>
  )
}
export function Modal({
  title,
  children,
  close,
  wide = false,
  small = false,
}: {
  title: string
  children: ReactNode
  close: () => void
  wide?: boolean
  small?: boolean
}) {
  const r = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = r.current!
    d.showModal()
    return () => d.close()
  }, [])
  return (
    <dialog
      ref={r}
      className={wide ? 'wide' : small ? 'small' : ''}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onMouseDown={(e) => {
        if (e.target === r.current) {
          const b = r.current.getBoundingClientRect()
          if (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom)
            close()
        }
      }}
    >
      <header className="modal-head">
        <h2>{title}</h2>
        <button className="icon" aria-label="关闭" onClick={close}>
          <X size={18} />
        </button>
      </header>
      {children}
    </dialog>
  )
}
export function CopyButton({ text, label }: { text: string; label?: string }) {
  const [ok, set] = useState(false)
  const [err, fail] = useState(false)
  return (
    <button
      type="button"
      className={label ? 'secondary' : 'icon'}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text)
          set(true)
          fail(false)
          setTimeout(() => set(false), 1500)
        } catch {
          fail(true)
        }
      }}
      title="复制"
      aria-label={label || '复制'}
    >
      {ok ? <Check size={15} /> : <Copy size={15} />}
      {err ? '请手动复制' : ok && label ? '已复制' : label}
    </button>
  )
}
export const spin = <LoaderCircle className="spin" size={16} />
export function FileIcon({ name, dir }: { name: string; dir?: boolean }) {
  const I = dir
    ? Folder
    : /\.(?:css|js|py|jsx|tsx|mjs|vue|html|ts|java|go|rs|c|cpp)$/i.test(name)
      ? FileCode2
      : /\.json$/i.test(name)
        ? Braces
        : /\.(png|jpg|webp|svg|jpeg)$/i.test(name)
          ? FileImage
          : /\.(sh|ps1|bat|cmd)$/i.test(name)
            ? SquareTerminal
            : /\.(md|txt|pdf)$/i.test(name)
              ? FileText
              : File
  return <I size={16} strokeWidth={1.6} />
}
