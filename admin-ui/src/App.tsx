/**
 * 管理端页面外壳：顶栏 + 按场次状态选屏 + 页内确认框。
 *
 * 状态全在壳里（主进程），这里只**渲染快照 + 发动作**——不做第二份真相。
 */
import { useCallback, useEffect, useState } from 'react'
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

export default function App(): React.ReactElement {
  const [snap, setSnap] = useState<Snapshot | null>(null)
  const [busy, setBusy] = useState(false)
  const [toast, setToast] = useState<{ kind: 'error' | 'info'; text: string } | null>(null)
  const [about, setAbout] = useState(false)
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
  const status = snap?.run?.status ?? (snap?.server.up === true ? 'ready' : 'idle')
  const tone = STATUS[status] ?? STATUS['idle']!

  return (
    <div className="app">
      <header className="topbar">
        <span className="title">HUST 考试系统 · 管理端</span>
        <span className={`dot dot-${tone.tone}`}>●</span>
        <span className="statusText">{tone.text}</span>
        <span className="spacer" />
        <button type="button" className="ghost" onClick={() => setAbout(true)}>
          关于
        </button>
      </header>

      {snap !== null && snap.network.addresses.length > 0 && (
        <div className="netbar">
          <span className="netbar-label">学生连接地址</span>
          {snap.network.addresses.map((item) => {
            const url = `http://${item.address}:${snap.network.port}`
            return (
              <span className="netaddr" key={item.address}>
                <code className="mono">{url}</code>
                <button type="button" className="ghost" onClick={() => void api.copy(url)}>
                  复制
                </button>
              </span>
            )
          })}
          <span className="netbar-hint">学生机不用填：局域网内自动发现</span>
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
            <p className="hint muted">
              没有设置页：端口 / 上传上限 / 错峰这些都不是现场该改的，改了学生机地址要跟着改。
            </p>
            <div className="modalFoot">
              <button type="button" className="btn" onClick={() => setAbout(false)}>
                关闭
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
