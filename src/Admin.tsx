import { useEffect, useState } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import {
  Check,
  Clock3,
  Cloud,
  CloudOff,
  KeyRound,
  Laptop,
  MonitorSmartphone,
  Pause,
  Play,
  Plus,
  RefreshCw,
  ShieldCheck,
  Square,
  TriangleAlert,
  X,
} from 'lucide-react'
import { CopyButton, Modal, spin } from './visual'
import type { Desk } from './useDesk'
import type { Device } from './types'
import { timeAgo } from './data'
import { makeLink } from '../shared/relay.mjs'

const fmt = (v: number) =>
  new Date(v).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
function Timer({ to }: { to: number }) {
  const [t, set] = useState(Date.now())
  useEffect(() => {
    const id = setInterval(() => set(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])
  if (t >= to) return <>已过期</>
  const seconds = Math.ceil((to - t) / 1000)
  return (
    <>
      {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
    </>
  )
}
export function Admin({ d }: { d: Desk }) {
  const a = d.admin
  const [tab, setTab] = useState<'devices' | 'logs' | 'quota'>('devices')
  const [days, setDays] = useState(30)
  const [minutes, setMinutes] = useState(10)
  const [confirm, setConfirm] = useState('')
  const [expanded, expand] = useState(!!d.invite)
  useEffect(() => {
    if (d.invite) {
      expand(true)
      setTab('devices')
      const timeout = window.setTimeout(
        () => d.adminOp('refresh'),
        Math.max(50, d.invite.expires - Date.now() + 200),
      )
      return () => clearTimeout(timeout)
    }
  }, [d.invite])
  useEffect(() => {
    if (a?.devices.some((x) => x.status === 'pending')) setTab('devices')
  }, [a?.devices])
  useEffect(() => {
    if (!expanded || tab !== 'devices' || !d.invite || !a) return
    const inv = d.invite
    const expected = makeLink(a.endpoint, inv.code)
    function confirmShown() {
      if (document.visibilityState !== 'visible') return
      const label = document.querySelector('.invite .full-invite')
      const qr = document.querySelector('.invite .qr svg')
      const code = document.querySelector('.invite .code code')
      if (
        label?.textContent === expected &&
        code?.textContent === inv.code &&
        [label, qr, code].every((el) => (el?.getBoundingClientRect().height ?? 0) > 0)
      ) {
        d.adminOp('inviteShown', { expires: inv.expires })
      }
    }
    const frame = requestAnimationFrame(confirmShown)
    document.addEventListener('visibilitychange', confirmShown)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('visibilitychange', confirmShown)
    }
  }, [expanded, tab, d.invite, a?.endpoint])
  if (!a)
    return (
      <Modal title="设备管理" close={d.close}>
        <div className="modal-body">{d.reason || '正在读取主机信息…'}</div>
      </Modal>
    )
  const list = a.devices.filter(
    (x) => x.status !== 'pending' && x.status !== 'revoked' && x.status !== 'expired',
  )
  const pending = a.devices.filter((x) => x.status === 'pending')
  const live = list.filter((x) => x.online).length,
    busy = list.filter((x) => x.active || x.uploading).length
  const online = ['online', 'fixed'].includes(a.network)
  const local = a.network === 'local'
  const inv = d.invite
  const link = inv ? makeLink(a.endpoint, inv.code) : ''
  const cloud = a.endpoint.includes('#relay=')
  function row(dev: Device) {
    const ask = confirm === dev.id
    return (
      <div className="device-item" key={dev.id}>
        <div className="device-pict">
          {dev.kind === 'native' ? <Laptop /> : <MonitorSmartphone />}
          <span className={'dot ' + (dev.online ? 'on' : '')} />
        </div>
        <div className="device-name">
          <strong>{dev.name}</strong>
          <span>
            {dev.kind === 'web' ? '网页' : '连接器'} · {dev.id.slice(0, 6).toUpperCase()} ·{' '}
            {dev.uploading
              ? '正在上传'
              : dev.active
                ? dev.stopping
                  ? '正在停止'
                  : timeAgo(dev.since) + '开始'
                : dev.status === 'paused'
                  ? '已暂停'
                  : dev.online
                    ? dev.path === 'direct'
                      ? '设备直连'
                      : dev.path === 'relay'
                        ? '加密中继'
                        : '在线'
                    : timeAgo(dev.seen) + '在线'}
          </span>
          <small>
            {dev.turns} 次任务 · {dev.tokens.toLocaleString()} Tokens · {fmt(dev.until)} 到期
          </small>
        </div>
        <div className="device-controls">
          {ask ? (
            <>
              <button
                className="danger"
                onClick={() => {
                  d.adminOp('revoke', { id: dev.id })
                  setConfirm('')
                }}
              >
                确认撤销
              </button>
              <button className="icon" title="取消" onClick={() => setConfirm('')}>
                <X size={16} />
              </button>
            </>
          ) : (
            <>
              {(dev.active || dev.uploading) && (
                <button
                  className="secondary stop"
                  disabled={dev.stopping}
                  onClick={() => d.adminOp('stop', { id: dev.id })}
                >
                  <Square size={12} />
                  停止
                </button>
              )}
              <button
                className="secondary"
                onClick={() => d.adminOp(dev.status === 'paused' ? 'resume' : 'pause', { id: dev.id })}
              >
                {dev.status === 'paused' ? (
                  <>
                    <Play size={13} />
                    恢复
                  </>
                ) : (
                  <>
                    <Pause size={13} />
                    暂停
                  </>
                )}
              </button>
              <button className="secondary danger-text" onClick={() => setConfirm(dev.id)}>
                撤销
              </button>
            </>
          )}
        </div>
      </div>
    )
  }
  return (
    <Modal title="设备管理" close={d.close} wide>
      <div className="modal-body admin-body">
        <section className="host">
          <div className="host-icon">{online ? <Cloud /> : <CloudOff />}</div>
          <div>
            <strong>
              {a.network === 'starting'
                ? '正在连接外网'
                : a.network === 'failed'
                  ? '外网连接异常'
                  : local
                    ? '仅本机可用'
                    : cloud
                      ? '加密中继在线'
                      : 'HTTPS 入口在线'}
            </strong>
            <p>
              {a.problem ||
                (!a.plan
                  ? '正在读取 Codex…'
                  : a.plan.toUpperCase() +
                    ' · ' +
                    (online
                      ? a.standby
                        ? '低占用待机，配对时自动唤醒'
                        : '仅允许本人已配对的设备'
                      : cloud
                        ? '正在自动重连，已有直连可继续使用'
                        : '打开外网入口后可跨网络配对'))}
            </p>
          </div>
          <div className="stretch" />
          {cloud && !online && (
            <button className="secondary" onClick={() => d.adminOp('tunnel', { enable: false })}>
              关闭外网
            </button>
          )}
          {a.network !== 'fixed' && (
            <button
              className="secondary"
              disabled={a.network === 'starting'}
              onClick={() => d.adminOp('tunnel', { enable: !online })}
            >
              {a.network === 'starting' ? spin : online ? '关闭外网' : cloud ? '立即重试' : '开启外网'}
            </button>
          )}
        </section>
        {a.problem && (
          <div className="warning">
            <TriangleAlert /> {a.problem}
            <button onClick={() => d.adminOp('refresh')}>重新检测</button>
          </div>
        )}
        <nav className="tabs">
          <button className={tab === 'devices' ? 'active' : ''} onClick={() => setTab('devices')}>
            我的设备{!!pending.length && <b className="count">{pending.length}</b>}
          </button>
          <button className={tab === 'quota' ? 'active' : ''} onClick={() => setTab('quota')}>
            订阅用量
          </button>
          <button className={tab === 'logs' ? 'active' : ''} onClick={() => setTab('logs')}>
            安全记录
          </button>
        </nav>
        {tab === 'devices' ? (
          <>
            <div className="toolbar-admin">
              <div>
                <strong>{live} 台在线</strong>
                <span> · {busy} 个任务运行中</span>
              </div>
              <div className="stretch" />
              {!!busy && (
                <button className="secondary danger-text" onClick={() => d.adminOp('stopAll')}>
                  全部停止
                </button>
              )}
              <button className="primary compact" disabled={!a.plan} onClick={() => expand(!expanded)}>
                {expanded ? <X size={16} /> : <Plus size={16} />}
                {expanded ? '收起' : '配对设备'}
              </button>
            </div>
            {pending.map((dev) => (
              <div className="pair-request" key={dev.id}>
                <div>
                  <strong>{dev.name} 申请配对</strong>
                  <p>请与自己的设备核对这 6 位数字。只确认本人发起的请求。</p>
                </div>
                <strong className="digits">{dev.check}</strong>
                <div className="row">
                  <button className="secondary" onClick={() => d.adminOp('reject', { id: dev.id })}>
                    拒绝
                  </button>
                  <button
                    className="primary"
                    onClick={() => {
                      d.adminOp('approve', { id: dev.id, check: dev.check })
                      expand(false)
                    }}
                  >
                    <Check size={15} />
                    确认是我的设备
                  </button>
                </div>
              </div>
            ))}
            {expanded && (
              <div className="issue">
                {!online && (
                  <div className="warning">
                    {cloud
                      ? '正在恢复中继连接。请等状态变为在线后再配对，无需重新生成未过期的邀请。'
                      : '当前链接只能在本机测试，请先开启外网再连接其他设备。'}
                  </div>
                )}
                {!inv ? (
                  <>
                    <div className="row">
                      <KeyRound size={17} />
                      <strong>一次性授权码</strong>
                    </div>
                    <p className="hint">
                      仅限本人使用。新码生成后，旧码立即作废。设备申请后仍需你确认。
                    </p>
                    <div className="row spaced">
                      <label>
                        邀请有效期{' '}
                        <select
                          aria-label="邀请有效期"
                          value={minutes}
                          onChange={(e) => setMinutes(Number(e.target.value))}
                        >
                          {[10, 30, 60].map((n) => (
                            <option key={n} value={n}>
                              {n} 分钟
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        配对有效期{' '}
                        <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
                          {[1, 7, 30, 90].map((i) => (
                            <option key={i} value={i}>
                              {i} 天
                            </option>
                          ))}
                        </select>
                      </label>
                      <button
                        className="primary compact"
                        onClick={() => d.adminOp('newCode', { days, minutes })}
                      >
                        生成授权码
                      </button>
                    </div>
                  </>
                ) : (
                  <div className="invite">
                    <div className="qr">
                      <QRCodeSVG
                        value={link}
                        size={182}
                        level="M"
                        marginSize={4}
                        title="仅供本人设备配对"
                      />
                    </div>
                    <div className="invite-copy">
                      <strong>用另一台设备扫码，或复制邀请链接</strong>
                      <div className="code">
                        <code>{inv.code}</code>
                        <CopyButton text={inv.code} />
                      </div>
                      <div className="row">
                        <Clock3 size={14} />
                        <Timer to={inv.expires} /> · 授权 {inv.days} 天
                      </div>
                      <output className="full-invite" aria-label="完整邀请链接" tabIndex={0}>
                        {link}
                      </output>
                      <p className="hint">
                        需要本机终端或 Git
                        时，请将完整链接粘贴到那台电脑的「本机连接器」。每个邀请只能申请一次。
                      </p>
                      <div className="row wrap">
                        <CopyButton text={link} label="复制邀请链接" />
                        <button className="text-button" onClick={() => d.adminOp('cancelCode')}>
                          立即作废
                        </button>
                      </div>
                      <details>
                        <summary>单独复制主机地址</summary>
                        <div className="pair-link">
                          <input value={a.endpoint} readOnly onFocus={(e) => e.target.select()} />
                          <CopyButton text={a.endpoint} />
                        </div>
                      </details>
                    </div>
                  </div>
                )}
              </div>
            )}
            {list.length ? (
              list.map(row)
            ) : !expanded && !pending.length ? (
              <button className="empty-admin" onClick={() => expand(true)}>
                <MonitorSmartphone size={32} />
                <strong>连接你的第一台设备</strong>
                <span>在这台主机上生成邀请，再用自己的手机或电脑打开。</span>
              </button>
            ) : null}
            <p className="hint privacy">
              <ShieldCheck size={16} />
              仅管理本工作台。暂停会中断运行中的任务，恢复后可以重连。撤销后需要重新配对。已产生的模型用量仍会计入订阅。
            </p>
          </>
        ) : tab === 'quota' ? (
          <div className="quotas">
            <div className="row spaced">
              <strong>官方用量窗口</strong>
              <button className="text-button" onClick={() => d.adminOp('refresh')}>
                <RefreshCw size={14} />
                刷新
              </button>
            </div>
            {a.limits.length ? (
              a.limits.map((w, i) => (
                <section key={i} className="limit">
                  <div className="row spaced">
                    <span>
                      {w.mins >= 1440
                        ? w.mins / 1440 + ' 天'
                        : w.mins
                          ? w.mins / 60 + ' 小时'
                          : '订阅额度'}
                    </span>
                    <strong>已用 {w.used}%</strong>
                  </div>
                  <progress max={100} value={w.used} />
                  <small>{w.reset ? '预计 ' + fmt(w.reset * 1000) + ' 重置' : '重置时间暂不可用'}</small>
                </section>
              ))
            ) : (
              <p className="hint">当前 Codex 未返回额度窗口。请查看官方客户端中的用量。</p>
            )}
            <p className="hint">
              显示当前账号的订阅窗口，包含官方客户端等其他来源。设备列表中的 Tokens
              由主机根据官方模型事件累计，包含正在运行的任务。未回报的消耗可能漏计，不能换算为订阅余额。
            </p>
          </div>
        ) : (
          <>
            <div className="log-list">
              {a.audit.map((v, i) => (
                <div className="row" key={i}>
                  <span>{fmt(v.time)}</span>
                  <strong>{v.action}</strong>
                  <span>
                    {a.devices.find((x) => x.id === v.device)?.name || v.device.slice(0, 6) || '主机'}
                  </span>
                </div>
              ))}
              {!a.audit.length && <div className="subtle-empty">还没有安全记录</div>}
            </div>
            <p className="hint">
              仅展示最近 30 条管理事件。这里不记录提示词、项目路径、附件或模型回复。
            </p>
          </>
        )}
      </div>
      {d.toast && <div className="inline-toast">{d.toast}</div>}
    </Modal>
  )
}
