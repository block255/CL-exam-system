/**
 * 对外 RPC：一条 WS 连接 = 一个学生端。
 *
 * 只做"转发与编排"，编译/运行/解析各自在 build.ts / runner.ts 里。
 */
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { WebSocket } from 'ws'
import {
  Notify,
  Rpc,
  type EngineInfo,
  type PaperSaveParams,
  type ReceiptPruneParams,
  type ReceiptSaveParams,
  type RunEvent,
  type RunStartParams,
  type WorkspaceClearParams,
  type WorkspaceLoadParams,
  type WorkspaceSaveParams,
} from '@hust-exam/shared'
import {
  cleanBuild,
  clearSession,
  compileQuestion,
  DEFAULT_MEMORY_LIMIT_MB,
  DEFAULT_TIMEOUT_MS,
  envWithToolchain,
  getPack,
  materializeWorkspace,
  MAX_TIMEOUT_MS,
  pathsOf,
  pruneReceipts,
  readSnapshot,
  savePaperCache,
  saveReceipt,
  scanSessions,
  startProcess,
  writeSnapshot,
  type LanguagePack,
  type Runner,
} from '@hust-exam/runner-core'

interface BuildCacheEntry {
  runCommand: string[]
  exePath: string
}

interface ApiContext {
  reply(id: unknown, result: unknown): void
  replyError(id: unknown, code: number, message: string): void
  notifyRun(runId: string, event: RunEvent): void
  runs: Map<string, Runner>
  /** 正在跑的题目：一道题同时只允许一个运行（工作区是共用的） */
  busy: Set<string>
  /** 上一次成功编译的产物，供「预设」批量用例复用，避免每跑一例重编一次 */
  builds: Map<string, BuildCacheEntry>
}

const keyOf = (examId: string, questionId: string) => `${examId}/${questionId}`

export function attachApi(socket: WebSocket, info: () => EngineInfo): void {
  const runs = new Map<string, Runner>()
  const busy = new Set<string>()
  const builds = new Map<string, BuildCacheEntry>()

  const send = (payload: unknown) => {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(payload))
  }
  const ctx: ApiContext = {
    reply: (id, result) => send({ jsonrpc: '2.0', id, result }),
    replyError: (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } }),
    notifyRun: (runId, event) => send({ jsonrpc: '2.0', method: Notify.runEvent, params: { runId, event } }),
    runs,
    busy,
    builds,
  }

  socket.on('close', () => {
    for (const runner of runs.values()) runner.kill()
    runs.clear()
    busy.clear()
    builds.clear()
  })

  socket.on('message', (raw) => {
    let msg: { id?: number | string; method?: string; params?: unknown }
    try {
      msg = JSON.parse(String(raw))
    } catch {
      ctx.replyError(null, -32700, 'Parse error')
      return
    }

    const { id, method } = msg
    const params = (msg.params ?? {}) as Record<string, unknown>

    switch (method) {
      case Rpc.ping:
        ctx.reply(id, { pong: true, protocol: info().protocol })
        return
      case Rpc.health:
        ctx.reply(id, info())
        return
      case Rpc.runStart:
        void handleRunStart(id, params as unknown as RunStartParams, ctx)
        return
      case Rpc.runStdin: {
        const runner = runs.get(String(params.runId))
        if (!runner) return ctx.replyError(id, -32602, '运行不存在或已结束')
        runner.write(String(params.text ?? ''))
        ctx.reply(id, {})
        return
      }
      case Rpc.runEof: {
        const runner = runs.get(String(params.runId))
        if (!runner) return ctx.replyError(id, -32602, '运行不存在或已结束')
        runner.eof()
        ctx.reply(id, {})
        return
      }
      case Rpc.runKill: {
        const runner = runs.get(String(params.runId))
        if (!runner) return ctx.replyError(id, -32602, '运行不存在或已结束')
        runner.kill()
        ctx.reply(id, {})
        return
      }

      // ── 作答存档 ──────────────────────────────────────
      case Rpc.workspaceSave: {
        const p = params as unknown as WorkspaceSaveParams
        void handleWorkspaceSave(id, p, ctx)
        return
      }
      case Rpc.workspaceLoad: {
        const p = params as unknown as WorkspaceLoadParams
        void handleWorkspaceLoad(id, p, ctx)
        return
      }
      case Rpc.workspaceClear: {
        const p = params as unknown as WorkspaceClearParams
        void handleWorkspaceClear(id, p, ctx)
        return
      }
      case Rpc.paperSave: {
        const p = params as unknown as PaperSaveParams
        void handlePaperSave(id, p, ctx)
        return
      }
      case Rpc.receiptSave: {
        const p = params as unknown as ReceiptSaveParams
        void handleReceiptSave(id, p, ctx)
        return
      }
      case Rpc.sessionScan: {
        void handleSessionScan(id, ctx)
        return
      }
      case Rpc.receiptPrune: {
        const p = params as unknown as ReceiptPruneParams
        void handleReceiptPrune(id, p, ctx)
        return
      }
      default:
        ctx.replyError(id, -32601, `Unknown method: ${String(method)}`)
    }
  })
}

