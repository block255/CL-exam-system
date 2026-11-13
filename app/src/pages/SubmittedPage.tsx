/** 交卷成功页（终局）：显示回执，然后学生自己关程序。 */
import type { Session } from '../session/useSession'

export default function SubmittedPage({ session }: { session: Session }) {
  const { state } = session
  const receipt = state.receipt

  return (
    <div className="pg-center">
      <div className="pg-card pg-narrow">
        <div className="pg-tick">✓</div>
        <h1 className="pg-brand">已交卷</h1>

        {receipt === null ? (
          <p className="pg-hint">服务器确认该生本场考试已交卷。</p>
        ) : (
          <dl className="pg-facts">
            <div>
              <dt>回执号</dt>
              <dd className="pg-mono">{receipt.receiptId}</dd>
            </div>
            <div>
              <dt>提交时间</dt>
              <dd>{new Date(receipt.receivedAt).toLocaleString('zh-CN')}</dd>
            </div>
          </dl>
        )}

        <p className="pg-foot">如需复核请联系监考老师。本次考试对该学号已结束，不能再次开考。</p>
      </div>
    </div>
  )
}
