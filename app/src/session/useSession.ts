/**
 * 会话状态机：从"连服务端"到"交卷成功页"。
 *
 * 状态与转移见 notes/design/客户端/流程与状态.md §2：
 *   home → login → waiting → inExam → submitting → submitted
 *
 * **锁定从进入登录页开始**（不是开考）——首页阶段不锁，否则连不上服务器就退不出来。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { mergePolicy } from '@hust-exam/shared'
import type {
  ExamMeta,
  ExamPolicy,
  Paper,
  StaleSession,
  Student,
  SubmissionPackage,
  SubmitReceipt,
} from '@hust-exam/shared'
import { bestSample, isStarted, offsetOf } from './clock'
import { ApiFailure } from './httpSource'
import { cachePaper, clearExam, pruneReceipts, saveReceipt, scanSessions } from './persist'
import { createSource, type PaperSource } from './source'
import { buildSubmission } from '../submission/build'
import { packSubmission } from '../submission/package'
import type { ExamState } from '../state/exam'

export type Phase = 'home' | 'login' | 'waiting' | 'inExam' | 'submitting' | 'submitted'

export interface SessionState {
  phase: Phase
  /** 连接中 / 登录中 / 交卷中 */
  busy: boolean
  /** 给用户看的一次性错误 */
  error: string | null
  sourceLabel: string
  meta: ExamMeta | null
  student: Student | null
  /** 还没拉到卷时为 null（例如被 403 too-early 挡回来） */
  paper: Paper | null
  receipt: SubmitReceipt | null
  /** 服务端时刻 = 本地时刻 + offsetMs */
  offsetMs: number
  /** 交卷前崩掉留下的残留（启动时扫出来的） */
  stale: StaleSession[]
  /** 进入考试页的时刻（交卷包里的 startedAt） */
  startedAt: string | null
  /** 服务端要求立刻交卷（应急提前收卷）；每次下发一个新时刻 */
  forceSubmitAt: string | null
  /** 服务端广播的一句话（如"还有 10 分钟"） */
  notice: string | null
}

export interface Session {
  state: SessionState
  /** 首页：连接服务端（拿元信息 + 校时 + 扫残留 + 裁回执） */
  connect(): Promise<void>
  /** 登录；之后拉卷，按时间决定去待考还是考试 */
  login(studentId: string, password: string): Promise<void>
  /** 待考页：到点了进考试（由页面定时调用） */
  enterExam(): void
  /** 还没拉到卷时（被 too-early 挡过），由待考页轮询重试 */
  resumePaper(): Promise<void>
  /** 交卷。需要当前作答状态，由调用方（考试页）给。 */
  submit(examState: ExamState, reason: 'manual' | 'timeup'): Promise<void>
  /** 丢弃一场残留（删它的存档与编译产物） */
  discardStale(examId: string): Promise<void>
  /** 交卷失败后回到考试页 */
  backToExam(): void
}

/** 校时采样几次；取 rtt 最小的那一次 */
const TIME_SAMPLES = 5

/** 心跳间隔：10 秒（契约约定）。太密会给服务端添压力，太疏指令下发不及时 */
const HEARTBEAT_MS = 10_000

