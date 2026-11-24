/**
 * 卷源：客户端从哪拿试卷、往哪交卷。
 *
 * 两个实现：`httpSource`（真服务端）与 `mock`（本地假卷，只在开发模式）。
 * 接口照 `契约/通信协议.md` 定，状态机与页面只认这个接口。
 */
import type {
  ExamInfo,
  ExamMeta,
  HeartbeatPush,
  HeartbeatResult,
  LoginResult,
  Paper,
  RunStatus,
  Student,
  SubmitReceipt,
} from '@hust-exam/shared'
import { mockPaper, mockStudent } from '../mock/paper'
import type { TimeSample } from './clock'
import { ApiFailure, createHttpSource } from './httpSource'

/** 一次请求的结果：数据 + 校时样本 */
export interface Fetched<T> {
  data: T
  sample: TimeSample
}

export interface SubmitPayload {
  /** 打好的提交包（zip）——服务端原样落盘，不解包 */
  zip: Uint8Array
  /** 幂等键，同时放请求头 */
  submissionId: string
}

/** 登录要带的东西。`machineName` 只有桌面壳里才有（浏览器拿不到主机名）。 */
export interface LoginInput {
  studentId: string
  password: string
  machineName?: string
}

export interface PaperSource {
  /** 给人看的名字，首页显示 */
  readonly label: string
  /** 只给元信息，**不含题目** */
  fetchMeta(): Promise<Fetched<ExamMeta>>
  login(input: LoginInput): Promise<Fetched<{ result: LoginResult; student: Student }>>
  fetchPaper(token: string): Promise<Fetched<Paper>>
  submit(token: string, payload: SubmitPayload): Promise<Fetched<SubmitReceipt>>
  /**
   * 心跳：校时 + 取服务端指令（提前收卷 / 公告）+ 报位置 + 拿最新时间轴。
   * 待考期与考试期每 10 秒一次（见 客户端/流程与状态.md §4.3）。
   */
  heartbeat(token: string, push?: HeartbeatPush): Promise<Fetched<HeartbeatResult>>
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms))
}

/** 造一个像真的校时样本：本地时刻与服务端时刻一致（mock 不做时钟偏移） */
function sampled<T>(data: T, rttMs: number): Fetched<T> {
  const now = Date.now()
  return { data, sample: { t0: now - rttMs, serverMs: now, rttMs } }
}

/** 默认服务端地址：**不要写 localhost**，它可能解析成 IPv6 的 ::1 而服务端只听 IPv4 */
const DEFAULT_SERVER_URL = 'http://127.0.0.1:8080'

/**
 * 服务端地址从哪来。
 *
 * **桌面壳里不归这里管**：主进程先发现（UDP 广播），发现到的地址经 preload 交给
 * `useSession`，由它直接 `createHttpSource(url)`（契约 §11）。
 * 这个函数只负责**浏览器/开发态**的两条老路：`?server=` 与 `VITE_SERVER_URL`。
 */
export function serverUrl(): string {
  if (typeof window !== 'undefined') {
    const fromQuery = new URLSearchParams(window.location.search).get('server')
    if (fromQuery !== null && fromQuery !== '') return fromQuery
  }
  const fromEnv = import.meta.env.VITE_SERVER_URL as string | undefined
  return fromEnv !== undefined && fromEnv !== '' ? fromEnv : DEFAULT_SERVER_URL
}

/**
 * 选哪个卷源。
 *
 * 开发默认用 mock（不用起服务端就能调界面），加 `?source=http` 连真服务端。
 * 正式构建默认 http。**mock 那段不会进分发版**（编译期按 DEV 决定）。
 */
export function createSource(): PaperSource {
  const override = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('source') : null
  const mode = override ?? (import.meta.env.DEV ? 'mock' : 'http')
  return mode === 'http' ? createHttpSource(serverUrl()) : createMockSource()
}

