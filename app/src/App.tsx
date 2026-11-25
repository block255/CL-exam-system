import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ExamPolicy, PolicyField, Question } from '@hust-exam/shared'
import { recordAudit } from './audit/audit'
import Dock from './devtools/Dock'
import EndedPage from './pages/EndedPage'
import HomePage from './pages/HomePage'
import LockNotice from './pages/LockNotice'
import LoginPage from './pages/LoginPage'
import SubmittedPage from './pages/SubmittedPage'
import SubmittingPage from './pages/SubmittingPage'
import WaitingPage from './pages/WaitingPage'
import { IS_DEBUG } from './edition'
import { policyOf } from './policy/policy'
import { shouldLock } from './session/lock'
import { useSession } from './session/useSession'
import { onCloseBlocked, onFocusLost, setLocked } from './shell'
import ShellBanner from './shell/ShellBanner'
import Boundary from './shell/Boundary'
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
 *
 * **全屏锁定也挂在这里**：它只看 `phase`，属于"按状态决定外壳行为"，不属于任何一页
 * （规格见 notes/design/客户端/全屏锁定.md）。
 *
 * **debug 版的三样也都挂在这里**（分发版会被整块剔掉，ADR-040）：本地策略覆盖、
 * 退出全屏锁定、左下角的调试面板。面板挂在 `App` 而不是答题页，因为锁定从登录页就开始了。
 */
export default function App() {
  const session = useSession()
  const { phase, paper, student, exam, offsetMs, error, forceSubmitAt, notice } = session.state

  /** 上一次发给壳的"该锁"值：只在变化时过桥，不用每帧发 IPC */
  const lockedRef = useRef(false)
  /** 转成计数：学生点两次 X，这句话要出现两次 */
  const [closeBlocked, setCloseBlocked] = useState(0)

  // ── debug 版：本地策略覆盖 + 退出全屏锁定 ────────────────
  /** 本地覆盖层（只活在内存里：刷新即回试卷设定，§11） */
  const [override, setOverride] = useState<Partial<ExamPolicy>>({})
  /** 这一场动过覆盖没有（**一旦为真不再回落**：中途撤销也算动过，留痕宁可多记） */
  const [overrideUsed, setOverrideUsed] = useState(false)
  /** 全屏锁定当前是关着的（debug 面板可开关；分发版里没有这个入口） */
  const [kioskOff, setKioskOff] = useState(false)
  /** 这一场**动过**锁定开关没有（留痕用；一次为真不再回落，与上面的"当前状态"分开） */
  const [kioskToggled, setKioskToggled] = useState(false)
  /** 当前题（工作台报上来的）：面板要按它算"题目级"来源层 */
  const [currentQuestion, setCurrentQuestion] = useState<Question | null>(null)

  const changeOverride = useCallback(
    (field: PolicyField, value: ExamPolicy[PolicyField] | undefined) => {
      setOverride((prev) => {
        const next: Partial<ExamPolicy> = { ...prev }
        if (value === undefined) delete next[field]
        else (next as Record<string, unknown>)[field] = value
        return next
      })
      setOverrideUsed(true)
    },
    [],
  )

  const toggleKiosk = useCallback(() => {
    setKioskOff((off) => !off)
    setKioskToggled(true)
  }, [])

  // 进入登录页就锁、回首页/交完卷就解。浏览器里 setLocked 是空操作。
  // debug 版退出过锁定之后（`kioskOff`）本次运行不上锁；再点一次就锁回去。
  useEffect(() => {
    const next = shouldLock(phase) && !kioskOff
    if (next === lockedRef.current) return
    lockedRef.current = next
    setLocked(next)
  }, [phase, kioskOff])

  // 锁定期间点关闭：壳已经把窗口拦下了，界面负责说话
  useEffect(() => onCloseBlocked(() => setCloseBlocked((count) => count + 1)), [])

  // 锁定期间切屏：只记录，界面上什么都不显示
  useEffect(() => onFocusLost(() => recordAudit('focus-lost')), [])

  /** 面板要的"生效策略 + 来源层"；分发版里这个 useMemo 返回 null，Dock 也不存在 */
  const debugView = useMemo(
    () => (IS_DEBUG ? policyOf(paper, currentQuestion, override) : null),
    [paper, currentQuestion, override],
  )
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
        noticeTone={inExamError === null ? 'info' : 'error'}
        forceSubmitAt={forceSubmitAt}
        policyOverride={IS_DEBUG ? override : undefined}
        onCurrentQuestion={IS_DEBUG ? setCurrentQuestion : undefined}
        onSubmit={(examState, reason) =>
          void session.submit(
            examState,
            reason,
            // 交卷时把"这一场用过 debug 能力"一并交上去（留痕，ADR-041）
            IS_DEBUG ? { override, overrideUsed, unlocked: kioskToggled } : undefined,
          )
        }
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
      <LockNotice trigger={closeBlocked} />
      <Boundary>{page}</Boundary>
      {IS_DEBUG && debugView !== null ? (
        <Dock
          view={debugView}
          override={override}
          onOverrideChange={changeOverride}
          kioskOff={kioskOff}
          onToggleKiosk={toggleKiosk}
        />
      ) : null}
    </>
  )
}
