/**
 * 对外 RPC：一条 WS 连接 = 一个学生端。
 *
 * 只做"转发与编排"，编译/运行/解析各自在 build.ts / runner.ts 里。
 */
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import type { WebSocket } from 'ws'
import {
  Notify,
  Rpc,
  type DebugEvent,
  type DebugStartParams,
  type DebugStartResult,
  type EngineInfo,
  type LspChangeParams,
  type LspCompletionItem,
  type LspDefinitionResult,
  type LspDiagnosticsPush,
  type LspFocusParams,
  type LspHoverResult,
  type LspStartParams,
  type LspStartResult,
  type LspStatePush,
  type LspTextParams,
  type PaperSaveParams,
  type ProgressLoadParams,
  type ProgressLoadResult,
  type ProgressSaveParams,
  type ReceiptPruneParams,
  type ReceiptSaveParams,
  type RunEvent,
  type RunStartParams,
  type WorkspaceClearParams,
  type WorkspaceLoadParams,
  type WorkspaceSaveParams,
} from '@hust-exam/shared'
import { startDebug, type DebugSession } from './debug.ts'
import { LspSlot } from './lsp/index.ts'
import { ensureWorkspaceGranted, sandboxSpec } from './sandbox.ts'
import { teardownSession } from './teardown.ts'
import type { LspSession } from './lsp/server.ts'
import {
  cleanBuild,
  compileQuestion,
  DEFAULT_MEMORY_LIMIT_MB,
  DEFAULT_TIMEOUT_MS,
  envWithToolchain,
  getPack,
  materializeWorkspace,
  MAX_TIMEOUT_MS,
  pathsOf,
  pruneReceipts,
  readProgress,
  readSnapshot,
  savePaperCache,
  saveProgress,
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
  notifyDebug(sessionId: string, event: DebugEvent): void
  notifyLspState(sessionId: string, state: 'ready' | 'stopped' | 'failed', reason?: string): void
  runs: Map<string, Runner>
  /** 正在跑的题目：一道题同时只允许一个运行（工作区是共用的） */
  busy: Set<string>
  /** 上一次成功编译的产物，供「预设」批量用例复用，避免每跑一例重编一次 */
  builds: Map<string, BuildCacheEntry>
  /** 调试会话：sessionId → 会话 + 它占着的忙碌键（停的时候要一起释放） */
  debugs: Map<string, { session: DebugSession; key: string }>
  /** 语言服务：一道题一个，跟 UI 事件起停（不占忙碌键——它不跑学生代码） */
  lsp: LspSlot
}

const keyOf = (examId: string, questionId: string) => `${examId}/${questionId}`

/** 清场时等学生程序结束的上限：正常是毫秒级，卡住的是异常，不能无限等 */
const RUN_KILL_WAIT_MS = 3000

