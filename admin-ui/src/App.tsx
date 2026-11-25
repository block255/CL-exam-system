/**
 * 管理端页面外壳：顶栏 + 按场次状态选屏 + 页内确认框。
 *
 * 状态全在壳里（主进程），这里只**渲染快照 + 发动作**——不做第二份真相。
 */
import { useCallback, useEffect, useState } from 'react'
import { UpdateDialog, type UpdateBridge } from '@hust-exam/exam-ui'
import { bridge, isShell, type ActionResult, type Bridge, type Snapshot } from './bridge'
import MonitorPage from './MonitorPage'
import SessionPage from './SessionPage'

/** 状态点四色（管理端界面 §1）：灰未就绪 / 蓝已发布 / 绿已开考 / 黄已结束 */
const STATUS: Record<string, { text: string; tone: string }> = {
  idle: { text: '未就绪', tone: 'idle' },
  ready: { text: '已发布', tone: 'ready' },
  running: { text: '已开考', tone: 'running' },
  ended: { text: '已结束', tone: 'ended' },
}

/**
 * 壳注入的检查更新通道（`admin-shell/src/preload.ts` 的 `update` 块）。
 *
 * `bridge.ts` 的 `Bridge` 只声明页面用得到的那些动作，没写这一项；这里按壳**实际**注入的
 * 形状取，壳没给就是 undefined，顶栏不显示入口（不去改公共的桥声明）。
 */
type UpdatePart = { update?: UpdateBridge }

