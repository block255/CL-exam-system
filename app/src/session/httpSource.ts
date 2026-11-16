/**
 * 真·卷源：跟收卷服务说话（`契约/通信协议.md`）。
 *
 * 开发时页面在 5730、服务端在 8080，属于跨源，所以服务端要发 CORS 头
 * （见 `server/src/http.ts`）。
 */
import type {
  ApiResponse,
  ExamMeta,
  HeartbeatPush,
  HeartbeatResult,
  LoginResult,
  Paper,
  Student,
  SubmitReceipt,
} from '@hust-exam/shared'
import type { Fetched, PaperSource } from './source'

/** 服务端返回的业务错误：带上 code，必要时带已有回执 */
export class ApiFailure extends Error {
  readonly code: string
  readonly receipt?: SubmitReceipt

  constructor(code: string, message: string, receipt?: SubmitReceipt) {
    super(message)
    this.name = 'ApiFailure'
    this.code = code
    this.receipt = receipt
  }
}

export function createHttpSource(baseUrl: string): PaperSource {
  const base = baseUrl.replace(/\/+$/, '')

  /**
   * 普通请求的超时。**没有它，"连上了但不回"会把界面钉死**：
   * 拔网线、AP 掉、学生机断电都不发 FIN，`fetch` 既不算成功也不算失败，
   * 重试不触发、30 秒"连不上"判据也不触发（Node 的 fetch 默认要 300 秒才超）。
   */
  const REQUEST_TIMEOUT_MS = 10_000

  /** 交卷要传包，给足时间（20 MB 上限 / 1 MB/s 也要 20 秒），但不能没有上限 */
  const SUBMIT_TIMEOUT_MS = 60_000

  const timeoutOf = (ms: number): ApiFailure =>
    new ApiFailure('network', `请求超时（${Math.round(ms / 1000)} 秒没有响应）`)

  /** 把 `fetch` 抛的 `AbortError` 换成能给学生看的话；其它网络错误照旧 */
  const asFailure = (err: unknown, ms: number): ApiFailure => {
    if (err instanceof ApiFailure) return err
    if ((err as Error)?.name === 'AbortError' || (err as Error)?.name === 'TimeoutError') return timeoutOf(ms)
    return new ApiFailure('network', `连不上服务端（${(err as Error).message}）`)
  }

  async function request<T>(
    path: string,
    init: { method?: string; token?: string; body?: unknown; timeoutMs?: number } = {},
  ): Promise<Fetched<T>> {
    const timeoutMs = init.timeoutMs ?? REQUEST_TIMEOUT_MS
    const t0 = Date.now()
    const headers: Record<string, string> = {}
    if (init.body !== undefined) headers['content-type'] = 'application/json'
    if (init.token !== undefined) headers.authorization = `Bearer ${init.token}`

    let res: Response
    try {
      res = await fetch(`${base}${path}`, {
        method: init.method ?? 'GET',
        headers,
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (err) {
      // 网络层失败：连不上、被防火墙挡了、服务端没起、或者超时
      throw asFailure(err, timeoutMs)
    }

    const rttMs = Date.now() - t0
    const text = await res.text()
    let envelope: ApiResponse<T>
    try {
      envelope = JSON.parse(text) as ApiResponse<T>
    } catch {
      throw new ApiFailure('bad-envelope', `服务端返回的不是 JSON（HTTP ${res.status}）`)
    }

    const sample = { t0, rttMs, serverMs: Date.parse(envelope.serverTime) || Date.now() }

    if (!envelope.ok) {
      throw new ApiFailure(envelope.error.code, envelope.error.message, envelope.error.receipt)
    }
    return { data: envelope.data, sample }
  }

  return {
    label: base,

    fetchMeta() {
      return request<ExamMeta>('/api/meta')
    },

    async login({ studentId, password, machineName }) {
      const res = await request<LoginResult>('/api/login', {
        method: 'POST',
        body: { studentId, password, ...(machineName === undefined || machineName === '' ? {} : { machineName }) },
      })
      const result = res.data
      const student: Student = result.student
      return { data: { result, student }, sample: res.sample }
    },

    async fetchPaper(token) {
      const res = await request<{ paper: Paper }>('/api/paper', { token })
      return { data: res.data.paper, sample: res.sample }
    },

    heartbeat(token, push) {
      // **手写 body，加字段就得到这儿加一行** —— 2026-11-16 忘了加 `submitting`，
      // 于是客户端明明停在"正在交卷"，监考页一直显示「考试中」。
      // `app/test/heartbeat-body.test.ts` 有条"每个字段都要发出去"的全域守卫。
      // `machineName` 空串不发（浏览器里拿不到主机名）；body 空了就干脆不带
      const body: HeartbeatPush = {}
      if (push?.entered !== undefined) body.entered = push.entered
      if (push?.submitting !== undefined) body.submitting = push.submitting
      if (push?.machineName !== undefined && push.machineName !== '') body.machineName = push.machineName
      return request<HeartbeatResult>('/api/heartbeat', {
        method: 'POST',
        token,
        body: Object.keys(body).length === 0 ? undefined : body,
      })
    },

    async submit(token, payload) {
      // 提交包是二进制 zip，不走 request() 的 JSON 通道。
      // 复制成独立 ArrayBuffer：fflate 给的 Uint8Array 可能挂在 ArrayBufferLike 上，
      // TS 的 BlobPart 只认 ArrayBuffer。
      const zipBuffer = payload.zip.buffer.slice(
        payload.zip.byteOffset,
        payload.zip.byteOffset + payload.zip.byteLength,
      ) as ArrayBuffer
      const t0 = Date.now()
      let res: Response
      try {
        res = await fetch(`${base}/api/submit`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${token}`,
            'content-type': 'application/zip',
            'x-submission-id': payload.submissionId,
          },
          body: new Blob([zipBuffer], { type: 'application/zip' }),
          // 传包给足时间，但不能没有上限：没超时的话"连上了但不回"会让重试永远不启动
          signal: AbortSignal.timeout(SUBMIT_TIMEOUT_MS),
        })
      } catch (err) {
        throw asFailure(err, SUBMIT_TIMEOUT_MS)
      }
      const rttMs = Date.now() - t0
      const text = await res.text()
      let envelope: ApiResponse<SubmitReceipt>
      try {
        envelope = JSON.parse(text) as ApiResponse<SubmitReceipt>
      } catch {
        throw new ApiFailure('bad-envelope', `服务端返回的不是 JSON（HTTP ${res.status}）`)
      }
      const sample = { t0, rttMs, serverMs: Date.parse(envelope.serverTime) || Date.now() }
      if (!envelope.ok) throw new ApiFailure(envelope.error.code, envelope.error.message, envelope.error.receipt)
      return { data: envelope.data, sample }
    },
  }
}
