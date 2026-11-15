/**
 * 首页：连接服务端。
 *
 * **只有两态**——未连接 / 已连接（见 界面规格.md §12）：
 * 没有"连接中"，没有重试按钮。开机就每 3 秒静默试一次（轮询在 useSession 里），
 * 连上就显示已连接。考前服务端大概率还没起（管理端要按了「准备开始考试」才拉起），
 * 所以"等"才是常态。
 *
 * 这一页**不锁定**：连不上时学生要能关窗口去叫老师。锁定从登录页才开始。
 */
import { clockTime } from '../session/clock'
import type { Session } from '../session/useSession'
import { appVersion } from '../shell'

export default function HomePage({ session }: { session: Session }) {
  const { server, exam, sourceLabel, connectedAt, lastError, lastErrorAt } = session.state
  const connected = server !== null

  return (
    <div className="pg-center">
      <div className="pg-card pg-narrow">
        <h1 className="pg-brand">HUST 上机考试客户端</h1>

        <p className={connected ? 'pg-status is-on' : 'pg-status'}>
          <span className="pg-dot">●</span>
          {connected ? '已连接到服务端' : '未连接到服务端'}
          {connected && connectedAt !== null && <span className="pg-aside">{clockTime(connectedAt)}</span>}
        </p>

        {!connected && <p className="pg-note">{sourceLabel}</p>}
        {!connected && lastError !== null && (
          <p className="pg-note">
            {lastErrorAt !== null ? `${clockTime(lastErrorAt)} ` : ''}
            {lastError}
          </p>
        )}

        {connected && exam === null && (
          <p className="pg-status is-dim">
            <span className="pg-dot">○</span>
            尚未收到考试信息 —— 等待老师开始
          </p>
        )}

        {/* 「· 检查更新」等有了 Release 再加，现在只报版本（发布与更新.md §3.1） */}
        <p className="pg-version">版本 {appVersion()}</p>
      </div>
    </div>
  )
}
