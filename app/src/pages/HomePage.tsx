/** 首页：连服务端。此阶段**不锁定**——连不上要能叫老师。 */
import { useEffect } from 'react'
import { formatRemaining, remainingSec } from '../session/clock'
import type { Session } from '../session/useSession'

export default function HomePage({ session }: { session: Session }) {
  const { state, connect } = session

  // 进来就连；连上后状态机会把我们带到登录页
  useEffect(() => {
    if (state.meta === null && !state.busy && state.error === null) void connect()
  }, [state.meta, state.busy, state.error, connect])

  return (
    <div className="pg-center">
      <div className="pg-card pg-narrow">
        <h1 className="pg-brand">HUST 上机考试客户端</h1>

        {state.error !== null ? (
          <>
            <p className="pg-error">连不上考试服务器</p>
            <p className="pg-hint">{state.error}</p>
            <button type="button" className="pg-btn" onClick={() => void connect()} disabled={state.busy}>
              重试
            </button>
          </>
        ) : (
          <>
            <p className="pg-hint">正在连接 {state.sourceLabel}…</p>
            {state.meta !== null && (
              <p className="pg-sub">
                {state.meta.exam.title} · 开考{' '}
                {new Date(state.meta.exam.startAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}{' '}
                · 还剩 {formatRemaining(remainingSec(state.meta.exam.endAt, state.offsetMs))}
              </p>
            )}
          </>
        )}
      </div>
    </div>
  )
}