export function useSession(): Session {
  const sourceRef = useRef<PaperSource | null>(null)
  const tokenRef = useRef<string | null>(null)

  const [state, setState] = useState<SessionState>(() => ({
    phase: 'home',
    busy: false,
    error: null,
    sourceLabel: '机房考试服务器',
    meta: null,
    student: null,
    paper: null,
    receipt: null,
    offsetMs: 0,
    stale: [],
    startedAt: null,
    forceSubmitAt: null,
    notice: null,
  }))

  const source = useCallback((): PaperSource => {
    if (sourceRef.current === null) sourceRef.current = createSource()
    return sourceRef.current
  }, [])

  /** 连采几次，取 rtt 最小的一次（抖动样本会污染平均） */
  const connect = useCallback(async () => {
    setState((s) => ({ ...s, busy: true, error: null }))
    const src = source()
    try {
      const samples = []
      let meta: ExamMeta | null = null
      for (let i = 0; i < TIME_SAMPLES; i += 1) {
        const res = await src.fetchMeta()
        meta = res.data
        samples.push(res.sample)
      }
      const best = bestSample(samples)
      if (meta === null || best === null) throw new Error('服务端没有返回元信息')

      // 启动时的家务事：扫残留、裁回执。两件事失败都不影响考试。
      const stale = await scanSessions().catch(() => [] as StaleSession[])
      void pruneReceipts(20).catch(() => undefined)

      setState((s) => ({
        ...s,
        busy: false,
        meta,
        stale,
        offsetMs: offsetOf(best),
        sourceLabel: meta.serverName,
        phase: 'login',
      }))
    } catch (err) {
      setState((s) => ({ ...s, busy: false, error: (err as Error).message }))
    }
  }, [source])

  /**
   * 拉卷。
   *
   * 被 403 `too-early` 挡回来时进待考页（不是报错）——待考页只需要元信息就能画，
   * 等窗口开了再由 `resumePaper()` 补拉。
   */
  const pullPaper = useCallback(
    async (token: string, student: Student): Promise<void> => {
      try {
        const paper = await source().fetchPaper(token)
        // 试卷落盘：崩溃后还能恢复
        void cachePaper(paper.data.examId, paper.data).catch(() => undefined)
        setState((s) => {
          const next = { ...s, busy: false, student, paper: paper.data, error: null }
          return isStarted(paper.data.startAt, s.offsetMs)
            ? { ...next, phase: 'inExam', startedAt: new Date().toISOString() }
            : { ...next, phase: 'waiting' }
        })
      } catch (err) {
        const failure = err as ApiFailure
        if (failure.code === 'too-early') {
          setState((s) => ({ ...s, busy: false, student, phase: 'waiting', error: null }))
          return
        }
        if (failure.code === 'already-submitted') {
          setState((s) => ({
            ...s,
            busy: false,
            student,
            phase: 'submitted',
            receipt: failure.receipt ?? null,
          }))
          return
        }
        setState((s) => ({ ...s, busy: false, error: failure.message }))
      }
    },
    [source],
  )

  const login = useCallback(
    async (studentId: string, password: string) => {
      if (state.meta === null) {
        setState((s) => ({ ...s, error: '还没连上服务器' }))
        return
      }
      setState((s) => ({ ...s, busy: true, error: null }))
      const src = source()
      try {
        const res = await src.login(studentId, password)
        const { result, student } = res.data
        tokenRef.current = result.token

        // 已交过卷：直接进成功页，不再开卷
        if (result.alreadySubmitted) {
          setState((s) => ({
            ...s,
            busy: false,
            student,
            receipt: result.receipt ?? null,
            phase: 'submitted',
          }))
          return
        }

        await pullPaper(result.token, student)
      } catch (err) {
        setState((s) => ({ ...s, busy: false, error: (err as Error).message }))
      }
    },
    [pullPaper, source, state.meta],
  )

  const resumePaper = useCallback(async () => {
    const token = tokenRef.current
    const student = state.student
    if (token === null || student === null || state.paper !== null) return
    await pullPaper(token, student)
  }, [pullPaper, state.paper, state.student])

  const enterExam = useCallback(() => {
    // **没有试卷不许翻页**。翻了以后 App 渲染不出工作台（paper 为 null），会掉回首页，
    // 而待考页一卸载，它那个"每 3 秒补拉卷"的轮询也跟着停 → 永久卡在"正在连接"。
    // 复现条件：登录时还没到开考时刻（403 too-early），到点时拉卷轮询还没跑到。
    setState((s) =>
      s.phase === 'waiting' && s.paper !== null ? { ...s, phase: 'inExam', startedAt: new Date().toISOString() } : s,
    )
  }, [])

  const submit = useCallback(
    async (examState: ExamState, reason: 'manual' | 'timeup') => {
      const { paper, student, meta } = state
      if (paper === null || student === null || meta === null) {
        setState((s) => ({ ...s, error: '交卷失败：会话信息不全' }))
        return
      }
      setState((s) => ({ ...s, phase: 'submitting', busy: true, error: null }))
      try {
        // 交卷包从**内存**构建（内存是真相）；存档失败不影响这里
        const built = await buildSubmission({
          paper,
          paperSha256: meta.exam.paperSha256,
          studentId: student.studentId,
          name: student.name,
          state: examState,
          startedAt: state.startedAt ?? new Date().toISOString(),
          reason,
          policy: policyOf(paper),
        })
        const packed = packSubmission(built.pkg, built.contents)
        const res = await source().submit(tokenRef.current ?? '', packed)
        // 回执先落盘（永久保留），再清场；两步失败都不阻塞进成功页
        void saveReceipt(built.pkg.examId, res.data).catch(() => undefined)
        void clearExam(built.pkg.examId).catch(() => undefined)
        setState((s) => ({ ...s, busy: false, receipt: res.data, phase: 'submitted' }))
      } catch (err) {
        const message = err instanceof ApiFailure ? `交卷失败：${err.message}` : `交卷失败：${(err as Error).message}`
        setState((s) => ({ ...s, busy: false, phase: 'inExam', error: message }))
      }
    },
    [source, state],
  )

  const discardStale = useCallback(async (examId: string) => {
    try {
      await clearExam(examId)
    } catch {
      // 删不掉也把它从列表里去掉，别一直烦学生
    }
    setState((s) => ({ ...s, stale: s.stale.filter((item) => item.examId !== examId) }))
  }, [])

  const backToExam = useCallback(() => {
    setState((s) => ({ ...s, phase: 'inExam' }))
  }, [])

  /**
   * 心跳：考中/待考前每 10 秒问一次服务端。
   *
   * 三件事：反复校时（防长时间漂移）、收指令（提前收卷 / 公告）、
   * 将来还能查"服务端收到我的卷没有"（ACK 丢了时的补救）。
   *
   * **失败不打扰学生**：网络抖一下很正常，下一轮再看；真正要紧的是时间到自动交卷，
   * 那条路不依赖心跳。
   */
  useEffect(() => {
    if (state.phase !== 'inExam' && state.phase !== 'waiting') return
    const token = tokenRef.current
    if (token === null) return

    let stopped = false
    let lastNotice: string | null = null

    const tick = async (): Promise<void> => {
      try {
        const res = await source().heartbeat(token)
        if (stopped) return

        const nextOffset = offsetOf(res.sample)
        setState((s) => ({
          ...s,
          // 只在偏差明显时才改，否则倒计时会跟着网络抖动每 10 秒跳一下
          offsetMs: Math.abs(nextOffset - s.offsetMs) > 500 ? nextOffset : s.offsetMs,
        }))

        for (const command of res.data.commands) {
          if (command.type === 'force-submit') {
            setState((s) => (s.phase === 'inExam' ? { ...s, forceSubmitAt: new Date().toISOString() } : s))
          } else if (command.type === 'notice' && command.text !== lastNotice) {
            lastNotice = command.text
            setState((s) => ({ ...s, notice: command.text }))
          }
        }
      } catch {
        // 心跳失败静默：下一轮再说
      }
    }

    void tick()
    const timer = window.setInterval(() => void tick(), HEARTBEAT_MS)
    return () => {
      stopped = true
      window.clearInterval(timer)
    }
  }, [source, state.phase])

  return useMemo(
    () => ({ state, connect, login, enterExam, resumePaper, submit, discardStale, backToExam }),
    [state, connect, login, enterExam, resumePaper, submit, discardStale, backToExam],
  )
}

/** 试卷级策略与内置默认合并（题目级覆盖与本地调试覆盖还没做） */
export function policyOf(paper: Paper): ExamPolicy {
  return mergePolicy(paper.policy)
}
