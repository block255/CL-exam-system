/**
 * 门控页：**被 gate 挡住的题都路由到这里**（与题面同层级，右栏收起）。
 *
 * 见 [`契约/试卷格式.md`](../../../notes/design/契约/试卷格式.md) §4.1 与
 * [`界面规格.md`](../../../notes/design/客户端/界面规格.md) §10。
 *
 * 页面只有一件事可做：确认"前面的部分我做完了"。**不论前面有没有答完都允许继续**
 * （有人就是答不出来、想放弃直接做后面），所以在按钮后面再加一道确认框。
 */
import { useState } from 'react'

export interface GatePageProps {
  /** 即将进入的区段名，如「二、程序阅读」 */
  title: string
  /** 前面还有几题没答（确认框里如实显示） */
  unansweredBefore: number
  /** 确认后：锁定前段 + 记通过 + 进该段第一题（由工作台执行） */
  onContinue: () => void
}

export default function GatePage({ title, unansweredBefore, onContinue }: GatePageProps) {
  const [confirmOpen, setConfirmOpen] = useState(false)

  return (
    <div className="wb-gate">
      <div className="wb-gate-title">下一部分尚未解锁</div>
      <p className="wb-gate-note">
        完成前面的部分后，才能进入「{title}」。左栏还可以回看前面的题。
      </p>
      <button type="button" className="wb-primary wb-gate-btn" onClick={() => setConfirmOpen(true)}>
        我已完成前面的部分，继续答题
      </button>

      {confirmOpen && (
        <div className="wb-modal-mask" onClick={() => setConfirmOpen(false)}>
          <div className="wb-modal" onClick={(event) => event.stopPropagation()}>
            <div className="wb-modal-title">进入「{title}」</div>
            <ul className="wb-modal-list">
              <li>进入后，前面的题目不可再修改。</li>
              <li>前面还有 {unansweredBefore} 题未作答。</li>
            </ul>
            <p className="wb-modal-note">锁定后整场考试不会解锁。</p>
            <div className="wb-modal-actions">
              <button type="button" className="wb-ghost" onClick={() => setConfirmOpen(false)}>
                再检查一下
              </button>
              <button
                type="button"
                className="wb-primary"
                onClick={() => {
                  setConfirmOpen(false)
                  onContinue()
                }}
              >
                继续答题
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
