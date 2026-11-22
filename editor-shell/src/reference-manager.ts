/**
 * 参考解任务的主进程侧：起子进程、转发进度、单任务互斥、超时与取消。
 *
 * **这里不 import electron**：`execPath` / `resourcesPath` / `workerPath` 都由 `main.ts` 传进来，
 * 所以这个文件能被 `node --test` 直接测（进程、协议、超时都是纯 Node）。
 *
 * 子进程的形状见 `reference-worker.ts` 与 `reference-protocol.ts`；规格见
 * `notes/design/试卷编辑器/架构.md` §6。
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { BuildDiagnostic } from '@hust-exam/shared'
import { findSub, type PaperDraft } from '@hust-exam/editor-core'
import type { CaseResult, ReferenceCaseInput, ReferenceJob, WorkerCommand, WorkerMessage } from './reference-protocol.ts'
import type { ReferenceProgress, ReferenceRequest, ReferenceResult } from './ipc.ts'

/** 缺省判题时限（与答案契约一致：10 秒） */
const DEFAULT_TIMEOUT_MS = 10_000
/** 缺省内存上限（与判题器一致） */
const DEFAULT_MEMORY_MB = 512

export interface ReferencePaths {
  toolsRoot: string
  languagesDir: string
  runtimeDir: string
  installRoot: string
}

/**
 * 工具链与语言包在哪：环境变量优先（开发态由 `run_editor.ps1` 设），
 * 打包态落在 `<exe>\resources\` 下。
 */
export function resolveReferencePaths(env: NodeJS.ProcessEnv, resourcesPath: string): ReferencePaths {
  const toolsRoot = env.HUST_EXAM_TOOLS ?? join(resourcesPath, 'tools')
  const runnerCore = env.HUST_EXAM_EDITOR_RUNNER_CORE ?? join(resourcesPath, 'runner-core')
  return {
    toolsRoot,
    languagesDir: join(runnerCore, 'languages'),
    runtimeDir: join(runnerCore, 'runtime'),
    installRoot: join(toolsRoot, '..'),
  }
}

export interface ReferenceJobSource {
  draft: PaperDraft
  subId: string
  /** 不传 = 全部用例 */
  indexes?: readonly number[]
}

export interface ReferenceJobBuild {
  job: ReferenceJob
  totalMs: number
}

/**
 * 草稿 → 子进程要的任务。
 *
 * **入口是参考解自己的入口**（`reference.entryFile`），不是题目的主文件：
 * 参考解工作区里只放参考解那组文件，题目的 `main.c` 根本不在里面。
 */
export function buildReferenceJob(
  source: ReferenceJobSource,
  paths: ReferencePaths,
  workRoot: string,
): ReferenceJobBuild | { error: string } {
  const found = findSub(source.draft, source.subId)
  if (found === undefined) return { error: '找不到这个小问' }
  if (found.sub.spec.kind !== 'code') return { error: '只有编程小问能跑参考解' }

  const spec = found.sub.spec
  const reference = spec.reference
  if (reference === undefined) return { error: '这个小问还没有参考解' }
  if (reference.files.length === 0) return { error: '参考解还没有文件' }
  if (!reference.files.some((file) => file.path === reference.entryFile)) {
    return { error: '参考解入口不在文件里' }
  }
  if (spec.cases.length === 0) return { error: '还没有用例' }

  const selected = selectIndexes(source.indexes, spec.cases.length)
  if (selected === undefined) return { error: '要生成的用例下标不合法' }
  if (selected.length === 0) return { error: '没有要生成的用例' }

  const cases: ReferenceCaseInput[] = selected.map((index) => ({
    index,
    stdin: spec.cases[index]?.stdin ?? '',
  }))
  const timeoutMs = clamp(spec.judgeTimeLimitMs ?? DEFAULT_TIMEOUT_MS, 1, 60_000)
  const memoryLimitMb = Math.max(1, Math.round(spec.memoryLimitMb ?? DEFAULT_MEMORY_MB))

  return {
    job: {
      language: spec.language,
      entryFile: reference.entryFile,
      files: reference.files.map((file) => ({ path: file.path, content: file.content })),
      cases,
      timeoutMs,
      memoryLimitMb,
      ...(spec.compileArgs !== undefined ? { compileArgs: spec.compileArgs } : {}),
      workRoot,
      ...paths,
    },
    totalMs: Math.max(60_000, 30_000 + cases.length * timeoutMs),
  }
}

