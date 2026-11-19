/**
 * LSP 客户端：帧 + 请求/响应配对 + 反向请求应答。
 *
 * 与 DAP 客户端（`dap/client.ts`）**共用帧编解码**（`frames.ts`），但不共用这一层：
 * LSP 的信封是 `jsonrpc / id / method`，DAP 是 `seq / type / command`，
 * 硬揉成一个类只会让两边的错误处理互相牵连。
 *
 * 三个现实：
 *  1. **反向请求**：服务端也会向我们发请求（`workspace/configuration`、
 *     `window/workDoneProgress/create`、`client/registerCapability`）。不回就等于让它一直等，
 *     所以一律回 `null`（我们没声明这些能力，正常不会来）。
 *  2. **超时**：补全卡住不能把界面也卡住——默认 1 秒，调用方可按请求传更长的值。
 *  3. **销毁时**：所有在等的请求都要 reject，否则界面永远转圈。
 */
import { createFrameReader, encodeFrame, type FrameReader } from '../frames.ts'

interface Pending {
  method: string
  resolve: (value: unknown) => void
  reject: (err: Error) => void
  timer: NodeJS.Timeout
}

interface LspMessage {
  id?: number | string | null
  method?: string
  params?: unknown
  result?: unknown
  error?: { code: number; message: string }
}

export interface LspClientOptions {
  /** 服务 → 我们 */
  input: NodeJS.ReadableStream
  /** 我们 → 服务 */
  output: NodeJS.WritableStream
  /** 服务端通知（`textDocument/publishDiagnostics` 等） */
  onNotification?: (method: string, params: unknown) => void
  /** 服务端反向请求：一律回 null，这里只用于日志 */
  onReverseRequest?: (method: string) => void
  /** 单条请求默认等多久，默认 1000 ms */
  timeoutMs?: number
}

const DEFAULT_TIMEOUT_MS = 1000

export class LspClient {
  private readonly reader: FrameReader
  private readonly pending = new Map<number, Pending>()
  private readonly options: LspClientOptions
  private readonly timeoutMs: number
  private nextId = 1
  private disposed = false

  constructor(options: LspClientOptions) {
    this.options = options
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.reader = createFrameReader((message) => this.handleMessage(message as LspMessage))

    options.input.on('data', (chunk: Buffer | string) => {
      if (this.disposed) return
      try {
        this.reader.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      } catch (err) {
        this.failAll(new Error(`语言服务发来的帧解析失败：${(err as Error).message}`))
      }
    })
    options.input.on('error', (err: Error) => {
      this.failAll(new Error(`读不到语言服务的输出：${err.message}`))
    })
  }

  /** 发一条请求。`timeoutMs` 可覆盖默认值（`initialize` 这类要长一些）。 */
  request<T = unknown>(method: string, params?: unknown, timeoutMs?: number): Promise<T> {
    if (this.disposed) return Promise.reject(new Error('语言服务已结束'))

    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`${method} 超过 ${timeoutMs ?? this.timeoutMs} ms 没有响应`))
      }, timeoutMs ?? this.timeoutMs)

      this.pending.set(id, {
        method,
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      })

      this.write({ jsonrpc: '2.0', id, method, params: params ?? {} })
    })
  }

  /** 发一条通知（不需要回复）。 */
  notify(method: string, params?: unknown): void {
    if (this.disposed) return
    this.write({ jsonrpc: '2.0', method, params: params ?? {} })
  }

  /** 收掉：在等的全部 reject，之后 request 立刻失败。 */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.failAll(new Error('语言服务已结束'))
  }

  private write(message: unknown): void {
    try {
      this.options.output.write(encodeFrame(message))
    } catch (err) {
      this.failAll(new Error(`写不进语言服务：${(err as Error).message}`))
    }
  }

  private failAll(err: Error): void {
    for (const item of this.pending.values()) {
      clearTimeout(item.timer)
      item.reject(err)
    }
    this.pending.clear()
  }

  private handleMessage(msg: LspMessage): void {
    // 响应：有 id，没有 method
    if (msg.method === undefined) {
      const id = typeof msg.id === 'number' ? msg.id : undefined
      if (id === undefined) return
      const item = this.pending.get(id)
      if (item === undefined) return
      this.pending.delete(id)
      clearTimeout(item.timer)
      if (msg.error !== undefined) {
        item.reject(new Error(msg.error.message))
        return
      }
      item.resolve(msg.result)
      return
    }

    // 通知：有 method，没有 id
    if (msg.id === undefined || msg.id === null) {
      this.options.onNotification?.(msg.method, msg.params)
      return
    }

    // 反向请求：必须回一个，否则服务端可能一直等
    this.options.onReverseRequest?.(msg.method)
    this.write({ jsonrpc: '2.0', id: msg.id, result: null })
  }
}
