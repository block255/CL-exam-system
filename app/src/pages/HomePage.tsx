/**
 * 首页：发现考试服务（`界面规格.md` §12）。
 *
 * **两态**：等待 / 多场列表。没有地址、没有失败原因、没有输入框——
 * 配置是装机时的事，失败原因是老师的事，学生看到也没有动作可做。
 *
 * 这一页**不锁定**：连不上时学生要能关窗口去叫老师。锁定从登录页才开始。
 */
import type { DiscoveredServer } from '@hust-exam/shared'
import type { Session } from '../session/useSession'
import { appVersion } from '../shell'

const STATUS_TEXT: Record<DiscoveredServer['status'], string> = {
  ready: '已就绪',
  running: '考试中',
  idle: '未就绪',
  ended: '已结束',
}

export default function HomePage({ session }: { session: Session }) {
  const { candidates, chooseServer } = session

  // 同标题才需要副行：两个房间考同一张卷时，靠服务器名区分（其他时候不出现）
  const titles = new Map<string, number>()
  for (const item of candidates) titles.set(item.title, (titles.get(item.title) ?? 0) + 1)

  return (
    <div className="pg-center">
      <div className="pg-card pg-narrow">
        <h1 className="pg-brand">HUST 上机考试客户端</h1>

        {candidates.length > 1 ? (
          <>
            <p className="pg-sub">发现 {candidates.length} 场考试</p>
            <ul className="pg-exams">
              {candidates.map((item) => (
                <li key={item.url}>
                  <button type="button" className="pg-exam" onClick={() => chooseServer(item.url)}>
                    <span className="pg-exam-title">{item.title}</span>
                    <span className={`pg-exam-state is-${item.status}`}>{STATUS_TEXT[item.status]}</span>
                  </button>
                  {(titles.get(item.title) ?? 0) > 1 && <span className="pg-exam-host">{item.serverName}</span>}
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="pg-status is-dim">
            <span className="pg-dot">○</span>
            正在等待考试服务
          </p>
        )}

        <p className="pg-version">版本 {appVersion()}</p>
      </div>
    </div>
  )
}