export function attachApi(socket: WebSocket, info: () => EngineInfo): void {
  const runs = new Map<string, Runner>()
  const busy = new Set<string>()
  const builds = new Map<string, BuildCacheEntry>()
  const debugs = new Map<string, { session: DebugSession; key: string }>()

  const send = (payload: unknown) => {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(payload))
  }
  const notifyLspState = (sessionId: string, state: 'ready' | 'stopped' | 'failed', reason?: string): void => {
    const push: LspStatePush = { sessionId, state, reason }
    send({ jsonrpc: '2.0', method: Notify.lspState, params: push })
  }
  const lsp = new LspSlot({
    onDiagnostics: (sessionId, path, diagnostics) => {
      const push: LspDiagnosticsPush = { sessionId, path, diagnostics }
      send({ jsonrpc: '2.0', method: Notify.lspDiagnostics, params: push })
    },
    onState: notifyLspState,
  })

  const ctx: ApiContext = {
    reply: (id, result) => send({ jsonrpc: '2.0', id, result }),
    replyError: (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } }),
    notifyRun: (runId, event) => send({ jsonrpc: '2.0', method: Notify.runEvent, params: { runId, event } }),
    notifyDebug: (sessionId, event) => send({ jsonrpc: '2.0', method: Notify.debugEvent, params: { sessionId, event } }),
    notifyLspState,
    runs,
    busy,
    builds,
    debugs,
    lsp,
  }

  socket.on('close', () => {
    for (const runner of runs.values()) runner.kill()
    runs.clear()
    busy.clear()
    builds.clear()
    // 断开连接 = 这个学生端不再调试了，适配器和被调试进程都要收掉
    for (const item of debugs.values()) void item.session.stop()
    debugs.clear()
    // 语言服务也一起收（它的进程挂在引擎下面，不随页面关闭而消失）
    void ctx.lsp.release()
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

      // ── 调试 ──────────────────────────────────────────
      case Rpc.debugStart: {
        void handleDebugStart(id, params as unknown as DebugStartParams, ctx)
        return
      }
      case Rpc.debugStop: {
        void handleDebugStop(id, ctx, String(params.sessionId ?? ''))
        return
      }
      case Rpc.debugBreakpoints: {
        void handleDebugCall(id, ctx, params, (session) =>
          session.setBreakpoints(String(params.path ?? ''), Array.isArray(params.lines) ? (params.lines as number[]) : []),
        )
        return
      }
      case Rpc.debugContinue: {
        void handleDebugCall(id, ctx, params, (session) => session.continue(Number(params.threadId ?? 1)))
        return
      }
      case Rpc.debugNext: {
        void handleDebugCall(id, ctx, params, (session) => session.next(Number(params.threadId ?? 1)))
        return
      }
      case Rpc.debugStepIn: {
        void handleDebugCall(id, ctx, params, (session) => session.stepIn(Number(params.threadId ?? 1)))
        return
      }
      case Rpc.debugStepOut: {
        void handleDebugCall(id, ctx, params, (session) => session.stepOut(Number(params.threadId ?? 1)))
        return
      }
      case Rpc.debugPause: {
        void handleDebugCall(id, ctx, params, (session) => session.pause(Number(params.threadId ?? 1)))
        return
      }
      case Rpc.debugStackTrace: {
        void handleDebugCall(id, ctx, params, (session) => session.stackTrace(Number(params.threadId ?? 1)))
        return
      }
      case Rpc.debugScopes: {
        void handleDebugCall(id, ctx, params, (session) => session.scopes(Number(params.frameId ?? 0)))
        return
      }
      case Rpc.debugVariables: {
        void handleDebugCall(id, ctx, params, (session) => session.variables(Number(params.variablesReference ?? 0)))
        return
      }
      case Rpc.receiptPrune: {
        const p = params as unknown as ReceiptPruneParams
        void handleReceiptPrune(id, p, ctx)
        return
      }

      // ── 门控进度 ──────────────────────────────────────
      case Rpc.progressSave: {
        void handleProgressSave(id, params as unknown as ProgressSaveParams, ctx)
        return
      }
      case Rpc.progressLoad: {
        void handleProgressLoad(id, params as unknown as ProgressLoadParams, ctx)
        return
      }

      // ── 语言智能（LSP）────────────────────────────────
      case Rpc.lspStart: {
        void handleLspStart(id, params as unknown as LspStartParams, ctx)
        return
      }
      case Rpc.lspStop: {
        void handleLspStop(id, ctx)
        return
      }
      case Rpc.lspFocus: {
        void handleLspFocus(id, params as unknown as LspFocusParams, ctx)
        return
      }
      case Rpc.lspChange: {
        handleLspChange(id, params as unknown as LspChangeParams, ctx)
        return
      }
      case Rpc.lspCompletion: {
        void handleLspCompletion(id, params as unknown as LspTextParams, ctx)
        return
      }
      case Rpc.lspHover: {
        void handleLspHover(id, params as unknown as LspTextParams, ctx)
        return
      }
      case Rpc.lspDefinition: {
        void handleLspDefinition(id, params as unknown as LspTextParams, ctx)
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
      // 这场考试的会话目录要先授权给容器身份：编译要读工作区、写 build\（prelude 也在那儿）
      await ensureWorkspaceGranted(dirname(paths.sessionDir))
      built = await compileQuestion({
        pack,
        paths,
        entryFile,
        extraArgs: params.compileArgs,
        sandbox: sandboxSpec(),
      })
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

    // 策略只允许编译（`policy.run: false`）：编译通过就当正常收尾，不 spawn 学生程序
    if (params.compileOnly === true) {
      release()
      emit({ type: 'exited', exitCode: 0, stopReason: 'exit', durationMs: built.durationMs })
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
        sandbox: sandboxSpec(),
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
    const report = await teardownSession({
      examId: params.examId,
      mode: params.mode === 'keep' ? 'keep' : 'clear',
      deps: {
        // 先停学生程序，并且**等到真的结束**：不然 build\main.exe 被占着，删目录撞 EBUSY。
        // 一台机器只有一个学生，清场时把在跑的全停掉（不会有"别人那场"的进程）。
        stopRuns: async () => {
          const list = [...ctx.runs.entries()]
          await Promise.all(list.map(([, runner]) => runner.killAndWait(RUN_KILL_WAIT_MS)))
          for (const [runId] of list) ctx.runs.delete(runId)
          ctx.busy.clear()
          return list.length
        },
        stopDebugs: async () => {
          for (const item of [...ctx.debugs.values()]) {
            try {
              await item.session.stop()
            } catch (err) {
              console.warn(`[engine] 收调试会话出错（忽略）：${(err as Error).message}`)
            }
          }
          ctx.debugs.clear()
          ctx.busy.clear()
        },
        stopLsp: async () => {
          await ctx.lsp.release()
        },
      },
    })
    if (report.killed > 0) console.log(`[engine] 清场：先停了 ${report.killed} 个学生程序`)
    if (report.retries > 0) console.log(`[engine] 清场：重试 ${report.retries} 次才删掉 ${params.examId}`)
    ctx.reply(id, { removed: report.removed, killed: report.killed })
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

// ── 门控进度 ────────────────────────────────────────────
//
// 只增不减的"锁过哪几段 / 通过了哪几个 gate"。落盘是刚需：
// 不落的话刷新一次就解锁，等于门控没做。

async function handleProgressSave(
  id: unknown,
  params: ProgressSaveParams,
  ctx: ApiContext,
): Promise<void> {
  try {
    const savedAt = await saveProgress(params.examId, params.progress)
    ctx.reply(id, { savedAt })
  } catch (err) {
    ctx.replyError(id, -32000, `门控进度落盘失败：${(err as Error).message}`)
  }
}

async function handleProgressLoad(
  id: unknown,
  params: ProgressLoadParams,
  ctx: ApiContext,
): Promise<void> {
  try {
    const progress = await readProgress(params.examId)
    const result: ProgressLoadResult = { progress: progress as ProgressLoadResult['progress'] }
    ctx.reply(id, result)
  } catch (err) {
    ctx.replyError(id, -32000, `读门控进度失败：${(err as Error).message}`)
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

// ── 调试 ────────────────────────────────────────────────
//
// 一个题目同一时刻只能是"运行中"或"调试中"：两者占同一个忙碌键。

async function handleDebugStart(id: unknown, params: DebugStartParams, ctx: ApiContext): Promise<void> {
  const key = keyOf(params.examId, params.questionId)
  if (ctx.busy.has(key)) {
    ctx.replyError(id, -32603, '这道题正在运行或调试，请先停止')
    return
  }

  ctx.busy.add(key)
  const sessionId = randomUUID()
  /**
   * 会话**自己**收尾时要放锁（程序跑完 / 适配器被杀 / 被 disconnect）。
   *
   * 不放的后果不是"少清理一个进程"，而是**这道题再也调试不了**：前端收到 terminated 就回
   * 「运行测试」，而「停止」按钮只在调试态出现——用户没有任何入口再发一次 debug.stop，
   * 只能刷新页面（刷新才会走到 socket close 的 busy.clear()）。
   */
  const finished = new Set<string>()
  const outcome = await startDebug(params, (event) => {
    ctx.notifyDebug(sessionId, event)
    if (event.type !== 'exited' && event.type !== 'terminated') return
    // 两种时序都要兜：登记之后结束（直接放锁）、登记之前就结束（记下来，set 完再放）
    if (ctx.debugs.has(sessionId)) releaseDebugSession(ctx, sessionId)
    else finished.add(sessionId)
  })

  if (!outcome.ok) {
    ctx.busy.delete(key)
    // 编译失败也算"正常返回"：界面要拿到诊断列表才能显示是哪一行出的问题
    const result: DebugStartResult = {
      started: false,
      message: outcome.message,
      diagnostics: outcome.diagnostics,
    }
    ctx.reply(id, result)
    return
  }

  ctx.debugs.set(sessionId, { session: outcome.session, key })
  // 启动过程中程序就跑完了（空程序、入口直接 return）：别把锁留在那儿
  if (finished.has(sessionId)) releaseDebugSession(ctx, sessionId)
  const result: DebugStartResult = { started: true, sessionId }
  ctx.reply(id, result)
}

/** 会话自己走完了：收掉适配器并把忙碌键让出来 */
function releaseDebugSession(ctx: ApiContext, sessionId: string): void {
  const item = ctx.debugs.get(sessionId)
  if (item === undefined) return
  ctx.debugs.delete(sessionId)
  ctx.busy.delete(item.key)
  void item.session.stop().catch(() => {
    /* 适配器可能已经自己死了 */
  })
}

async function handleDebugStop(id: unknown, ctx: ApiContext, sessionId: string): Promise<void> {
  const item = ctx.debugs.get(sessionId)
  if (item === undefined) {
    ctx.reply(id, {})
    return
  }
  ctx.debugs.delete(sessionId)
  ctx.busy.delete(item.key)
  try {
    await item.session.stop()
  } catch {
    /* 收尾失败不影响界面：适配器可能已经自己死了 */
  }
  ctx.reply(id, {})
}

async function handleDebugCall(
  id: unknown,
  ctx: ApiContext,
  params: Record<string, unknown>,
  run: (session: DebugSession) => Promise<unknown>,
): Promise<void> {
  const item = ctx.debugs.get(String(params.sessionId ?? ''))
  if (item === undefined) {
    ctx.replyError(id, -32602, '调试会话不存在或已结束')
    return
  }
  try {
    ctx.reply(id, await run(item.session))
  } catch (err) {
    ctx.replyError(id, -32000, (err as Error).message)
  }
}

// ── 语言智能（LSP） ────────────────────────────────────────
//
// 旁路（规格 §8）：所有失败都只是界面上留一行，不弹窗、不挡输入，也不影响运行/调试/交卷。
// 所以这里的错误一律照发给调用方——**由前端决定怎么安静地处理**，引擎不猜。

async function handleLspStart(id: unknown, params: LspStartParams, ctx: ApiContext): Promise<void> {
  try {
    const result: LspStartResult = await ctx.lsp.ensure({
      ...params,
      files: Array.isArray(params.files) ? params.files : [],
      activePath: String(params.activePath ?? ''),
    })
    ctx.reply(id, result)
  } catch (err) {
    ctx.replyError(id, -32000, `语言智能启动失败：${(err as Error).message}`)
  }
}

async function handleLspStop(id: unknown, ctx: ApiContext): Promise<void> {
  try {
    await ctx.lsp.release()
    ctx.reply(id, {})
  } catch (err) {
    ctx.replyError(id, -32000, `收语言服务失败：${(err as Error).message}`)
  }
}

/** 会话必须对得上：切题之后前端还拿旧 sessionId 来问，就是这里挡掉的 */
function sessionOf(ctx: ApiContext, id: unknown, params: { sessionId?: string }): LspSession | null {
  const session = ctx.lsp.active
  if (session === null || session.id !== String(params.sessionId ?? '')) {
    ctx.replyError(id, -32602, '语言智能不可用')
    return null
  }
  return session
}

async function handleLspFocus(id: unknown, params: LspFocusParams, ctx: ApiContext): Promise<void> {
  const session = sessionOf(ctx, id, params)
  if (session === null) return
  try {
    await session.focus(String(params.path ?? ''), String(params.content ?? ''))
    ctx.reply(id, {})
  } catch (err) {
    ctx.replyError(id, -32000, (err as Error).message)
  }
}

function handleLspChange(id: unknown, params: LspChangeParams, ctx: ApiContext): void {
  const session = sessionOf(ctx, id, params)
  if (session === null) return
  try {
    session.change(String(params.path ?? ''), String(params.content ?? ''))
    ctx.reply(id, {})
  } catch (err) {
    ctx.replyError(id, -32000, (err as Error).message)
  }
}

async function handleLspCompletion(id: unknown, params: LspTextParams, ctx: ApiContext): Promise<void> {
  const session = sessionOf(ctx, id, params)
  if (session === null) return
  try {
    const items: LspCompletionItem[] = await session.completion(params.path, params.position)
    ctx.reply(id, { items })
  } catch (err) {
    ctx.replyError(id, -32000, (err as Error).message)
  }
}

async function handleLspHover(id: unknown, params: LspTextParams, ctx: ApiContext): Promise<void> {
  const session = sessionOf(ctx, id, params)
  if (session === null) return
  try {
    const hover: LspHoverResult | undefined = await session.hover(params.path, params.position)
    ctx.reply(id, hover ?? {})
  } catch (err) {
    ctx.replyError(id, -32000, (err as Error).message)
  }
}

async function handleLspDefinition(id: unknown, params: LspTextParams, ctx: ApiContext): Promise<void> {
  const session = sessionOf(ctx, id, params)
  if (session === null) return
  try {
    const location: LspDefinitionResult | undefined = await session.definition(params.path, params.position)
    ctx.reply(id, location ?? {})
  } catch (err) {
    ctx.replyError(id, -32000, (err as Error).message)
  }
}