/** 待考页：倒计时到开考时刻自动进考试，不需要学生点任何东西。 */
import { useEffect, useState } from 'react'
import { formatRemaining, isStarted } from '../session/clock'
import type { Session } from '../session/useSession'

export default function WaitingPage({ session }: { session: Session }) {
  const { state, enterExam } = session
  const meta = state.meta
  const [, setBeat] = useState(0)

  useEffect(() => {
    const id = window.setInterval(() => setBeat((n) => n + 1), 1000)
    return () => window.clearInterval(id)
  }, [])

  useEffect(() => {
    if (meta !== null && isStarted(meta.exam.startAt, state.offsetMs)) enterExam()
  })

  if (meta === null) return null
  const { exam } = meta
  const toStart = Math.max(0, Math.floor((Date.parse(exam.startAt) - (Date.now() + state.offsetMs)) / 1000))

  return (
    <div className="pg-center">
      <div className="pg-card">
        <h1 className="pg-brand">{exam.title}</h1>

        <dl className="pg-facts">
          <div>
            <dt>考试时长</dt>
            <dd>{formatRemaining(Math.floor((Date.parse(exam.endAt) - Date.parse(exam.startAt)) / 1000))}</dd>
          </div>
          <div>
            <dt>题目数量</dt>
            <dd>
              {exam.sectionCount} 个部分 · {exam.questionCount} 题
            </dd>
          </div>
          <div>
            <dt>开考时刻</dt>
            <dd>{new Date(exam.startAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</dd>
          </div>
        </dl>

        <p className="pg-countdown">开考倒计时 {formatRemaining(toStart)}</p>
        <p className="pg-hint">时间到会自动进入考试，不需要任何操作。请勿关闭窗口。</p>
      </div>
    </div>
  )
}