export interface ReferenceManagerOptions {
  dataRoot: string
  resourcesPath: string
  execPath: string
  /** `dist/reference-worker.mjs` 的绝对路径 */
  workerPath: string
  emit: (progress: ReferenceProgress) => void
  log?: (line: string) => void
  /** 环境变量（测试注入用；缺省 `process.env`） */
  env?: NodeJS.ProcessEnv
}

interface Prepared {
  job: ReferenceJob
  totalMs: number
}

export class ReferenceManager {
  private child: ChildProcess | null = null
  private cancelTimer: NodeJS.Timeout | undefined
  private readonly opts: ReferenceManagerOptions

  // 不用参数属性：Node 的「只剥类型」模式（测试与开发态直接跑 .ts）不支持它
  constructor(options: ReferenceManagerOptions) {
    this.opts = options
  }

  /**
   * 一次生成任务。**同一时刻只允许一个**：并发跑两个会把编译器与磁盘拥在一起，
   * 界面也说不清进度属于谁。
   */
  async run(request: unknown): Promise<ReferenceResult> {
    if (this.child !== null) return failed('已经有一个生成任务在跑，等它结束或者先取消')

    const prepared = this.prepare(request)
    if ('error' in prepared) return failed(prepared.error)

    return await new Promise<ReferenceResult>((resolvePromise) => {
      const { job, totalMs } = prepared
      if (!existsSync(this.opts.workerPath)) {
        resolvePromise(failed(`找不到参考解子进程：${this.opts.workerPath}`))
        return
      }

      const results: CaseResult[] = []
      let settled = false
      let timer: NodeJS.Timeout | undefined
      /** 进程退出与最后一条 IPC 消息有竞态：等一小会儿再判"意外退出" */
      let exitTimer: NodeJS.Timeout | undefined

      const finish = (result: ReferenceResult): void => {
        if (settled) return
        settled = true
        if (timer !== undefined) clearTimeout(timer)
        if (exitTimer !== undefined) clearTimeout(exitTimer)
        if (this.cancelTimer !== undefined) {
          clearTimeout(this.cancelTimer)
          this.cancelTimer = undefined
        }
        this.child = null
        resolvePromise(result)
      }

      let child: ChildProcess
      try {
        child = spawn(this.opts.execPath, [this.opts.workerPath], {
          env: { ...(this.opts.env ?? process.env), ELECTRON_RUN_AS_NODE: '1' },
          stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
          windowsHide: true,
        })
      } catch (error) {
        resolvePromise(failed(`起不了参考解子进程：${errorText(error)}`))
        return
      }
      this.child = child
      this.opts.emit({ phase: 'compiling' })

      child.stdout?.setEncoding('utf8')
      child.stderr?.setEncoding('utf8')
      child.stdout?.on('data', (chunk: string) => this.log(chunk))
      child.stderr?.on('data', (chunk: string) => this.log(chunk))

      child.on('error', (error) => {
        finish(failed(`参考解子进程出错：${error.message}`))
      })
      child.on('exit', (code) => {
        // 子进程可能刚 send 完 `done` 就退出；先给通道 300 ms 把最后一条消息送到
        exitTimer = setTimeout(() => {
          finish(failed(code === null ? '参考解子进程意外退出' : `参考解子进程意外退出（退出码 ${code}）`))
        }, 300)
      })
      child.on('message', (raw: unknown) => {
        const message = asWorkerMessage(raw)
        if (message === undefined) return

        if (message.type === 'compile') {
          this.opts.emit({
            phase: 'compiled',
            ok: message.ok,
            durationMs: message.durationMs,
            diagnostics: message.diagnostics,
            ...(message.reason !== undefined ? { reason: message.reason } : {}),
          })
          return
        }
        if (message.type === 'case') {
          results.push(message.result)
          this.opts.emit({
            phase: 'case',
            index: message.result.index,
            ok: message.result.ok,
            done: results.length,
            total: job.cases.length,
            ...(message.result.message !== undefined ? { message: message.result.message } : {}),
          })
          return
        }
        if (message.type === 'done') {
          finish({ status: 'generated', results: [...results] })
          return
        }
        if (message.type === 'cancelled') {
          finish({ status: 'canceled' })
          return
        }
        finish({
          status: 'failed',
          message: message.message,
          diagnostics: message.diagnostics ?? [],
        })
      })

      // 总超时按用例数算：编译 + 逐条跑 + 一点余量，少说 60 秒
      timer = setTimeout(() => {
        killTree(child)
        finish(failed(`生成超时（超过 ${Math.round(totalMs / 1000)} 秒），已停止`))
      }, totalMs)

      try {
        child.send({ type: 'start', job } satisfies WorkerCommand)
      } catch (error) {
        killTree(child)
        finish(failed(`发不了任务给参考解子进程：${errorText(error)}`))
      }
    })
  }

