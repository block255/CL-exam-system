/**
 * 壳的状态条（只在桌面壳里出现，浏览器里什么都不渲染）。
 *
 * 两类提示，可同时出现：
 *  1. 引擎没就绪/崩了 —— 否则学生只会看到"点运行测试没反应"
 *  2. 沙箱被降级 —— 静默降低安全等级是不能接受的，必须让用户看见
 */
import { useEffect, useState } from 'react'
import { isDesktop, isSandboxEnabled, logPath, onEngineStatus, type EngineStatus } from '../shell'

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

export default function ShellBanner() {
  const [status, setStatus] = useState<EngineStatus | null>(null)

  useEffect(() => {
    if (!isDesktop) return
    return onEngineStatus(setStatus)
  }, [])

  if (!isDesktop) return null

  const engineText = status === null ? '' : describe(status)
  const engineBad = status !== null && (status.state === 'failed' || status.state === 'stopped')
  const degraded = !isSandboxEnabled()

  if (engineText === '' && !degraded) return null

  return (
    <div className="shell-notices">
      {engineText !== '' ? (
        <div className={`engine-banner${engineBad ? ' engine-banner--bad' : ''}`} role="status">
          <span className="engine-banner__dot" />
          <span className="engine-banner__text">{engineText}</span>
          {engineBad && logPath() !== '' ? <span className="engine-banner__hint">日志：{logPath()}</span> : null}
        </div>
      ) : null}

      {degraded ? (
        <div className="engine-banner engine-banner--warn" role="status">
          <span className="engine-banner__dot" />
          <span className="engine-banner__text">本机拦截了 Chromium 沙箱，已降级运行</span>
          <span className="engine-banner__hint">建议把安装目录加入杀软信任区，详见日志</span>
        </div>
      ) : null}
    </div>
  )
}
