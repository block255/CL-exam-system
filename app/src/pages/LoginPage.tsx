/** 登录页：**锁定的起点**（全屏、置顶、切屏记录从这里开始）。 */
import { useState } from 'react'
import type { ExamInfo } from '@hust-exam/shared'
import type { Session } from '../session/useSession'

export default function LoginPage({ session, exam }: { session: Session; exam: ExamInfo }) {
  const { state, login, discardStale } = session
  const [studentId, setStudentId] = useState('')
  const [password, setPassword] = useState('')

  /** 本场考试崩过：登录后会从存档接着作答 */
  const sameExam = state.stale.find((s) => s.examId === exam.examId) ?? null
  /** 别的场次留下的：本场用不上，提示学生清掉 */
  const others = state.stale.filter((s) => s.examId !== exam.examId)
  const error = state.error !== null && state.error.scope === 'login' ? state.error.text : null

  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    if (state.busy) return
    void login(studentId, password)
  }

  return (
    <div className="pg-center">
      <form className="pg-card pg-narrow" onSubmit={submit}>
        <h1 className="pg-brand">HUST 上机考试客户端</h1>
        <p className="pg-sub">{exam.title}</p>

        {sameExam !== null && (
          <p className="pg-info">
            检测到本场考试有未完成的作答
            {sameExam.savedAt !== undefined && `（保存于 ${new Date(sameExam.savedAt).toLocaleString('zh-CN')}）`}
            ，登录后会接着上次的内容。
          </p>
        )}

        {others.map((item) => (
          <p className="pg-warn" key={item.examId}>
            发现另一场考试（{item.examId}）的残留，占用 {formatBytes(item.bytes)}。
            <button type="button" className="pg-inline-btn" onClick={() => void discardStale(item.examId)}>
              清理
            </button>
          </p>
        ))}

        <label className="pg-field">
          <span>学号</span>
          <input
            autoFocus
            value={studentId}
            onChange={(e) => setStudentId(e.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
        </label>

        <label className="pg-field">
          <span>密码</span>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="off"
          />
        </label>

        {error !== null && <p className="pg-error">{error}</p>}

        <button type="submit" className="pg-btn" disabled={state.busy}>
          {state.busy ? '正在登录…' : '登 录'}
        </button>

        <p className="pg-foot">登录后本机将进入考试模式，请确认已保存其他工作。</p>
      </form>
    </div>
  )
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}