export interface MockSourceOptions {
  /** 开局延迟多少秒（> 0 时能看到待考页）。也可以用 `?wait=20` 覆盖 */
  startDelaySec?: number
  /** 考试时长（分钟），只在 startDelaySec > 0 时有意义 */
  durationMin?: number
  /** 模拟一次连接失败，用来验"连不上怎么办" */
  failFirstConnect?: boolean
  /** 起始场次状态，默认 `ready`（到点自然转 `running`）。`idle` 时连 `exam` 都不给 */
  status?: RunStatus
  /** 第 N 次心跳起返回 401 `token-revoked`；给 `'submit'` 则交卷时返回 */
  revoke?: number | 'submit'
}

/**
 * 开发用的卷源：不联网，读 `mock/paper.ts`。
 *
 * **它不会进分发版**：真机上卷源是 http，这段只有开发模式才 import。
 *
 * 验状态机用的查询参数（都能叠加）：
 *
 * ```
 * ?wait=20           20 秒后才开考 → 看得到待考页
 * ?remain=1.5        还剩 1.5 分钟结束 → 验时间到自动交卷
 * ?status=idle       场次未发布 → 首页停在"尚未收到考试信息"
 * ?status=ended      场次已结束 → 结束页
 * ?status=running    一上来就是"已开考"（不等 startAt）
 * ?jump=10           10 秒后把 startAt 提前到此刻 → 验"强制开始考试"靠心跳传下来
 * ?revoke=3          第 3 次心跳起 401 token-revoked → 验被顶下线
 * ?revoke=submit     交卷时 401 token-revoked → 验交卷遇 401
 * ```
 */
