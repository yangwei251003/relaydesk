import { useEffect, useState } from 'react'
import { Download, FolderOpen, ImagePlus, Maximize2 } from 'lucide-react'
import { generatedFile, type Generated } from './generated'
import { Modal, spin } from './visual'
import { download } from './data'
import type { Desk } from './useDesk'
import './generated.css'

export function GeneratedImage({ d, img }: { d: Desk; img: Generated }) {
  const [source, setSource] = useState<{ file: File; url: string }>()
  const [missing, setMissing] = useState(false)
  const [view, setView] = useState(false)
  const [saving, setSaving] = useState(false)
  const [stored, setStored] = useState(img.path)
  useEffect(() => {
    let url = '',
      live = true
    generatedFile(img.id)
      .then((file) => {
        if (live && file.type === 'image/png') {
          url = URL.createObjectURL(file)
          setSource({ file, url })
        } else if (live) setMissing(true)
      })
      .catch(() => {
        if (live) setMissing(true)
      })
    return () => {
      live = false
      if (url) URL.revokeObjectURL(url)
    }
  }, [img.id])
  async function save() {
    if (saving) return
    setSaving(true)
    try {
      await d.saveGenerated(img)
      setStored(img.name)
      d.notify('已保存到本机项目 · ' + img.name)
    } catch (e) {
      d.notify(e instanceof Error ? e.message : '保存未完成')
    } finally {
      setSaving(false)
    }
  }
  const canOpen = d.project && d.chat?.project === d.project.id && stored
  const actions = (
    <div className="image-actions">
      {source && (
        <>
          <button onClick={() => download(source.file, img.name)}>
            <Download size={15} />
            下载原图
          </button>
          {d.project && !canOpen && (
            <button disabled={saving} onClick={save}>
              {saving ? spin : <FolderOpen size={15} />}保存到项目
            </button>
          )}
          <button
            onClick={() => {
              setView(false)
              void d.editGenerated(img.id)
            }}
          >
            <ImagePlus size={15} />
            继续编辑
          </button>
        </>
      )}
      {canOpen && d.native && (
        <>
          <button onClick={() => d.openItem(img.name, 'open')}>打开图片</button>
          <button onClick={() => d.openItem(img.name, 'reveal')}>打开所在文件夹</button>
        </>
      )}
      {canOpen && !d.native && (
        <button
          onClick={() => {
            setView(false)
            void d.showFile(img.name)
          }}
        >
          查看项目文件
        </button>
      )}
    </div>
  )
  return (
    <figure className="generated">
      {source ? (
        <button className="image-preview" aria-label="查看 ImageGen 原图" onClick={() => setView(true)}>
          <img
            width={img.width}
            height={img.height}
            loading="lazy"
            alt={'ImageGen 生成的图片 ' + img.name}
            src={source.url}
          />
          <Maximize2 size={18} />
        </button>
      ) : (
        <p>{missing ? '这台设备未保留原图，请检查已下载或保存的文件。' : spin}</p>
      )}
      <figcaption>
        ImageGen · {img.width} × {img.height} · PNG · {(img.size / 1048576).toFixed(2)} MB
      </figcaption>
      {canOpen && <small>已保存到本机项目 · {img.name}</small>}
      {img.temporary && source && !stored && <small>原图仅暂存在当前窗口，建议立即下载。</small>}
      {actions}
      {view && source && (
        <Modal title="ImageGen 原图" wide close={() => setView(false)}>
          <div className="image-view">
            <img alt={img.name} src={source.url} />
            {actions}
          </div>
        </Modal>
      )}
    </figure>
  )
}
