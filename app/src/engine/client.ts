/**
 * 与引擎的 WS 连接（单例）。
 *
 * 前端只走这一条通道：JSON-RPC 请求 + `run.event` 通知。
 * 未连接时不会自己重试——第一次调用会尝试连接，失败就把错误抛给界面。
 */
import {
  Notify,
  type DebugEvent,
  type DebugEventPush,
  type LspDiagnosticsPush,
  type LspStatePush,
  type RunEvent,
} from '@hust-exam/shared'
import { enginePort, engineWsUrl } from '../shell'

export type ConnectionState = 'closed' | 'connecting' | 'open'

const CALL_TIMEOUT_MS = 30_000

interface Pending {
  resolve: (value: unknown) => void
  reject: (err: Error) => void
}

class EngineClient {
  private ws: WebSocket | null = null
  private opening: Promise<void> | null = null
  private nextId = 1
  private pending = new Map<number, Pending>()
  private runListeners = new Set<(runId: string, event: RunEvent) => void>()
  private debugListeners = new Set<(sessionId: string, event: DebugEvent) => void>()
  private lspDiagnosticsListeners = new Set<(push: LspDiagnosticsPush) => void>()
  private lspStateListeners = new Set<(push: LspStatePush) => void>()
  private stateListeners = new Set<(state: ConnectionState) => void>()
  private _state: ConnectionState = 'closed'

  get state(): ConnectionState {
    return this._state
  }

  onState(listener: (state: ConnectionState) => void): () => void {
    this.stateListeners.add(listener)
    listener(this._state)
    return () => {
      this.stateListeners.delete(listener)
    }
  }

  onRunEvent(listener: (runId: string, event: RunEvent) => void): () => void {
    this.runListeners.add(listener)
    return () => {
      this.runListeners.delete(listener)
    }
  }

  onDebugEvent(listener: (sessionId: string, event: DebugEvent) => void): () => void {
    this.debugListeners.add(listener)
    return () => {
      this.debugListeners.delete(listener)
    }
  }

  /** 语言智能：诊断推送（整份替换某个文件） */
  onLspDiagnostics(listener: (push: LspDiagnosticsPush) => void): () => void {
    this.lspDiagnosticsListeners.add(listener)
    return () => {
      this.lspDiagnosticsListeners.delete(listener)
    }
  }

  /** 语言智能：服务自身状态（ready / stopped / failed） */
  onLspState(listener: (push: LspStatePush) => void): () => void {
    this.lspStateListeners.add(listener)
    return () => {
      this.lspStateListeners.delete(listener)
    }
  }

  async connect(): Promise<void> {
    if (this._state === 'open') return
    if (this.opening !== null) return this.opening

    this.setState('connecting')
    this.opening = new Promise<void>((resolve, reject) => {
      let ws: WebSocket
      try {
        ws = new WebSocket(engineWsUrl())
      } catch (err) {
        this.opening = null
        this.setState('closed')
        reject(new Error(`无法创建连接：${(err as Error).message}`))
        return
      }
      this.ws = ws

      ws.onopen = () => {
        this.opening = null
        this.setState('open')
        resolve()
      }
      ws.onerror = () => {
        this.opening = null
        this.setState('closed')
        reject(new Error(`引擎没有响应（它启动了吗？127.0.0.1:${enginePort()}）`))
      }
      ws.onclose = () => {
        this.opening = null
        this.ws = null
        this.setState('closed')
        for (const waiter of this.pending.values()) waiter.reject(new Error('连接已断开'))
        this.pending.clear()
      }
      ws.onmessage = (event) => {
        this.handleMessage(String(event.data))
      }
    })

    return this.opening
  }

  call<T>(method: string, params?: unknown): Promise<T> {
    return this.connect().then(
      () =>
        new Promise<T>((resolve, reject) => {
          const id = this.nextId++
          const timer = window.setTimeout(() => {
            this.pending.delete(id)
            reject(new Error(`${method} 超时`))
          }, CALL_TIMEOUT_MS)

          this.pending.set(id, {
            resolve: (value) => {
              window.clearTimeout(timer)
              resolve(value as T)
            },
            reject: (err) => {
              window.clearTimeout(timer)
              reject(err)
            },
          })

          this.ws?.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }))
        }),
    )
  }

  private setState(state: ConnectionState): void {
    if (this._state === state) return
    this._state = state
    for (const listener of this.stateListeners) listener(state)
  }

  private handleMessage(raw: string): void {
    let msg: {
      id?: number
      method?: string
      result?: unknown
      error?: { code: number; message: string }
      params?: { runId?: string; sessionId?: string; event?: RunEvent | DebugEvent }
    }
    try {
      msg = JSON.parse(raw)
    } catch {
      return
    }

    if (msg.method === Notify.runEvent && msg.params?.runId !== undefined && msg.params.event !== undefined) {
      const { runId, event } = msg.params as { runId: string; event: RunEvent }
      for (const listener of this.runListeners) listener(runId, event)
      return
    }

    if (msg.method === Notify.debugEvent && msg.params?.sessionId !== undefined && msg.params.event !== undefined) {
      const { sessionId, event } = msg.params as DebugEventPush
      for (const listener of this.debugListeners) listener(sessionId, event)
      return
    }

    if (msg.method === Notify.lspDiagnostics) {
      const push = msg.params as unknown as LspDiagnosticsPush
      for (const listener of this.lspDiagnosticsListeners) listener(push)
      return
    }

    if (msg.method === Notify.lspState) {
      const push = msg.params as unknown as LspStatePush
      for (const listener of this.lspStateListeners) listener(push)
      return
    }

    if (msg.id === undefined) return
    const waiter = this.pending.get(msg.id)
    if (waiter === undefined) return
    this.pending.delete(msg.id)

    if (msg.error !== undefined) waiter.reject(new Error(msg.error.message))
    else waiter.resolve(msg.result)
  }
}

export const engine = new EngineClient()
