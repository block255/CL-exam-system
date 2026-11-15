/**
 * 待考页：倒计时到开考时刻自动进考试，不需要学生点任何东西。
 *
 * 场次时刻来自**心跳写回**的 `startAt`（老师「强制开始考试」只改这一个值），
 * 所以这里不用自己轮询——心跳一改，`isStarted` 就成立，页面自然翻过去。
 */
import { useEffect, useState } from 'react'
import type { ExamInfo } from '@hust-exam/shared'
import { formatRemaining, isStarted } from '../session/clock'
import type { Session } from '../session/useSession'

export default function WaitingPage({ session, exam }: { session: Session; exam: ExamInfo }) {
  const { state, enterExam, resumePaper } = session
  const [, setBeat] = useState(0)

  useEffect(() => {
    const id = window.setInterval(() => setBeat((n) => n + 1), 1000)
    return () => window.clearInterval(id)
  }, [])

  // 已经到了开考时刻就进考试；卷子还没到（被 403 too-early 挡过）就等下面的轮询补拉，
  // 没有卷子不许翻页 —— 否则会掉回首页并卸载本页，连轮询都没了（见 useSession.enterExam）
  useEffect(() => {
    if (state.paper === null) return
    if (isStarted(exam.startAt, state.offsetMs)) enterExam()
  })

  // 每 3 秒试一次拉卷：窗口一开就能进，不用学生动手
  useEffect(() => {
    if (state.paper !== null) return
    const id = window.setInterval(() => void resumePaper(), 3000)
    return () => window.clearInterval(id)
  }, [state.paper, resumePaper])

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
            <dd>
              {new Date(exam.startAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}
            </dd>
          </div>
        </dl>

        <p className="pg-countdown">开考倒计时 {formatRemaining(toStart)}</p>
        <p className="pg-hint">
          {state.paper === null
            ? '试卷将在开考前几分钟下发，到时会自动进入考试。请勿关闭窗口。'
            : '时间到会自动进入考试，不需要任何操作。请勿关闭窗口。'}
        </p>
      </div>
    </div>
  )
}
