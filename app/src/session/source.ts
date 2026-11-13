/**
 * 卷源：客户端从哪拿试卷、往哪交卷。
 *
 * 现在只有一个实现（`mock`）：服务端还没写。
 * 接口是照 `契约/通信协议.md` 定的，等 `server/` 做出来后只要补一个 `httpSource`，
 * 状态机与页面都不用动。
 */
import type { ExamMeta, LoginResult, Paper, Student, SubmissionPackage, SubmitReceipt } from '@hust-exam/shared'
import { mockPaper, mockStudent } from '../mock/paper'
import type { TimeSample } from './clock'

/** 一次请求的结果：数据 + 校时样本 */
export interface Fetched<T> {
  data: T
  sample: TimeSample
}

export interface PaperSource {
  /** 给人看的名字，首页显示 */
  readonly label: string
  /** 只给元信息，**不含题目** */
  fetchMeta(): Promise<Fetched<ExamMeta>>
  login(studentId: string, password: string): Promise<Fetched<{ result: LoginResult; student: Student }>>
  fetchPaper(token: string): Promise<Fetched<Paper>>
  submit(token: string, pkg: SubmissionPackage): Promise<Fetched<SubmitReceipt>>
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms))
}

/** 造一个像真的校时样本：本地时刻与服务端时刻一致（mock 不做时钟偏移） */
function sampled<T>(data: T, rttMs: number): Fetched<T> {
  const now = Date.now()
  return { data, sample: { t0: now - rttMs, serverMs: now, rttMs } }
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

    async submit(_token, pkg) {
      await delay(900)
      const now = new Date().toISOString()
      const receipt: SubmitReceipt = {
        receiptId: `r-${pkg.studentId}-0001`,
        submissionId: pkg.submissionId,
        receivedAt: now,
        late: false,
      }
      return sampled(receipt, 14)
    },
  }
}
