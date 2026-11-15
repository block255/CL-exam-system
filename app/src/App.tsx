import HomePage from './pages/HomePage'
import LoginPage from './pages/LoginPage'
import SubmittedPage from './pages/SubmittedPage'
import WaitingPage from './pages/WaitingPage'
import { useSession } from './session/useSession'
import ShellBanner from './shell/ShellBanner'
import Workbench from './workbench/Workbench'

/**
 * 入口：只做"按状态选页面"。
 *
 * 状态机与页面职责见 notes/design/客户端/流程与状态.md：
 *   home → login → waiting → inExam → submitting → submitted
 *
 * 壳的状态条常驻在所有页面之上：它在浏览器里什么都不渲染，
 * 在桌面壳里只在"引擎没就绪"或"沙箱被降级"时出现（见 shell/ShellBanner.tsx）。
 */
export default function App() {
  const session = useSession()
  const { phase, paper, student, offsetMs, error, forceSubmitAt, notice } = session.state

  const page =
    (phase === 'inExam' || phase === 'submitting') && paper !== null && student !== null ? (
      <Workbench
        paper={paper}
        student={student}
        offsetMs={offsetMs}
        submitting={phase === 'submitting'}
        notice={error ?? notice}
        forceSubmitAt={forceSubmitAt}
        onSubmit={(examState, reason) => void session.submit(examState, reason)}
      />
    ) : phase === 'login' ? (
      <LoginPage session={session} />
    ) : phase === 'waiting' ? (
      <WaitingPage session={session} />
    ) : phase === 'submitted' ? (
      <SubmittedPage session={session} />
    ) : (
      <HomePage session={session} />
    )

  return (
    <>
      <ShellBanner />
      {page}
    </>
  )
}
