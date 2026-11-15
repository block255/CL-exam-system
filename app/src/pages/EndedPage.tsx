/**
 * 结束页：本场考试已结束。
 *
 * 三条路都能进来：首页探到 `status: ended`、登录被 403 `exam-ended` 拒、
 * 待考页心跳探到 `ended`。**进到这里就不回头**——继续答也没地方交。
 */
import type { ExamInfo } from '@hust-exam/shared'
import { clockTime } from '../session/clock'

export default function EndedPage({ exam }: { exam: ExamInfo | null }) {
  return (
    <div className="pg-center">
      <div className="pg-card pg-narrow">
        <h1 className="pg-brand">HUST 上机考试客户端</h1>

        <p className="pg-status">
          <span className="pg-dot">●</span>
          本场考试已结束
        </p>

        {exam !== null && (
          <p className="pg-note">
            {exam.title}
            <br />
            考试时段 {clockTime(exam.startAt)} – {clockTime(exam.endAt)}
          </p>
        )}

        <p className="pg-hint">如需补交或查询，请联系监考老师。</p>
      </div>
    </div>
  )
}
