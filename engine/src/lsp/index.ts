/**
 * 一道题一个语言服务会话（LspSlot）。
 *
 * 职责就三件：什么时候起、什么时候收、起不来怎么办。**不碰 LSP 消息**——
 * 那是 `server.ts` 的事。
 *
 * 生命周期跟 UI 事件、不跟时间（规格 §6）：编辑器挂载 → `ensure()`；切题 / 交卷 / 断连 → `release()`。
 * "空闲多久就收掉"这条被**否过**：学生盯着题面想二十分钟是正常行为，
 * 而收掉之后的冷启动正好落在他终于要打字的那一刻。
 */
import type { LspDiagnosticItem, LspStartParams, LspStartResult, SourceFile } from '@hust-exam/shared'
import { getPack, pathsOf, type LanguagePack, type QuestionPaths } from '@hust-exam/runner-core'
import { disposeMirror } from './mirror.ts'
import { startLspSession, type LspSession } from './server.ts'

export interface LspSlotHooks {
  onDiagnostics(sessionId: string, path: string, diagnostics: LspDiagnosticItem[]): void
  onState(sessionId: string, state: 'ready' | 'stopped' | 'failed', reason?: string): void
}

export interface EnsureParams extends LspStartParams {
  /** 已经拿到手的文件内容（`files` 是要落盘的初稿） */
  files: SourceFile[]
}

/** 连续失败几次就放弃这道题 */
const MAX_ATTEMPTS = 2

export class LspSlot {
  private readonly hooks: LspSlotHooks
  private session: LspSession | null = null
  private paths: QuestionPaths | null = null
  private key: string | null = null
  private attempts = 0
  private readonly abandoned = new Set<string>()

  constructor(hooks: LspSlotHooks) {
    this.hooks = hooks
  }

  /** 当前的会话；没有就返回 null（调用方据此直接认"语言智能不可用"） */
  get active(): LspSession | null {
    return this.session
  }

  async ensure(params: EnsureParams): Promise<LspStartResult> {
    const key = `${params.examId}/${params.questionId}`

    if (this.abandoned.has(key)) {
      return { sessionId: '', unavailableReason: '语言智能已停用（这道题连续两次起不来）' }
    }
    if (this.session !== null && this.key === key) {
      return { sessionId: this.session.id }
    }
    if (this.session !== null) await this.release()

    const pack: LanguagePack | undefined = getPack(params.language)
    if (pack === undefined) return { sessionId: '', unavailableReason: `未知语言：${params.language}` }
    if (pack.available === false) {
      return { sessionId: '', unavailableReason: `这门语言不可用：${pack.unavailableReason ?? '工具链缺失'}` }
    }

    const paths = pathsOf(params.examId, params.questionId)
    const started = await startLspSession({
      pack,
      paths,
      files: params.files,
      activePath: params.activePath,
      hooks: {
        onDiagnostics: (path, diagnostics) => {
          if (this.session === null) return
          this.hooks.onDiagnostics(this.session.id, path, diagnostics)
        },
        onFailed: (reason) => {
          const dead = this.session
          if (dead === null) return
          this.session = null
          this.hooks.onState(dead.id, 'failed', reason)
        },
      },
    })

    if (!started.ok) {
      this.attempts += 1
      if (this.attempts >= MAX_ATTEMPTS) this.abandoned.add(key)
      console.warn(`[engine] 语言服务起不来（第 ${this.attempts} 次）：${started.reason}`)
      return { sessionId: '', unavailableReason: started.reason }
    }

    this.session = started.session
    this.paths = paths
    this.key = key
    this.attempts = 0
    this.hooks.onState(started.session.id, 'ready')
    return { sessionId: started.session.id }
  }

  /** 收掉当前会话并删镜像；切题 / 交卷 / 断连都走这里 */
  async release(): Promise<void> {
    const session = this.session
    const paths = this.paths
    this.session = null
    this.paths = null
    // 切走就清掉"放弃"标记：重新进这道题再给一次机会（规格 §6）
    if (this.key !== null) {
      this.abandoned.delete(this.key)
      this.key = null
    }
    this.attempts = 0
    if (session === null) return
    try {
      await session.stop()
    } catch (err) {
      console.warn(`[engine] 收语言服务时出错（忽略）：${(err as Error).message}`)
    }
    this.hooks.onState(session.id, 'stopped')
    if (paths !== null) {
      try {
        await disposeMirror(paths)
      } catch {
        // 镜像删不掉不影响答题，交卷清场还会再删一次
      }
    }
  }
}