export default function App(): React.ReactElement {
  const [snap, setSnap] = useState<Snapshot | null>(null)
  const [busy, setBusy] = useState(false)
  const [toast, setToast] = useState<{ kind: 'error' | 'info'; text: string } | null>(null)
  const [about, setAbout] = useState(false)
  /** 检查更新对话框开着（顶栏那个入口打开的）*/
  const [updateOpen, setUpdateOpen] = useState(false)
  /** 本机网卡 IP 列表（顶栏按钮点开）*/
  const [netOpen, setNetOpen] = useState(false)
  /** 页内确认框。**绝不用 window.confirm**——壳里窗口不在前台时它会被吞掉（踩过）*/
  const [confirmAsk, setConfirmAsk] = useState<{ text: string; ok: () => void } | null>(null)

  const refresh = useCallback(async () => {
    if (bridge === undefined) return
    setSnap(await bridge.refresh())
  }, [])

  // 快照**要跟着走**：壳只在动作后刷新一次，于是"到点自动开考/自动结束"这种
  // 按时间发生的转移永远传不到页面——状态还停在上一态，剩余时间却已经 0:00。
  // 页面靠这一层轮询活着；表单的本地编辑由 SessionPage 里那几个 `applied*` ref 保护。
  useEffect(() => {
    void refresh()
    const timer = window.setInterval(() => void refresh(), 3000)
    return () => window.clearInterval(timer)
  }, [refresh])

  /**
   * 统一动作包装：失败就把原因弹出来，成功就清掉旧提示。
   *
   * **取消不是错误**：老师按「取消」/关掉选择框，什么都不该发生——
   * 不弹红字、不改变已有选择。所以带 `cancelled` 的结果直接静默返回。
   */
  const act = useCallback(
    async <T,>(run: () => Promise<ActionResult<T>>): Promise<T | null> => {
      setBusy(true)
      try {
        const result = await run()
        if (!result.ok) {
          if (result.cancelled === true) return null
          setToast({ kind: 'error', text: result.error })
          return null
        }
        setToast(null)
        return result.data
      } catch (err) {
        setToast({ kind: 'error', text: (err as Error).message })
        return null
      } finally {
        setBusy(false)
      }
    },
    [],
  )

  const ask = useCallback((text: string, ok: () => void) => setConfirmAsk({ text, ok }), [])

  if (!isShell || bridge === undefined) {
    return (
      <div className="pg-center">
        <div className="card narrow">
          <h1 className="brand">HUST 考试系统 · 管理端</h1>
          <p className="hint">这个页面要在**管理端窗口**里打开——管理接口的口令在窗口里，不对外。</p>
          <p className="hint muted">从管理端的快捷方式（或目录里的 start-admin.cmd）启动窗口。</p>
        </div>
      </div>
    )
  }

  const api = bridge as Bridge
  /** 检查更新：壳没注入这段桥就没有入口 */
  const update = (api as Bridge & UpdatePart).update
  const status = snap?.run?.status ?? (snap?.server.up === true ? 'ready' : 'idle')
  const tone = STATUS[status] ?? STATUS['idle']!
  /** 考试期一律不让查更新：换安装包等于改考试环境，考完再说 */
  const updateLocked = status === 'ready' || status === 'running' || status === 'ended'
  /** 版本号用快照里的（壳的 `app.getVersion()`）；还没读到快照时按钮上就只有「检查更新」 */
  const version = snap?.version
  /** 鼠标停上去的理由：考试期说为什么不能查，平时报当前版本 */
  const updateTitle =
    updateLocked ? '考试进行中不检查更新' : version === undefined ? undefined : `当前版本 ${version}`

  return (
    <div className="app">
      <header className="topbar">
        <span className="title">HUST 考试系统 · 管理端</span>
        <span className={`dot dot-${tone.tone}`}>●</span>
        <span className="statusText">{tone.text}</span>
        <span className="spacer" />
        {/* 检查更新（`检查更新界面.md` §1.2）：与「关于」同款 ghost，顺序固定为它在左、
            关于在右。`ghost` 没有 disabled 样式，置灰这一条只能内联补（不为一个按钮动公共样式表）。 */}
        {update !== undefined && (
          <button
            type="button"
            className="ghost"
            disabled={updateLocked}
            title={updateTitle}
            style={updateLocked ? { opacity: 0.45, cursor: 'default' } : undefined}
            onClick={() => setUpdateOpen(true)}
          >
            检查更新
          </button>
        )}
        <button type="button" className="ghost" onClick={() => setAbout(true)}>
          关于
        </button>
      </header>

      {snap !== null && snap.network.cards.length > 0 && (
        <div className="netbar">
          <button type="button" className="ghost" onClick={() => setNetOpen(true)}>
            本机网卡 IP 列表
          </button>
        </div>
      )}

      <main className="content">
        {snap === null ? (
          <section className="row note">正在读数据根…</section>
        ) : status === 'running' || status === 'ended' ? (
          <MonitorPage snap={snap} busy={busy} api={api} act={act} ask={ask} refresh={refresh} />
        ) : (
          <SessionPage snap={snap} busy={busy} api={api} act={act} ask={ask} setSnap={setSnap} refresh={refresh} />
        )}
      </main>

      {toast !== null && <div className={`toast toast-${toast.kind}`}>{toast.text}</div>}

      {confirmAsk !== null && (
        <div className="modalMask" onClick={() => setConfirmAsk(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h2>请确认</h2>
            <p className="hint">{confirmAsk.text}</p>
            <div className="modalFoot">
              <button type="button" className="btn" onClick={() => setConfirmAsk(null)}>
                取消
              </button>
              <button
                type="button"
                className="btn danger"
                onClick={() => {
                  const action = confirmAsk.ok
                  setConfirmAsk(null)
                  action()
                }}
              >
                确定
              </button>
            </div>
          </div>
        </div>
      )}

      {about && (
        <div className="modalMask" onClick={() => setAbout(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h2>关于</h2>
            <dl className="facts">
              <dt>版本</dt>
              <dd>{snap?.version ?? '—'}</dd>
              <dt>服务端口</dt>
              <dd className="mono">8080（学生）/ 8081（管理，只本机）</dd>
              <dt>数据根</dt>
              <dd className="mono small">{snap?.dataRootBase ?? '—'}</dd>
              <dt>本场目录</dt>
              <dd className="mono small">{snap?.sourceDir ?? '新场次还没建（按「准备开始考试」时建）'}</dd>
            </dl>
            <div className="modalFoot">
              <button type="button" className="btn" onClick={() => setAbout(false)}>
                关闭
              </button>
            </div>
          </div>
        </div>
      )}
      {netOpen && snap !== null && (
        <div className="modalMask" onClick={() => setNetOpen(false)}>
          <div className="modal netmodal" onClick={(e) => e.stopPropagation()}>
            <h2>本机网卡 IP</h2>
            <p className="hint">
              学生客户端里的「服务器地址」填下面标 ★ 的那条。端口就是 {snap.network.port}。
            </p>
            <table className="nettable">
              <thead>
                <tr>
                  <th>推荐</th>
                  <th>网卡</th>
                  <th>IP / 掩码</th>
                  <th>学生连接地址</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {snap.network.cards.map((card) => {
                  const url = `http://${card.address}:${snap.network.port}`
                  return (
                    <tr key={card.address} className={card.virtual ? 'is-virtual' : undefined}>
                      <td className="netstar">{card.recommended ? '★' : ''}</td>
                      <td>
                        {card.iface}
                        {card.virtual && <span className="nettag">虚拟网卡</span>}
                      </td>
                      <td className="mono">
                        {card.address}
                        <span className="netmask"> / {card.netmask}</span>
                      </td>
                      <td className="mono">{url}</td>
                      <td>
                        <button type="button" className="ghost" onClick={() => void api.copy(url)}>
                          复制
                        </button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            <div className="nethelp">
              <p>怎么选：</p>
              <ol>
                <li>优先用 ★ 推荐的那条（私网地址、有子网掩码，且不是虚拟网卡）。</li>
                <li>
                  没有推荐，就选和学生机同网段的那条：在学生机上按 Win+R 输入 <code>cmd</code> 回车，
                  执行 <code>ipconfig</code>，看「IPv4 地址」与「子网掩码」——和服务器前几段相同的就是。
                </li>
                <li>
                  还拿不准：先点「准备开始考试」把服务起起来，再在一台学生机浏览器打开{' '}
                  <code>http://地址:8080/api/meta</code>，出 JSON 的就是对的。
                </li>
                <li>排除法：Tailscale、VMware、vEthernet、WSL 这些是虚拟网卡，不是给学生用的。</li>
              </ol>
            </div>
            <div className="modalFoot">
              <button type="button" className="btn" onClick={() => setNetOpen(false)}>
                关闭
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 检查更新对话框：七种态都在 `exam-ui` 里（`检查更新界面.md` §2），这里只挂上去 */}
      {updateOpen && update !== undefined && (
        <UpdateDialog bridge={update} onClose={() => setUpdateOpen(false)} />
      )}
    </div>
  )
}
