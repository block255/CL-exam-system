/**
 * 会话状态机：从"连服务端"到"交卷成功页"。
 *
 * 状态与转移见 notes/design/客户端/流程与状态.md §2：
 *   home → login → waiting → inExam → submitting → submitted
 *   任何一屏都可能被服务端的场次状态打进 ended（老师收卷 / 时间到）
 *
 * **锁定从进入登录页开始**（不是开考）——首页阶段不锁，否则连不上服务器就退不出来。
 *
 * 三件"信息同步"的事都在这里，别散到页面里：
 *   1. 首页每 3 秒静默探一次服务端（只有两态，没有"连接中"）
 *   2. 登录页每 5 秒看一次场次状态（老师可能收卷）
 *   3. 待考/考试期每 10 秒一次心跳：校时 + 收指令 + 报位置 + 拿最新时间轴
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  DiscoveredServer,
  ExamInfo,
  ExamMeta,
  ExamPolicy,
  Paper,
  RunStatus,
  StaleSession,
  Student,
  SubmitReceipt,
} from '@hust-exam/shared'
import { policyOf } from '../policy/policy'
import { bestSample, isStarted, offsetOf, type TimeSample } from './clock'
import { PROBE_MS, shouldDropToHome, submitOfflineOf } from './connectivity'
import { flushBeforeLeaving } from './flush'
import { ApiFailure, createHttpSource } from './httpSource'
import { decideTarget } from './lan'
import { cachePaper, clearExam, pruneReceipts, saveReceipt, scanSessions } from './persist'
import { createSource } from './source'
import { buildSubmission } from '../submission/build'
import { packSubmission } from '../submission/package'
import { canDiscoverServers, discoverServersNearby, machineName, serverConfigUrl } from '../shell'
import type { ExamState } from '../state/exam'
import { heartbeatPlanOf, phaseOnEnded } from './heartbeat'

export type Phase = 'home' | 'login' | 'waiting' | 'inExam' | 'submitting' | 'submitted' | 'ended'

/**
 * 错误属于哪一屏。
 *
 * 以前只有一个 `error: string`，于是"交卷失败"会跑到公告横幅里去（App 里 `error ?? notice`），
 * 甩到不属于它的页面上。现在带上归属，页面各看各的。
 */
export interface ScopedError {
  scope: Phase
  text: string
}

/** 服务端在场次层面的状态（连上才有） */
export interface ServerState {
  name: string
  protocol: number
  status: RunStatus
}

/**
 * 交卷这一屏显示到哪一步了（**只影响 UI，不涉及正确性**）。
 *
 * `packing` 打包 / `waiting` 错峰等待 / `uploading` 正在传 / `retrying` 等下一次重试 /
 * `stuck` 已经超过 60 秒（后台继续重试，文案改成"请举手"）。
 */
export type SubmitStage = 'packing' | 'waiting' | 'uploading' | 'retrying' | 'stuck' | 'offline'

export interface SubmitProgress {
  stage: SubmitStage
  /** 错峰等待还剩几秒（只有 waiting 有意义）*/
  waitSec: number
  /** 第几次尝试（从 1 开始；0 = 还没发出去）*/
  attempt: number
  /** 距离下一次重试还有几秒（只有 retrying 有意义）*/
  retrySec: number
  /** 最后一次失败的原因，一句话 */
  detail: string | null
}

export interface SessionState {
  phase: Phase
  /** 连接中 / 登录中 / 交卷中 */
  busy: boolean
  /** 给用户看的一次性错误，**带归属** */
  error: ScopedError | null
  /** 卷源自称的名字（开发用 mock / 地址）。**界面不显示**，只进日志与排障 */
  sourceLabel: string
  /** 连上了才有。`null` = 当前连不上 */
  server: ServerState | null
  /** 第一次连上的时刻（首页显示） */
  connectedAt: string | null
  /** 最近一次连接失败（**界面不显示**：首页两态，原因归服务端与老师） */
  lastError: string | null
  lastErrorAt: string | null
  /** 场次信息。`idle` 时服务端不给，这里就是 null */
  exam: ExamInfo | null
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
  /** 服务端要求立刻交卷（应急提前收卷 / 场次已结束）；每次下发一个新时刻 */
  forceSubmitAt: string | null
  /** 服务端广播的一句话（如"还有 10 分钟"） */
  notice: string | null
  /** 交卷进度（只有在交卷这一屏才有值）*/
  submitProgress: SubmitProgress | null
}

