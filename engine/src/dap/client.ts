/**
 * DAP 客户端：把"一条请求 → 一条响应"和"零散事件"这两件事从 HTTP 式接口里剥出来。
 *
 * 三个必须处理的现实：
 *  1. **反向请求**：adapter 也会向客户端发请求（`runInTerminal`、`startDebugging`）。
 *     不回就等于让它一直等 —— 所以一律回 `success: false`，并记下来给上层看。
 *  2. **超时**：adapter 卡死时不能把调用方也拖死。
 *  3. **销毁时**：所有在等的请求都要 reject，否则 UI 会永远转圈。
 */
import { createFrameReader, encodeFrame, type FrameReader } from './protocol.ts'

export interface DapEvent {
  event: string
  body?: Record<string, unknown>
}

export interface DapClientOptions {
  /** adapter → 我们 */
  input: NodeJS.ReadableStream
  /** 我们 → adapter */
  output: NodeJS.WritableStream
  /** adapter 发来的反向请求（我们一律拒绝，这里只用于日志/诊断） */
  onReverseRequest?: (command: string) => void
  /** 单条请求等多久算超时，默认 15 秒 */
  timeoutMs?: number
}

interface Pending {
  command: string
  resolve: (value: unknown) => void
  reject: (err: Error) => void
  timer: NodeJS.Timeout
}

interface DapMessage {
  type?: string
  seq?: number
  request_seq?: number
  command?: string
  success?: boolean
  message?: string
  event?: string
  body?: Record<string, unknown>
}

export class DapClient {
  private readonly reader: FrameReader
  private readonly pending = new Map<number, Pending>()
  private readonly listeners = new Set<(event: DapEvent) => void>()
  private readonly timeoutMs: number
  /** 用普通字段而不是参数属性：Node 的类型擦除不支持 `constructor(private x)` */
  private readonly options: DapClientOptions
  private seq = 0
  private disposed = false

  constructor(options: DapClientOptions) {
    this.options = options
    this.timeoutMs = options.timeoutMs ?? 15_000
    this.reader = createFrameReader((message) => this.handleMessage(message as DapMessage))

    options.input.on('data', (chunk: Buffer | string) => {
      if (this.disposed) return
      this.reader.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    })
    options.input.on('error', (err: Error) => {
      this.failAll(new Error(`调试适配器读取失败：${err.message}`))
    })
  }

  /** 发一条请求；`success: false` 的响应会 reject。 */
  request<T = Record<string, unknown>>(command: string, args?: Record<string, unknown>): Promise<T> {
    if (this.disposed) return Promise.reject(new Error('调试会话已结束'))

    const seq = ++this.seq
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(seq)
        reject(new Error(`${command} 超过 ${this.timeoutMs} ms 没有响应`))
      }, this.timeoutMs)

      this.pending.set(seq, {
        command,
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      })

      this.write({ seq, type: 'request', command, arguments: args ?? {} })
    })
  }

  /** 订阅 adapter 的事件；返回取消订阅函数。 */
  onEvent(listener: (event: DapEvent) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** 收掉：在等的请求全部 reject，之后 request 立刻失败。 */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.failAll(new Error('调试会话已结束'))
    this.listeners.clear()
  }

  private write(message: unknown): void {
    try {
      this.options.output.write(encodeFrame(message))
    } catch (err) {
      this.failAll(new Error(`写不了调试适配器：${(err as Error).message}`))
    }
  }

  private failAll(err: Error): void {
    for (const item of this.pending.values()) {
      clearTimeout(item.timer)
      item.reject(err)
    }
    this.pending.clear()
  }

  private handleMessage(msg: DapMessage): void {
    if (msg.type === 'response') {
      const seq = msg.request_seq
      if (seq === undefined) return
      const item = this.pending.get(seq)
      if (item === undefined) return
      this.pending.delete(seq)
      clearTimeout(item.timer)
      if (msg.success === false) {
        item.reject(new Error(msg.message ?? `${item.command} 失败`))
        return
      }
      item.resolve(msg.body ?? {})
      return
    }

    if (msg.type === 'event') {
      const event = { event: msg.event ?? '', body: msg.body }
      for (const listener of this.listeners) listener(event)
      return
    }

    if (msg.type === 'request') {
      // 反向请求：我们没有终止支持它的能力（也没有终端），必须明确拒绝，别让 adapter 干等
      this.options.onReverseRequest?.(msg.command ?? '')
      this.write({
        seq: ++this.seq,
        type: 'response',
        request_seq: msg.seq,
        command: msg.command,
        success: false,
        message: `客户端不支持 ${String(msg.command ?? '该请求')}`,
      })
    }
  }
}
