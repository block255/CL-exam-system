/**
 * 会话状态机：从"连服务端"到"交卷成功页"。
 *
 * 状态与转移见 notes/design/客户端/流程与状态.md §2：
 *   home → login → waiting → inExam → submitting → submitted
 *
 * **锁定从进入登录页开始**（不是开考）——首页阶段不锁，否则连不上服务器就退不出来。
 * 本批只做状态与页面；本地持久化、断网重试、切屏记录留给下一批。
 */
import { useCallback, useMemo, useRef, useState } from 'react'
import type {
  ExamMeta,
  ExamPolicy,
  Paper,
  StaleSession,
  Student,
  SubmissionPackage,
  SubmitReceipt,
} from '@hust-exam/shared'
import { mergePolicy } from '@hust-exam/shared'
import { bestSample, isStarted, offsetOf } from './clock'
import { createMockSource, type PaperSource } from './source'
import { buildSubmission } from '../submission/build'
import { cachePaper, clearExam, pruneReceipts, saveReceipt, scanSessions } from './persist'
import type { ExamState } from '../state/exam'

export type Phase = 'home' | 'login' | 'waiting' | 'inExam' | 'submitting' | 'submitted'

export interface SessionState {
  phase: Phase
  /** 连接中 / 交卷中 */
  busy: boolean
  /** 给用户看的一次性错误 */
  error: string | null
  sourceLabel: string
  meta: ExamMeta | null
  student: Student | null
  paper: Paper | null
  receipt: SubmitReceipt | null
  /** 服务端时刻 = 本地时刻 + offsetMs */
  offsetMs: number
  /** 交卷前崩掉留下的残留（启动时扫出来的） */
  stale: StaleSession[]
  /** 进入考试页的时刻（交卷包里的 startedAt） */
  startedAt: string | null
}

export interface Session {
  state: SessionState
  /** 首页：连接服务端（拿元信息 + 校时） */
  connect(): Promise<void>
  /** 登录；成功后拉卷，并按时间决定去待考还是考试 */
  login(studentId: string, password: string): Promise<void>
  /** 待考页：到点了进考试（由页面定时调用） */
  enterExam(): void
  /** 交卷。需要当前作答状态，由调用方（考试页）给。 */
  submit(examState: ExamState, reason: 'manual' | 'timeup'): Promise<void>
  /** 丢弃一场残留（删它的存档与编译产物）*/
  discardStale(examId: string): Promise<void>
  /** 交卷失败后回到考试页（本批只有 mock，正常情况下用不到） */
  backToExam(): void
}

/** 校时采样几次；取 rtt 最小的那一次 */
const TIME_SAMPLES = 5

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
  }))

  const source = useCallback((): PaperSource => {
    if (sourceRef.current === null) sourceRef.current = createMockSource()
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
      // 扫残留 + 裁回执：两件都是"启动时的家务事"，失败不影响考试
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

  const login = useCallback(
    async (studentId: string, password: string) => {
      const meta = state.meta
      if (meta === null) {
        setState((s) => ({ ...s, error: '还没连上服务器' }))
        return
      }
      setState((s) => ({ ...s, busy: true, error: null }))
      const src = source()
      try {
        const res = await src.login(studentId, password)
        if (res.data.result.alreadySubmitted) {
          // 已交过卷：直接进成功页，不再开卷
          setState((s) => ({
            ...s,
            busy: false,
            student: res.data.student,
            receipt: res.data.result.receipt ?? null,
            phase: 'submitted',
          }))
          return
        }
        tokenRef.current = res.data.result.token
        const paper = await src.fetchPaper(res.data.result.token)
        // 试卷落盘（进考试页之前就写，崩溃后还能恢复）
        void cachePaper(paper.data.examId, paper.data).catch(() => undefined)
        setState((s) => {
          const next = { ...s, busy: false, student: res.data.student, paper: paper.data }
          // 已过开考时刻就直接进考试，否则先去待考页
          if (isStarted(paper.data.startAt, s.offsetMs)) {
            return { ...next, phase: 'inExam', startedAt: new Date().toISOString() }
          }
          return { ...next, phase: 'waiting' }
        })
      } catch (err) {
        setState((s) => ({ ...s, busy: false, error: (err as Error).message }))
      }
    },
    [source, state.meta],
  )

  const enterExam = useCallback(() => {
    setState((s) => (s.phase === 'waiting' ? { ...s, phase: 'inExam', startedAt: new Date().toISOString() } : s))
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
        const pkg: SubmissionPackage = await buildSubmission({
          paper,
          paperSha256: meta.exam.paperSha256,
          studentId: student.studentId,
          name: student.name,
          state: examState,
          startedAt: state.startedAt ?? new Date().toISOString(),
          reason,
          policy: policyOf(paper),
        })
        const res = await source().submit(tokenRef.current ?? '', pkg)
        // 回执先落盘（永久保留），再清场；两步失败都不阻塞进成功页
        void saveReceipt(pkg.examId, res.data).catch(() => undefined)
        void clearExam(pkg.examId).catch(() => undefined)
        setState((s) => ({ ...s, busy: false, receipt: res.data, phase: 'submitted' }))
      } catch (err) {
        // 交卷失败：回到考试页，学生还能再交一次（不做本地留存是下一批的事）
        setState((s) => ({ ...s, busy: false, phase: 'inExam', error: `交卷失败：${(err as Error).message}` }))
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

  return useMemo(
    () => ({ state, connect, login, enterExam, submit, backToExam, discardStale }),
    [state, connect, login, enterExam, submit, backToExam, discardStale],
  )
}

/** 试卷级策略与内置默认合并（题目级覆盖与本地调试覆盖还没做） */
export function policyOf(paper: Paper): ExamPolicy {
  return mergePolicy(paper.policy)
}