export interface Session {
  state: SessionState
  /** 登录；之后拉卷，按时间决定去待考还是考试 */
  login(studentId: string, password: string): Promise<void>
  /** 待考页：到点了进考试（由页面定时调用） */
  enterExam(): void
  /** 还没拉到卷时（被 too-early 挡过），由待考页轮询重试 */
  resumePaper(): Promise<void>
  /**
   * 交卷。需要当前作答状态，由调用方（考试页）给。
   *
   * `debug` **只有 debug 版会传**：本地策略覆盖（并进 `policySnapshot`）与留痕
   * （`debugOverride`，见 ADR-041）。分发版里这个参数永远是 `undefined`。
   */
  submit(
    examState: ExamState,
    reason: 'manual' | 'timeup',
    debug?: { override: Partial<ExamPolicy>; overrideUsed: boolean; unlocked: boolean },
  ): Promise<void>
  /** 丢弃一场残留（删它的存档与编译产物） */
  discardStale(examId: string): Promise<void>
  /** 首页发现到的候选（同广播域里有多场考试时才非空） */
  candidates: DiscoveredServer[]
  /** 学生在列表里点了一台 */
  chooseServer(url: string): void
}

/** 精校时采样几次；取 rtt 最小的那一次 */
const TIME_SAMPLES = 5

/** 首页静默重试间隔：考前服务端大概率还没起，"等"是常态 */
const HOME_POLL_MS = 3_000

/** 登录页看场次状态的间隔：老师可能收卷，这一屏没有心跳 */
const LOGIN_POLL_MS = 5_000

/**
 * 交卷重试多久还没成功，就把文案升级成"请举手找监考"。
 *
 * 取 60 秒，跟服务端的**收卷完成线**同一个量级：过了那一刻老师随时可能按「回到首页」，
 * 服务一停再试也没用。到了这一步**不放弃重试**，只是让学生知道该举手了。
 */
const STUCK_AFTER_MS = 60_000

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, Math.max(0, ms)))
}

/**
 * 重试退避：1 / 2 / 4 / 8 秒封顶，每次再叠 0–1 秒随机抖动。
 *
 * **抖动是必须的**：全班同时失败、同时按 1 秒后重试，就是一次自制的重试风暴。
 * 封顶 8 秒而不是 30 秒，是为了跟 8 秒的错峰窗口同量级 —— 60 秒内能试满约 9 次。
 */
function backoffMs(attempt: number): number {
  return Math.min(8, 2 ** Math.max(0, attempt - 1)) * 1000 + Math.floor(Math.random() * 1000)
}

/** 把一次 meta 响应并进状态：服务端、场次、校时一起更新 */
function applyMeta(s: SessionState, meta: ExamMeta, sample: TimeSample): SessionState {
  const nextOffset = offsetOf(sample)
  return {
    ...s,
    server: { name: meta.serverName, protocol: meta.protocol, status: meta.status ?? 'ready' },
    exam: meta.exam ?? null,
    // 偏差不明显就不动它，否则倒计时会跟着网络抖动跳
    offsetMs: s.server === null || Math.abs(nextOffset - s.offsetMs) > 500 ? nextOffset : s.offsetMs,
  }
}

/** 心跳没带 `status` 时，用按时间算出来的 `phase` 顶（老服务端兼容） */
function statusOfHeartbeat(data: { status?: RunStatus; phase: 'before-start' | 'in-exam' | 'ended' }): RunStatus {
  if (data.status !== undefined) return data.status
  return data.phase === 'ended' ? 'ended' : data.phase === 'in-exam' ? 'running' : 'ready'
}