export function createMockSource(options: MockSourceOptions = {}): PaperSource {
  const query = new URLSearchParams(window.location.search)
  const waitParam = Number(query.get('wait') ?? '')
  const startDelaySec = Number.isFinite(waitParam) && query.has('wait') ? waitParam : (options.startDelaySec ?? 0)
  const durationMin = options.durationMin ?? 120
  // 开发便利：`?remain=1.5` 表示"从现在起还剩 1.5 分钟结束"，用来验时间到自动交卷
  const remainParam = Number(query.get('remain') ?? '')
  const remainMin = query.has('remain') && Number.isFinite(remainParam) ? remainParam : null

  const statusRaw = query.get('status') ?? options.status ?? 'ready'
  const initialStatus: RunStatus =
    statusRaw === 'idle' || statusRaw === 'running' || statusRaw === 'ended' ? statusRaw : 'ready'

  const revokeRaw = query.get('revoke') ?? options.revoke
  const revoke: number | 'submit' | null =
    revokeRaw === 'submit'
      ? 'submit'
      : revokeRaw === undefined || !(Number(revokeRaw) > 0)
        ? null
        : Number(revokeRaw)

  // 场次的时刻由 mock 自己算（卷里没有时间轴，ADR-030）。
  // 默认模拟"30 分钟前已开考、还剩 90 分钟"，这样示例永远处在可考状态。
  const startMs = Date.now() + startDelaySec * 1000
  const endMs =
    remainMin !== null
      ? Date.now() + remainMin * 60_000
      : startDelaySec > 0
        ? startMs + durationMin * 60_000
        : Date.now() + 90 * 60_000
  const startAt = new Date(
    startDelaySec > 0 ? startMs : Date.now() - 30 * 60_000,
  ).toISOString()
  const endAt = new Date(endMs).toISOString()

  // 模拟老师按「强制开始考试」：到点把 startAt 改成本刻（只改这一个值，endAt 不动）
  const jumpParam = Number(query.get('jump') ?? '')
  const jumpAt = query.has('jump') && Number.isFinite(jumpParam) ? Date.now() + jumpParam * 1000 : null
  const hasJumped = (): boolean => jumpAt !== null && Date.now() >= jumpAt
  let forcedStartAt: string | null = null
  const currentStartAt = (): string => {
    if (!hasJumped()) return startAt
    if (forcedStartAt === null) forcedStartAt = new Date().toISOString()
    return forcedStartAt
  }

  /** 场次状态：`idle` / 手工 `ended` / 手工 `running` 不受时间影响，其余按时间推进 */
  const statusNow = (): RunStatus => {
    if (initialStatus !== 'ready') return initialStatus
    if (hasJumped()) return 'running'
    const now = Date.now()
    if (now > endMs) return 'ended'
    return now >= startMs ? 'running' : 'ready'
  }

  const examInfo = (): ExamInfo => ({
    examId: mockPaper.examId,
    title: mockPaper.title,
    startAt: currentStartAt(),
    endAt,
    // mock 的试卷没有真实文件字节，给个固定占位；真服务端会给真哈希
    paperSha256: 'mock-paper-sha256',
    questionCount: mockPaper.sections.reduce((n, s) => n + s.questions.length, 0),
    sectionCount: mockPaper.sections.length,
    policySummary: {
      compile: true,
      run: true,
      test: true,
      hint: false,
      debug: false,
    },
    autosubmitJitterSec: 0,
  })

  const label = '开发用模拟服务端'

  /** 服务端在 `idle` 时不发 `exam` 块——mock 也照这个来，否则测不出首页那段文案 */
  const metaNow = (): ExamMeta => {
    const status = statusNow()
    return { serverName: label, protocol: 1, status, ...(status === 'idle' ? {} : { exam: examInfo() }) }
  }

  let connectAttempts = 0
  let heartbeats = 0

  return {
    label,

    async fetchMeta() {
      await delay(600)
      connectAttempts += 1
      if (options.failFirstConnect === true && connectAttempts === 1) {
        throw new ApiFailure('network', '连接被拒绝（ECONNREFUSED，模拟）')
      }
      return sampled(metaNow(), 12)
    },

    async login({ studentId, password }) {
      await delay(400)
      if (studentId.trim() === '') throw new ApiFailure('bad-request', '学号不能为空')
      if (password.trim() === '') throw new ApiFailure('bad-request', '密码不能为空')
      const status = statusNow()
      if (status === 'idle') throw new ApiFailure('not-ready', '本场考试尚未安排')
      if (status === 'ended') throw new ApiFailure('exam-ended', '本场考试已结束')
      const student: Student = { studentId: studentId.trim(), name: mockStudent.name }
      const result: LoginResult = { token: 'mock-token', student, alreadySubmitted: false }
      return sampled({ result, student }, 10)
    },

    async fetchPaper() {
      await delay(300)
      if (statusNow() === 'ended') throw new ApiFailure('exam-ended', '本场考试已结束')
      // 卷里没有时间轴：时刻只从 meta / 心跳来（ADR-030）
      return sampled({ ...mockPaper }, 8)
    },

    async submit(_token, payload) {
      await delay(900)
      if (revoke === 'submit') throw new ApiFailure('token-revoked', '该学号已在另一处登录')
      const receipt: SubmitReceipt = {
        receiptId: `r-${payload.submissionId.slice(0, 8)}`,
        submissionId: payload.submissionId,
        receivedAt: new Date().toISOString(),
        late: false,
      }
      return sampled(receipt, 14)
    },

    /** mock 没有"老师"在投文件，所以永远没有指令；但状态与时间轴照发，验状态机用 */
    async heartbeat(_token, _push) {
      await delay(20)
      heartbeats += 1
      if (typeof revoke === 'number' && heartbeats >= revoke) {
        throw new ApiFailure('token-revoked', '该学号已在另一处登录（模拟）')
      }
      const status = statusNow()
      return sampled<HeartbeatResult>(
        {
          status,
          startAt: currentStartAt(),
          phase: status === 'ready' ? 'before-start' : status === 'ended' ? 'ended' : 'in-exam',
          endAt,
          received: false,
          commands: [],
          autosubmitJitterSec: 0,
        },
        6,
      )
    },
  }
}