  /** 取消当前任务：先礼后兵——发 `cancel`，3 秒不退就杀整棵树。 */
  cancel(): void {
    const child = this.child
    if (child === null) return
    try {
      child.send({ type: 'cancel' } satisfies WorkerCommand)
    } catch {
      /* 通道断了就走下面的硬杀 */
    }
    if (this.cancelTimer !== undefined) clearTimeout(this.cancelTimer)
    this.cancelTimer = setTimeout(() => {
      this.cancelTimer = undefined
      if (this.child === child) killTree(child)
    }, 3000)
    this.cancelTimer.unref?.()
  }

  /** 退出时同步收尾（`before-quit` 里调；来不及优雅等） */
  dispose(): void {
    const child = this.child
    if (child === null) return
    this.child = null
    killTree(child)
  }

  private prepare(request: unknown): Prepared | { error: string } {
    if (typeof request !== 'object' || request === null) return { error: '请求格式不对' }
    const value = request as Partial<ReferenceRequest>
    if (typeof value.draft !== 'object' || value.draft === null) return { error: '请求里没有草稿' }
    if (typeof value.subId !== 'string') return { error: '请求里没有小问 id' }

    const paths = resolveReferencePaths(this.opts.env ?? process.env, this.opts.resourcesPath)
    return buildReferenceJob(
      {
        draft: value.draft as PaperDraft,
        subId: value.subId,
        ...(value.indexes !== undefined ? { indexes: value.indexes } : {}),
      },
      paths,
      join(this.opts.dataRoot, 'reference'),
    )
  }

  private log(chunk: string): void {
    const line = chunk.trimEnd()
    if (line === '') return
    this.opts.log?.(line)
  }
}

function selectIndexes(raw: unknown, count: number): number[] | undefined {
  if (raw === undefined) return Array.from({ length: count }, (_, index) => index)
  if (!Array.isArray(raw)) return undefined
  const out = new Set<number>()
  for (const item of raw) {
    if (typeof item !== 'number' || !Number.isInteger(item) || item < 0 || item >= count) return undefined
    out.add(item)
  }
  return [...out].sort((a, b) => a - b)
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, Math.round(value)))
}

function asWorkerMessage(raw: unknown): WorkerMessage | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const type = (raw as { type?: unknown }).type
  if (type === 'compile' || type === 'case' || type === 'done' || type === 'cancelled' || type === 'error') {
    return raw as WorkerMessage
  }
  return undefined
}

function failed(message: string, diagnostics: BuildDiagnostic[] = []): ReferenceResult {
  return { status: 'failed', message, diagnostics }
}

function killTree(child: ChildProcess): void {
  const pid = child.pid
  if (pid === undefined) return
  if (process.platform !== 'win32') {
    child.kill()
    return
  }
  try {
    // Windows 上 child.kill() 只结束直接进程，参考解里再起的子进程会变孤儿
    spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
  } catch {
    child.kill()
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
