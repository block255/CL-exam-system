import HomePage from './pages/HomePage'
import LoginPage from './pages/LoginPage'
import SubmittedPage from './pages/SubmittedPage'
import WaitingPage from './pages/WaitingPage'
import { useSession } from './session/useSession'
import Workbench from './workbench/Workbench'

/**
 * 入口：只做"按状态选页面"。
 *
 * 状态机与页面职责见 notes/design/客户端/流程与状态.md：
 *   home → login → waiting → inExam → submitting → submitted
 */
export default function App() {
  const session = useSession()
  const { phase, paper, student, offsetMs, error } = session.state

  if ((phase === 'inExam' || phase === 'submitting') && paper !== null && student !== null) {
    return (
      <Workbench
        paper={paper}
        student={student}
        offsetMs={offsetMs}
        submitting={phase === 'submitting'}
        notice={error}
        onSubmit={(examState, reason) => void session.submit(examState, reason)}
      />
    )
  }

  if (phase === 'login') return <LoginPage session={session} />
  if (phase === 'waiting') return <WaitingPage session={session} />
  if (phase === 'submitted') return <SubmittedPage session={session} />
  return <HomePage session={session} />
}
