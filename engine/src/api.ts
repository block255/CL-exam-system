/**
 * 对外 RPC：一条 WS 连接 = 一个学生端。
 *
 * 只做"转发与编排"，编译/运行/解析各自在 build.ts / runner.ts 里。
 */
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { WebSocket } from 'ws'
import { Notify, Rpc, type EngineInfo, type RunEvent, type RunStartParams } from '@hust-exam/shared'
import { compileQuestion } from './build.ts'
import { DEFAULT_MEMORY_LIMIT_MB, DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS } from './config.ts'
import { envWithToolchain, getPack, type LanguagePack } from './languages.ts'
import { startProcess, type Runner } from './runner.ts'
import { cleanBuild, materializeWorkspace, pathsOf } from './workspace.ts'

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
