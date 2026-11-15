/**
 * 引擎状态条（只在桌面壳里出现）。
 *
 * 为什么需要：壳里引擎是**子进程**，它可能没起来、崩了、或端口被占。
 * 这些情况界面必须说清楚，否则学生看到的就是"点运行测试没反应"。
 * 浏览器里没有这个组件（`isDesktop === false`），所以开发调试不受影响。
 */
import { useEffect, useState } from 'react'
import { isDesktop, logPath, onEngineStatus, type EngineStatus } from '../shell'

function describe(status: EngineStatus): string {
  switch (status.state) {
    case 'starting':
      return '引擎启动中…'
    case 'restarting':
      return status.message ?? '引擎正在重启…'
    case 'failed':
      return `引擎没能启动：${status.message ?? '未知原因'}`
    case 'stopped':
      return '引擎已停止'
    default:
      return ''
  }
}

export default function EngineBanner() {
  const [status, setStatus] = useState<EngineStatus | null>(null)

  useEffect(() => {
    if (!isDesktop) return
    return onEngineStatus(setStatus)
  }, [])

  if (!isDesktop || status === null || status.state === 'ready') return null

  const failed = status.state === 'failed' || status.state === 'stopped'
  const dir = logPath()

  return (
    <div className={`engine-banner${failed ? ' engine-banner--bad' : ''}`} role="status">
      <span className="engine-banner__dot" />
      <span className="engine-banner__text">{describe(status)}</span>
      {failed && dir !== '' ? <span className="engine-banner__hint">日志：{dir}</span> : null}
    </div>
  )
}
