import EndedPage from './pages/EndedPage'
import HomePage from './pages/HomePage'
import LoginPage from './pages/LoginPage'
import SubmittedPage from './pages/SubmittedPage'
import SubmittingPage from './pages/SubmittingPage'
import WaitingPage from './pages/WaitingPage'
import { useSession } from './session/useSession'
import ShellBanner from './shell/ShellBanner'
import Workbench from './workbench/Workbench'

/**
 * 入口：只做"按状态选页面"。
 *
 * 状态机与页面职责见 notes/design/客户端/流程与状态.md：
 *   home → login → waiting → inExam → submitting → submitted
 *   任何一屏都可能被场次状态打进 ended
 *
 * **"登录页一定有场次信息"由这里的判空守着**：`exam === null` 时上不了登录页/待考页，
 * 所以那两个页面收到的是非空值，里面不用再写 `?.`。
 *
 * 壳的状态条常驻在所有页面之上：它在浏览器里什么都不渲染，
 * 在桌面壳里只在"引擎没就绪"或"沙箱被降级"时出现（见 shell/ShellBanner.tsx）。
 */
export default function App() {
  const session = useSession()
  const { phase, paper, student, exam, offsetMs, error, forceSubmitAt, notice } = session.state

  /**
   * "考试中但没有卷"不是一个能渲染的状态（工作台要 paper + student）。
   * 以前这里会一路掉到首页，而首页只说"正在连接"，还会把待考页的补拉轮询一起卸载掉
   * —— 表现就是永久卡住。现在把它当成待考页处理：待考页会每 3 秒补拉，卷一到就自动进。
   */
  const inExam = phase === 'inExam'
  const waitingLike = phase === 'waiting' || (inExam && (paper === null || student === null))

  /** 交卷失败的提示只给工作台，别流到公告横幅里去 */
  const inExamError = error !== null && error.scope === 'inExam' ? error.text : null

  const page =
    phase === 'submitting' ? (
      <SubmittingPage session={session} />
    ) : inExam && !waitingLike && paper !== null && student !== null && exam !== null ? (
      <Workbench
        paper={paper}
        student={student}
        endAt={exam.endAt}
        offsetMs={offsetMs}
        notice={inExamError ?? notice}
        forceSubmitAt={forceSubmitAt}
        onSubmit={(examState, reason) => void session.submit(examState, reason)}
      />
    ) : phase === 'ended' ? (
      <EndedPage exam={exam} />
    ) : phase === 'login' && exam !== null ? (
      <LoginPage session={session} exam={exam} />
    ) : phase === 'submitted' ? (
      <SubmittedPage session={session} />
    ) : waitingLike && exam !== null ? (
      <WaitingPage session={session} exam={exam} />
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
