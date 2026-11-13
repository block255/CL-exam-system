/** 登录页：**锁定的起点**（全屏、置顶、切屏记录从这里开始）。 */
import { useState } from 'react'
import type { Session } from '../session/useSession'

export default function LoginPage({ session }: { session: Session }) {
  const { state, login } = session
  const [studentId, setStudentId] = useState('')
  const [password, setPassword] = useState('')

  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    if (state.busy) return
    void login(studentId, password)
  }

  return (
    <div className="pg-center">
      <form className="pg-card pg-narrow" onSubmit={submit}>
        <h1 className="pg-brand">HUST 上机考试客户端</h1>
        <p className="pg-sub">{state.meta?.exam.title ?? ''}</p>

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

        {state.error !== null && <p className="pg-error">{state.error}</p>}

        <button type="submit" className="pg-btn" disabled={state.busy}>
          {state.busy ? '正在登录…' : '登 录'}
        </button>

        <p className="pg-foot">登录后本机将进入考试模式，请确认已保存其他工作。</p>
      </form>
    </div>
  )
}