async function handleRunStart(id: unknown, params: RunStartParams, ctx: ApiContext): Promise<void> {
  const pack = getPack(params?.language ?? '')
  if (!pack) return ctx.replyError(id, -32602, `未知语言：${String(params?.language)}`)
  if (pack.available === false) return ctx.replyError(id, -32603, `语言不可用：${pack.unavailableReason ?? pack.id}`)

  const key = keyOf(params.examId, params.questionId)
  if (ctx.busy.has(key)) return ctx.replyError(id, -32603, '这道题正在运行，请先停止')

  const cached = params.reuseBuild === true ? ctx.builds.get(key) : undefined
  const paths = pathsOf(params.examId, params.questionId)
  let entryFile = ''

  // 要重新编译时才碰工作区；复用产物绝不能清 build，否则把 exe 删了
  if (cached === undefined) {
    if (!Array.isArray(params.files) || params.files.length === 0) {
      return ctx.replyError(id, -32602, '没有文件可编译')
    }
    try {
      entryFile = resolveEntry(pack, params)
    } catch (err) {
      return ctx.replyError(id, -32602, (err as Error).message)
    }
    try {
      await materializeWorkspace(paths, params.files)
      await cleanBuild(paths)
    } catch (err) {
      return ctx.replyError(id, -32602, (err as Error).message)
    }
  }

  const runId = randomUUID()
  const emit = (event: RunEvent) => ctx.notifyRun(runId, event)
  const release = () => {
    ctx.busy.delete(key)
    ctx.runs.delete(runId)
  }

  ctx.busy.add(key)
  ctx.reply(id, { runId })

  let runCommand: string[]

  if (cached !== undefined) {
    runCommand = cached.runCommand
  } else {
    emit({ type: 'build-started' })
    let built: Awaited<ReturnType<typeof compileQuestion>>
    try {
      built = await compileQuestion({ pack, paths, entryFile, extraArgs: params.compileArgs })
    } catch (err) {
      release()
      emit({ type: 'failed', message: `编译异常：${(err as Error).message}` })
      return
    }

    emit({
      type: 'build-finished',
      ok: built.ok,
      durationMs: built.durationMs,
      diagnostics: built.diagnostics,
      compileLine: built.compileLine,
      execLine: built.execLine,
    })
    if (!built.ok) {
      console.warn(`[engine] 编译失败 ${key}: ${built.reason ?? '未知原因'}`)
      release()
      emit({ type: 'exited', exitCode: null, stopReason: 'exit', durationMs: built.durationMs })
      return
    }

    ctx.builds.set(key, { runCommand: built.runCommand, exePath: built.exePath })
    runCommand = built.runCommand
  }

  // 超时规则（2026-11-11 定）：
  //   0 = 不限时（自定义运行，学生要边看边敲）
  //   显式给 → 用它，并夹在 1s..60s（题目级时限）
  //   没给   → 默认值与语言包取较小值（预设跑用例）
  const requested = params.timeoutMs
  const timeoutMs =
    requested === 0
      ? Number.POSITIVE_INFINITY
      : requested !== undefined
        ? Math.min(MAX_TIMEOUT_MS, Math.max(1000, requested))
        : Math.min(DEFAULT_TIMEOUT_MS, pack.timeoutMs ?? DEFAULT_TIMEOUT_MS)

  const memoryLimitMb = params.memoryLimitMb ?? pack.memoryLimitMb ?? DEFAULT_MEMORY_LIMIT_MB

  let runner: Runner
  try {
    runner = startProcess(
      {
        command: runCommand,
        cwd: paths.workspaceDir,
        env: envWithToolchain(pack, join(paths.buildDir, 'tmp')),
        timeoutMs,
        memoryLimitMb,
      },
      {
        onStdout: (data) => emit({ type: 'stdout', data }),
        onStderr: (data) => emit({ type: 'stderr', data }),
        onExit: (result) => {
          release()
          emit({ type: 'exited', ...result })
        },
      },
    )
  } catch (err) {
    release()
    emit({ type: 'failed', message: `无法启动：${(err as Error).message}` })
    return
  }

  // 预设用例：一次性喂完 stdin 再关，程序读到 EOF 自然收尾
  if (params.stdin !== undefined) {
    runner.write(params.stdin)
    runner.eof()
  }

  ctx.runs.set(runId, runner)
}

