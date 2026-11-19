/**
 * 全屏锁定期间点关闭时那句话。
 *
 * 规格见 notes/design/客户端/全屏锁定.md §3.2：壳把窗口的 close 拦下来，
 * 再发一条通知；界面负责说话，3 秒后自己消失（不遮题面、不需要点）。
 *
 * 只在桌面壳里可能出现 —— 浏览器里没有壳，`onCloseBlocked` 返回空订阅，组件永远不显示。
 */
import { useEffect, useState } from 'react'

export interface LockNoticeProps {
  /** 每收到一次"关闭被拦下"就 +1；0 表示还没发生过 */
  trigger: number
}

export default function LockNotice({ trigger }: LockNoticeProps) {
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    if (trigger === 0) return
    setVisible(true)
    const timer = window.setTimeout(() => setVisible(false), 3000)
    return () => window.clearTimeout(timer)
  }, [trigger])

  if (!visible) return null
  return (
    <div className="lock-notice" role="status">
      考试中不能退出，请举手找监考老师
    </div>
  )
}
