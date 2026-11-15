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

  /**
   * "考试中但没有卷"不是一个能渲染的状态（工作台要 paper + student）。
   * 以前这里会一路掉到首页，而首页只说"正在连接"，还会把待考页的补拉轮询一起卸载掉
   * —— 表现就是永久卡住。现在把它当成待考页处理：待考页会每 3 秒补拉，卷一到就自动进。
   */
  const inExam = phase === 'inExam' || phase === 'submitting'
  const waitingLike = phase === 'waiting' || (inExam && (paper === null || student === null))

  const page = inExam && !waitingLike ? (
    <Workbench
      paper={paper!}
      student={student!}
      offsetMs={offsetMs}
      submitting={phase === 'submitting'}
      notice={error ?? notice}
      forceSubmitAt={forceSubmitAt}
      onSubmit={(examState, reason) => void session.submit(examState, reason)}
    />
  ) : phase === 'login' ? (
    <LoginPage session={session} />
  ) : waitingLike ? (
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
