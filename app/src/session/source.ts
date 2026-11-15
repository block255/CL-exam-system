/**
 * 卷源：客户端从哪拿试卷、往哪交卷。
 *
 * 现在只有一个实现（`mock`）：服务端还没写。
 * 接口是照 `契约/通信协议.md` 定的，等 `server/` 做出来后只要补一个 `httpSource`，
 * 状态机与页面都不用动。
 */
import type {
  ExamMeta,
  HeartbeatResult,
  LoginResult,
  Paper,
  Student,
  SubmitReceipt,
} from '@hust-exam/shared'
import { mockPaper, mockStudent } from '../mock/paper'
import type { TimeSample } from './clock'
import { createHttpSource } from './httpSource'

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

export interface PaperSource {
  /** 给人看的名字，首页显示 */
  readonly label: string
  /** 只给元信息，**不含题目** */
  fetchMeta(): Promise<Fetched<ExamMeta>>
  login(studentId: string, password: string): Promise<Fetched<{ result: LoginResult; student: Student }>>
  fetchPaper(token: string): Promise<Fetched<Paper>>
  submit(token: string, payload: SubmitPayload): Promise<Fetched<SubmitReceipt>>
  /**
   * 心跳：校时 + 取服务端指令（提前收卷 / 公告）+ 查"服务端收到我的卷没有"。
   * 考试期每 10 秒一次（见 客户端/流程与状态.md）。
   */
  heartbeat(token: string): Promise<Fetched<HeartbeatResult>>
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
 * 装机时应该读 `server.json`（Electron 里经 preload），浏览器里读不到任意文件，
 * 所以开发期先用 `?server=` 或 `VITE_SERVER_URL` 顶上。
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
}

/**
 * 开发用的卷源：不联网，读 `mock/paper.ts`。
 *
 * **它不会进分发版**：真机上卷源是 http，这段只有开发模式才 import。
 */
export function createMockSource(options: MockSourceOptions = {}): PaperSource {
  const query = new URLSearchParams(window.location.search)
  const waitParam = Number(query.get('wait') ?? '')
  const startDelaySec = Number.isFinite(waitParam) && query.has('wait') ? waitParam : (options.startDelaySec ?? 0)
  const durationMin = options.durationMin ?? 120
  // 开发便利：`?remain=1.5` 表示"从现在起还剩 1.5 分钟结束"，用来验时间到自动交卷
  const remainParam = Number(query.get('remain') ?? '')
  const remainMin = query.has('remain') && Number.isFinite(remainParam) ? remainParam : null

  const startMs = Date.now() + startDelaySec * 1000
  const endMs =
    remainMin !== null
      ? Date.now() + remainMin * 60_000
      : startDelaySec > 0
        ? startMs + durationMin * 60_000
        : Date.parse(mockPaper.endAt)
  const meta: ExamMeta = {
    serverName: '开发用模拟服务端',
    protocol: 1,
    exam: {
      examId: mockPaper.examId,
      title: mockPaper.title,
      startAt: new Date(startDelaySec > 0 ? startMs : Date.parse(mockPaper.startAt)).toISOString(),
      endAt: new Date(endMs).toISOString(),
      // mock 的试卷没有真实文件字节，给个固定占位；真服务端会给真哈希
      paperSha256: 'mock-paper-sha256',
      questionCount: mockPaper.sections.reduce((n, s) => n + s.questions.length, 0),
      sectionCount: mockPaper.sections.length,
      policySummary: {
        compile: true,
        run: true,
        test: true,
        hint: false,
        paste: false,
        debug: false,
      },
      autosubmitJitterSec: 0,
    },
  }

  let connectAttempts = 0

  return {
    label: meta.serverName,

    async fetchMeta() {
      await delay(600)
      connectAttempts += 1
      if (options.failFirstConnect === true && connectAttempts === 1) {
        throw new Error('连接被拒绝（模拟）')
      }
      return sampled(meta, 12)
    },

    async login(studentId, password) {
      await delay(400)
      if (studentId.trim() === '') throw new Error('学号不能为空')
      if (password.trim() === '') throw new Error('密码不能为空')
      const student: Student = { studentId: studentId.trim(), name: mockStudent.name }
      const result: LoginResult = { token: 'mock-token', student, alreadySubmitted: false }
      return sampled({ result, student }, 10)
    },

    async fetchPaper() {
      await delay(300)
      return sampled({ ...mockPaper, startAt: meta.exam.startAt, endAt: meta.exam.endAt }, 8)
    },

    async submit(_token, payload) {
      await delay(900)
      const now = new Date().toISOString()
      const receipt: SubmitReceipt = {
        receiptId: `r-${payload.submissionId.slice(0, 8)}`,
        submissionId: payload.submissionId,
        receivedAt: now,
        late: false,
      }
      return sampled(receipt, 14)
    },

    /** mock 没有"老师"在投文件，所以永远没有指令 */
    async heartbeat() {
      await delay(20)
      const now = Date.now()
      const startMs = Date.parse(meta.exam.startAt)
      const endMs = Date.parse(meta.exam.endAt)
      const result: HeartbeatResult = {
        phase: now < startMs ? 'before-start' : now > endMs ? 'ended' : 'in-exam',
        endAt: meta.exam.endAt,
        received: false,
        commands: [],
        autosubmitJitterSec: 0,
      }
      return sampled(result, 6)
    },
  }
}