export function useSession(): Session {
  /**
   * 首页先发现、再决定连谁（契约 §11）。`targetUrl === null` = 还在找。
   *
   * **浏览器里没有这条通道**：`canDiscover` 为假，`targetUrl` 一直是 null，
   * 走 `createSource()` 的老路（`?server=` / `VITE_SERVER_URL` / 开发用 mock），
   * 行为与加发现之前完全一致。
   */
  const configUrl = serverConfigUrl()
  const canDiscover = canDiscoverServers()
  const [candidates, setCandidates] = useState<DiscoveredServer[]>([])
  const [targetUrl, setTargetUrl] = useState<string | null>(null)
  // 地址变了就换卷源；null 时用老逻辑（浏览器/开发）
  const source = useMemo(
    () => (targetUrl === null ? createSource() : createHttpSource(targetUrl)),
    [targetUrl],
  )

  const tokenRef = useRef<string | null>(null)
  /** 最近一次"服务还在"的时刻（连接探测成功）：算断了多久用 */
  const lastOkAtRef = useRef<number>(Date.now())
  /** 交卷循环的代号：回首页/重新登录时加一，在飞的循环看到号变了就停 */
  const submitEpochRef = useRef(0)
  /**
   * 收尾要用的两件事：**哪一场**、**交没交过**。
   *
   * 回首页与"被老师踢"都会先把 state 清掉，那时再读 `state.exam` 已经晚了，所以提前记一份。
   * 交过卷 → 存档没用了（回执在 `receipts\`），可以删；没交卷 → 留着恢复作答。
   */
  const leaveRef = useRef<{ examId: string | null; submitted: boolean }>({ examId: null, submitted: false })

  const [state, setState] = useState<SessionState>(() => ({
    phase: 'home',
    busy: false,
    error: null,
    sourceLabel: source.label,
    server: null,
    connectedAt: null,
    lastError: null,
    lastErrorAt: null,
    exam: null,
    student: null,
    paper: null,
    receipt: null,
    offsetMs: 0,
    stale: [],
    startedAt: null,
    forceSubmitAt: null,
    notice: null,
    submitProgress: null,
  }))

  useEffect(() => {
    leaveRef.current = { examId: state.exam?.examId ?? null, submitted: state.receipt !== null }
  }, [state.exam, state.receipt])

  /**
   * 离开这场考试的收尾：停掉学生程序/调试/语言服务，再视情况删存档。
   *
   * 失败**不吞**：日志留一笔、2 秒后重试一次。引擎那边已经对"删不掉"做过重试
   * （[`本地存储.md`](../../notes/design/客户端/本地存储.md) §2、`engine/src/teardown.ts`），
   * 这里兜的是 RPC 本身出问题。
   */
  const releaseExam = useCallback((examId: string, mode: 'clear' | 'keep'): void => {
    const run = (attempt: number): void => {
      void clearExam(examId, mode).catch((err: unknown) => {
        const why = err instanceof Error ? err.message : String(err)
        if (attempt >= 2) {
          console.warn(`[app] 收尾失败（${mode}）：${why}`)
          return
        }
        console.warn(`[app] 收尾失败（${mode}），2 秒后重试：${why}`)
        window.setTimeout(() => run(attempt + 1), 2000)
      })
    }
    run(1)
  }, [])

  // ── 精校时 ────────────────────────────────────────────
  //
  // 首页那 3 秒轮询只采单样本（够判断"连上了"，不值得为它连打 5 个请求）。
  // 真正要用的精度在**登录之后**补一次（契约 §9）。
  const preciseOffset = useCallback(async (): Promise<number | null> => {
    const samples: TimeSample[] = []
    for (let i = 0; i < TIME_SAMPLES; i += 1) {
      try {
        samples.push((await source.fetchMeta()).sample)
      } catch {
        break
      }
    }
    const best = bestSample(samples)
    return best === null ? null : offsetOf(best)
  }, [source])

  /**
   * 拉卷。
   *
   * 被 403 `too-early` 挡回来时进待考页（不是报错）——待考页只需要场次信息就能画，
   * 等窗口开了再由 `resumePaper()` 补拉。
   */
  const pullPaper = useCallback(
    async (token: string, student: Student, offset?: number | null): Promise<void> => {
      try {
        const paper = await source.fetchPaper(token)
        // 试卷落盘：崩溃后还能恢复
        void cachePaper(paper.data.examId, paper.data).catch(() => undefined)
        setState((s) => {
          const offsetMs = offset ?? s.offsetMs
          const next = { ...s, busy: false, student, paper: paper.data, error: null, offsetMs }
          // 开考与否看**场次**的时刻（meta 与心跳写回），不看卷——卷里已经没有时间轴了（ADR-030）
          const startAt = s.exam === null ? null : s.exam.startAt
          return startAt !== null && isStarted(startAt, offsetMs)
            ? { ...next, phase: 'inExam' as const, startedAt: new Date().toISOString() }
            : { ...next, phase: 'waiting' as const }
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
        if (failure.code === 'exam-ended') {
          setState((s) => ({ ...s, busy: false, student, phase: 'ended', error: null }))
          return
        }
        setState((s) => ({ ...s, busy: false, error: { scope: s.phase, text: failure.message } }))
      }
    },
    [source],
  )

  const login = useCallback(
    async (studentId: string, password: string) => {
      setState((s) => ({ ...s, busy: true, error: null }))
      try {
        const res = await source.login({ studentId, password, machineName: machineName() })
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

        await pullPaper(result.token, student, await preciseOffset())
      } catch (err) {
        const failure = err as ApiFailure
        // 服务端说"还没发布"：退回首页等着（登录框不该在这里）
        if (failure.code === 'not-ready') {
          setState((s) => ({
            ...s,
            busy: false,
            phase: 'home',
            server: null,
            lastError: failure.message,
            lastErrorAt: new Date().toISOString(),
          }))
          return
        }
        if (failure.code === 'exam-ended') {
          setState((s) => ({ ...s, busy: false, phase: 'ended' }))
          return
        }
        setState((s) => ({ ...s, busy: false, error: { scope: 'login', text: failure.message } }))
      }
    },
    [preciseOffset, pullPaper, source],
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

  /** 被服务端吊销了会话：先落盘，再回登录页。老师踢人和"在别处登录"都走这条。 */
  const kickToLogin = useCallback(async (text: string) => {
    await flushBeforeLeaving()
    // 会话被吊销也要把机器收干净：程序与语言服务不跟着页面走。
    // 用 `keep`——学生可能被老师放回来重新登录，作答还要能接着。
    const leaving = leaveRef.current
    if (leaving.examId !== null) releaseExam(leaving.examId, 'keep')
    tokenRef.current = null
    setState((s) => ({
      ...s,
      phase: 'login',
      busy: false,
      student: null,
      paper: null,
      receipt: null,
      forceSubmitAt: null,
      notice: null,
      error: { scope: 'login', text },
    }))
  }, [releaseExam])

  /**
   * 回首页（把整场会话清掉）。
   *
   * 用在"服务没了"：待考 5 秒、考试 30 秒、成功页/结束页 10 秒（见 `connectivity.ts`）。
   * 答案每 2 秒已落盘，学生重新登录可以恢复；机房同一台机器要留给下一班。
   */
  const backHome = useCallback(() => {
    // 交过卷 → 连存档一起删；没交卷 → 只停进程、留着让它能在重新登录后恢复
    const leaving = leaveRef.current
    if (leaving.examId !== null) releaseExam(leaving.examId, leaving.submitted ? 'clear' : 'keep')
    tokenRef.current = null
    lastOkAtRef.current = Date.now()
    setState((s) => ({
      ...s,
      phase: 'home',
      busy: false,
      error: null,
      server: null,
      connectedAt: null,
      lastError: null,
      lastErrorAt: null,
      exam: null,
      student: null,
      paper: null,
      receipt: null,
      startedAt: null,
      forceSubmitAt: null,
      notice: null,
      submitProgress: null,
    }))
  }, [releaseExam])

  /**
   * 交卷：**锁 UI 即时 → 从内存打包 → 错峰等待 → 上传 → 失败自动重试**。
   *
   * 学生这一屏只看得到进度，**没有按钮可点**：要不要重试由程序决定，由不得他
   * （`客户端/流程与状态.md` §6.2/6.3）。
   */
  const submit = useCallback(
    async (
      examState: ExamState,
      reason: 'manual' | 'timeup',
      debug?: { override: Partial<ExamPolicy>; overrideUsed: boolean; unlocked: boolean },
    ) => {
      const { paper, student, exam } = state
      if (paper === null || student === null || exam === null) {
        setState((s) => ({ ...s, error: { scope: 'inExam', text: '交卷失败：会话信息不全' } }))
        return
      }

      // 每次交卷一个编号：页面卸载或回首页之后，还在飞的循环认这个号停下
      submitEpochRef.current += 1
      const epoch = submitEpochRef.current
      const alive = (): boolean => submitEpochRef.current === epoch

      setState((s) => ({
        ...s,
        phase: 'submitting',
        busy: true,
        error: null,
        submitProgress: { stage: 'packing', waitSec: 0, attempt: 0, retrySec: 0, detail: null },
      }))

      // 交卷包从**内存**构建（内存是真相）；存档失败不影响这里。
      // 必须在锁 UI 的这一刻就打：错峰等待期间学生已经不能再改答案了。
      const built = await buildSubmission({
        paper,
        paperSha256: exam.paperSha256,
        studentId: student.studentId,
        name: student.name,
        state: examState,
        startedAt: state.startedAt ?? new Date().toISOString(),
        reason,
        // 交卷时没有"当前题目"的概念，所以按试卷级算；debug 版的本地覆盖压在最上面。
        // 这里**必须**用 `policy/policy.ts` 那一份：另写一份就会出现
        // "面板显示的和交上去的不一样"（以前这里确实有两份）
        policy: policyOf(paper, null, debug?.override).policy,
        debugOverride:
          debug !== undefined && (debug.overrideUsed || debug.unlocked)
            ? { policy: debug.overrideUsed, unlocked: debug.unlocked }
            : undefined,
      })
      const packed = packSubmission(built.pkg, built.contents)
      if (!alive()) return

      // 错峰：只有"时间到自动交卷"才抖；学生自己点交卷是立即发
      const jitterSec = reason === 'timeup' ? Math.max(0, exam.autosubmitJitterSec) : 0
      if (jitterSec > 0) {
        const until = Date.now() + Math.floor(Math.random() * jitterSec * 1000)
        while (alive() && Date.now() < until) {
          const left = Math.max(1, Math.ceil((until - Date.now()) / 1000))
          setState((s) =>
            s.submitProgress === null ? s : { ...s, submitProgress: { ...s.submitProgress, stage: 'waiting', waitSec: left } },
          )
          await sleep(Math.min(250, until - Date.now()))
        }
      }
      if (!alive()) return

      const firstTryAt = Date.now()
      let attempt = 0
      let detail: string | null = null
      /** 从什么时候开始"连续连不上"（服务答了话就清掉）*/
      let offlineSince: number | null = null

      const succeed = (receipt: SubmitReceipt): void => {
        // 回执先落盘（永久保留），再收尾；两步失败都不阻塞进成功页
        void saveReceipt(built.pkg.examId, receipt).catch(() => undefined)
        releaseExam(built.pkg.examId, 'clear')
        setState((s) => ({ ...s, busy: false, receipt, phase: 'submitted', submitProgress: null }))
      }

      for (;;) {
        attempt += 1
        const stage: SubmitStage = Date.now() - firstTryAt >= STUCK_AFTER_MS ? 'stuck' : 'uploading'
        setState((s) =>
          s.submitProgress === null ? s : { ...s, submitProgress: { stage, waitSec: 0, attempt, retrySec: 0, detail } },
        )

        try {
          const res = await source.submit(tokenRef.current ?? '', packed)
          if (!alive()) return
          succeed(res.data)
          return
        } catch (err) {
          if (!alive()) return
          const failure = err instanceof ApiFailure ? err : null

          // 已经收过了 → 按成功处理（幂等：服务端给的是同一张回执）
          if (failure !== null && failure.code === 'already-submitted' && failure.receipt !== undefined) {
            succeed(failure.receipt)
            return
          }
          // 会话没了 → 回登录页（和心跳同一套处理）
          if (failure !== null && failure.code === 'token-revoked') {
            await kickToLogin('该学号已在另一处登录，请重新登录后继续')
            return
          }

          detail = failure === null ? (err as Error).message : failure.message

          // 服务答了话（任何 HTTP 层的拒绝）就当它还活着；只有"连不上"才计时
          if (failure !== null && failure.code === 'network') {
            if (offlineSince === null) offlineSince = Date.now()
          } else {
            offlineSince = null
          }

          // 连续 30 秒连不上 = 服务已关闭。这份卷已经交不上了，回首页把机器让出来
          // （场次 ended 之后登录会被 403 挡住，所以这不是"放弃一次还有的机会"）
          if (submitOfflineOf(offlineSince === null ? 0 : Date.now() - offlineSince) === 'give-up') {
            backHome()
            return
          }

          // 这两类重试也没用：停下来让人找监考（卷子还在本机，别把他晾在答题页）
          if (failure !== null && (failure.code === 'too-large' || failure.code === 'unauth')) {
            setState((s) => ({
              ...s,
              busy: false,
              submitProgress: s.submitProgress === null ? null : { ...s.submitProgress, stage: 'stuck', detail },
            }))
            return
          }

          // 网络 / 5xx：退避 + 抖动再来一次
          const until = Date.now() + backoffMs(attempt)
          while (alive() && Date.now() < until) {
            const left = Math.max(1, Math.ceil((until - Date.now()) / 1000))
            const offlineMs = offlineSince === null ? 0 : Date.now() - offlineSince
            const offline = submitOfflineOf(offlineMs)
            const stuck = Date.now() - firstTryAt >= STUCK_AFTER_MS
            const stage: SubmitStage = offline === 'warn' ? 'offline' : stuck ? 'stuck' : 'retrying'
            setState((s) =>
              s.submitProgress === null
                ? s
                : { ...s, submitProgress: { stage, waitSec: 0, attempt, retrySec: left, detail } },
            )
            await sleep(Math.min(250, until - Date.now()))
          }
        }
      }
    },
    [backHome, kickToLogin, releaseExam, source, state],
  )

  const discardStale = useCallback(async (examId: string) => {
    try {
      await clearExam(examId)
    } catch {
      // 删不掉也把它从列表里去掉，别一直烦学生
    }
    setState((s) => ({ ...s, stale: s.stale.filter((item) => item.examId !== examId) }))
  }, [])

  // ── 首页：先发现、再连；连不上继续发现（界面规格 §12）──────
  //
  // 两态：等待 / 多场列表。**不显示地址、不显示失败原因**——原因归服务端与老师。
  useEffect(() => {
    if (state.phase !== 'home') return
    let stopped = false

    const tick = async (): Promise<void> => {
      // 还没有目标：先发现一轮（浏览器里没有这条通道，直接走下面的 fetchMeta）
      if (canDiscover && targetUrl === null) {
        const servers = await discoverServersNearby()
        if (stopped) return
        const decision = decideTarget(configUrl, servers)
        if (decision.kind === 'wait') {
          setCandidates([])
          return
        }
        if (decision.kind === 'choose') {
          setCandidates(decision.servers)
          return
        }
        setCandidates([])
        setTargetUrl(decision.url)
        return
      }

      try {
        const res = await source.fetchMeta()
        if (stopped) return
        setState((s) => {
          if (s.phase !== 'home') return s
          const next = applyMeta(s, res.data, res.sample)
          const status = next.server?.status ?? 'idle'
          const connectedAt = next.connectedAt ?? new Date().toISOString()
          if (status === 'ended') return { ...next, connectedAt, phase: 'ended' as const, lastError: null }
          // 连上了但还没发布（或服务端没给场次）：停在这里等老师
          if (status === 'idle' || next.exam === null) return { ...next, connectedAt, lastError: null }
          return { ...next, connectedAt, phase: 'login' as const, lastError: null }
        })
      } catch {
        if (stopped) return
        // 连不上：丢掉目标回"发现"（服务器 IP 变了也能自己找回来）
        if (canDiscover) {
          setTargetUrl(null)
          setCandidates([])
        }
        setState((s) => (s.phase !== 'home' ? s : { ...s, server: null, lastError: null, lastErrorAt: null }))
      }
    }

    void tick()
    const timer = window.setInterval(() => void tick(), HOME_POLL_MS)
    return () => {
      stopped = true
      window.clearInterval(timer)
    }
  }, [canDiscover, configUrl, source, state.phase, targetUrl])

  // ── 登录页：每 5 秒看一次场次状态 ──────────────────────
  //
  // 站在登录页的学生还没登录，心跳没起来，没有别的通路能知道老师已经收卷了。
  useEffect(() => {
    if (state.phase !== 'login') return
    let stopped = false

    const tick = async (): Promise<void> => {
      try {
        const res = await source.fetchMeta()
        if (stopped) return
        setState((s) => {
          if (s.phase !== 'login') return s
          const next = applyMeta(s, res.data, res.sample)
          const status = next.server?.status ?? 'idle'
          if (status === 'ended') return { ...next, phase: 'ended' as const }
          // 被"撤销发布"打回未就绪：退回首页等老师，别把登录框留在那儿
          if (status === 'idle' || next.exam === null) return { ...next, phase: 'home' as const }
          return next
        })
      } catch (err) {
        if (stopped) return
        // **连不上就退回首页**（2026-11-15 修）：登录页原本对失败是静默的，于是服务端停了
        // 之后它就钉在登录页上——点登录只会得到一句 Failed to fetch，学生不知道发生了什么。
        // 退回首页是安全的：首页本来就有「未连接」态，而且每 3 秒自己重试，服务一回来就自动进登录页。
        setState((s) =>
          s.phase !== 'login'
            ? s
            : { ...s, phase: 'home' as const, server: null, lastError: (err as Error).message },
        )
      }
    }

    const timer = window.setInterval(() => void tick(), LOGIN_POLL_MS)
    return () => {
      stopped = true
      window.clearInterval(timer)
    }
  }, [source, state.phase])

  // ── 心跳：按阶段表发（`heartbeat.ts`）─────────────────────
  //
  // 四件事：校时（防长时间漂移）、收指令（提前收卷 / 公告）、报位置（进没进答题页 /
  // 在不在交卷）、拿最新时间轴（老师"强制开始"只改 startAt，靠这条通路传下来）。
  //
  // **哪个阶段发是查表的**，不在这里写 `||`：2026-11-16 交卷期间漏了心跳，
  // 服务端 30 秒后就把正在交卷的人判成离线。表配了"不能漏阶段"的测试。
  //
  // **网络失败不打扰学生**：抖一下很正常，下一轮再看。
  // 唯一必须让人知道的是 401 `token-revoked`——会话没了，继续答也没意义。
  useEffect(() => {
    const plan = heartbeatPlanOf(state.phase)
    if (plan.everyMs === null) return
    const token = tokenRef.current
    if (token === null) return

    // 效果随 phase 重建：**进入这个阶段就先打一拍**，不等 10 秒节拍。
    // 错峰窗口 8 秒 + 上传 0.3 秒，整个交卷过程可能短于一次心跳。
    const phaseAtStart = state.phase
    const push = { entered: plan.entered, submitting: plan.submitting }
    let stopped = false
    let lastNotice: string | null = null

    const tick = async (): Promise<void> => {
      try {
        const res = await source.heartbeat(token, { ...push, machineName: machineName() })
        if (stopped) return
        const data = res.data
        const status = statusOfHeartbeat(data)
        const nextOffset = offsetOf(res.sample)

        setState((s) => {
          // 这一拍发出时是哪个阶段，回来时还得是它 —— 否则拿到的是过期结论
          if (s.phase !== phaseAtStart) return s
          const next: SessionState = {
            ...s,
            server: s.server === null ? null : { ...s.server, status },
            exam:
              s.exam === null
                ? null
                : {
                    ...s.exam,
                    startAt: data.startAt ?? s.exam.startAt,
                    endAt: data.endAt ?? s.exam.endAt,
                  },
            offsetMs: Math.abs(nextOffset - s.offsetMs) > 500 ? nextOffset : s.offsetMs,
          }

          if (status !== 'ended') return next
          // 考试中：复用"立刻交卷"那条路（锁 UI + 从内存打包上传）
          if (next.phase === 'inExam') {
            return { ...next, forceSubmitAt: next.forceSubmitAt ?? new Date().toISOString() }
          }
          // **交卷中不能跳结束页**：收尾归交卷流程（成功 → submitted）
          const endPhase = phaseOnEnded(next.phase)
          return endPhase === null ? next : { ...next, phase: endPhase }
        })

        for (const command of data.commands) {
          if (command.type === 'force-submit') {
            setState((s) => (s.phase === 'inExam' ? { ...s, forceSubmitAt: new Date().toISOString() } : s))
          } else if (command.type === 'notice' && command.text !== lastNotice) {
            // 服务端每条心跳都带当前公告；**空串 = 撤下**（老师清空后再发）。
            // 以前"没有就不发"，于是撤下只停了推送，客户端那条旧横幅永远留着。
            lastNotice = command.text
            setState((s) => ({ ...s, notice: command.text === '' ? null : command.text }))
          }
        }
      } catch (err) {
        if (stopped) return
        if (err instanceof ApiFailure && err.code === 'token-revoked') {
          await kickToLogin('该学号已在另一处登录，请重新登录后继续')
        }
        // 其它失败静默：下一轮再说
      }
    }

    void tick()
    const timer = window.setInterval(() => void tick(), plan.everyMs)
    return () => {
      stopped = true
      window.clearInterval(timer)
    }
  }, [kickToLogin, source, state.phase])

  // ── 连接感知：所有阶段共用一套"服务还在不在" ──────────────
  //
  // 探测打 `/api/meta`（**不碰 presence**）；心跳继续管校时/指令/位置/时间轴。
  // 断了怎么办按阶段查表（`connectivity.ts`），不许再在页面里各写一个定时器。
  const currentExamId = state.exam?.examId ?? null
  useEffect(() => {
    const phase = state.phase
    const probeMs = PROBE_MS[phase]
    if (probeMs === null) return

    let stopped = false
    lastOkAtRef.current = Date.now()

    const tick = async (): Promise<void> => {
      try {
        const res = await source.fetchMeta()
        if (stopped) return
        lastOkAtRef.current = Date.now()
        // 终局页：服务回到 idle / 换了场次 → 立刻回首页，别让下一班同学看到上一班的回执
        if (phase === 'submitted' || phase === 'ended') {
          const next = res.data.exam?.examId ?? null
          if (next === null || next !== currentExamId) backHome()
        }
      } catch {
        if (stopped) return
        if (shouldDropToHome(phase, Date.now() - lastOkAtRef.current)) backHome()
      }
    }

    void tick()
    const timer = window.setInterval(() => void tick(), probeMs)
    return () => {
      stopped = true
      window.clearInterval(timer)
    }
  }, [backHome, currentExamId, source, state.phase])

  // 连上之后做一次启动家务：扫残留、裁回执。两件事失败都不影响考试。
  const housekeeping = useRef(false)
  useEffect(() => {
    if (state.server === null || housekeeping.current) return
    housekeeping.current = true
    void scanSessions()
      .then((stale) => setState((s) => ({ ...s, stale })))
      .catch(() => undefined)
    void pruneReceipts(20).catch(() => undefined)
  }, [state.server])

  /** 首页列表里点了一台：认下它，下一轮直接连 */
  const chooseServer = useCallback((url: string) => {
    setCandidates([])
    setTargetUrl(url)
  }, [])

  return useMemo(
    () => ({ state, login, enterExam, resumePaper, submit, discardStale, candidates, chooseServer }),
    [state, login, enterExam, resumePaper, submit, discardStale, candidates, chooseServer],
  )
}