function resolveEntry(pack: LanguagePack, params: RunStartParams): string {
  const files = Array.isArray(params.files) ? params.files : []
  if (params.entryFile !== undefined && params.entryFile !== '') {
    if (files.some((f) => f.path === params.entryFile)) return params.entryFile
    throw new Error(`入口文件不存在：${params.entryFile}`)
  }
  const hit = files.find((f) => pack.extensions.some((ext) => f.path.toLowerCase().endsWith(ext)))
  if (!hit) throw new Error(`没有 ${pack.extensions.join(' / ')} 文件`)
  return hit.path
}

// ── 作答存档的处理函数 ──────────────────────────────────
//
// 全部"要么成功要么报错"，不做部分成功：渲染进程据此决定状态栏显示"已保存"还是"未存档"。

async function handleWorkspaceSave(
  id: unknown,
  params: WorkspaceSaveParams,
  ctx: ApiContext,
): Promise<void> {
  try {
    const paths = pathsOf(params.examId, params.questionId)
    const savedAt = await writeSnapshot(paths, params.files ?? [])
    ctx.reply(id, { savedAt })
  } catch (err) {
    ctx.replyError(id, -32000, `存档失败：${(err as Error).message}`)
  }
}

async function handleWorkspaceLoad(
  id: unknown,
  params: WorkspaceLoadParams,
  ctx: ApiContext,
): Promise<void> {
  try {
    const paths = pathsOf(params.examId, params.questionId)
    ctx.reply(id, await readSnapshot(paths))
  } catch (err) {
    ctx.replyError(id, -32000, `读存档失败：${(err as Error).message}`)
  }
}

async function handleWorkspaceClear(
  id: unknown,
  params: WorkspaceClearParams,
  ctx: ApiContext,
): Promise<void> {
  try {
    ctx.reply(id, { removed: await clearSession(params.examId) })
  } catch (err) {
    ctx.replyError(id, -32000, `清场失败：${(err as Error).message}`)
  }
}

async function handlePaperSave(
  id: unknown,
  params: PaperSaveParams,
  ctx: ApiContext,
): Promise<void> {
  try {
    const savedAt = await savePaperCache(params.examId, params.paper)
    ctx.reply(id, { savedAt })
  } catch (err) {
    ctx.replyError(id, -32000, `试卷缓存失败：${(err as Error).message}`)
  }
}

async function handleReceiptSave(
  id: unknown,
  params: ReceiptSaveParams,
  ctx: ApiContext,
): Promise<void> {
  try {
    ctx.reply(id, { savedAt: await saveReceipt(params.examId, params.receipt) })
  } catch (err) {
    ctx.replyError(id, -32000, `回执落盘失败：${(err as Error).message}`)
  }
}

async function handleSessionScan(id: unknown, ctx: ApiContext): Promise<void> {
  try {
    ctx.reply(id, { stale: await scanSessions() })
  } catch (err) {
    ctx.replyError(id, -32000, `扫描残留失败：${(err as Error).message}`)
  }
}

async function handleReceiptPrune(
  id: unknown,
  params: ReceiptPruneParams,
  ctx: ApiContext,
): Promise<void> {
  try {
    ctx.reply(id, { removed: await pruneReceipts(params.keep ?? 20) })
  } catch (err) {
    ctx.replyError(id, -32000, `裁回执失败：${(err as Error).message}`)
  }
}