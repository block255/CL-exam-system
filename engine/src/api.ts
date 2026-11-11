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
import { DEFAULT_TIMEOUT_MS } from './config.ts'
import { envWithToolchain, getPack, type LanguagePack } from './languages.ts'
import { startProcess, type Runner } from './runner.ts'
import { cleanBuild, materializeWorkspace, pathsOf } from './workspace.ts'

interface ApiContext {
  reply(id: unknown, result: unknown): void
  replyError(id: unknown, code: number, message: string): void
  notifyRun(runId: string, event: RunEvent): void
  runs: Map<string, Runner>
}

export function attachApi(socket: WebSocket, info: () => EngineInfo): void {
  const runs = new Map<string, Runner>()

  const send = (payload: unknown) => {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(payload))
  }
  const ctx: ApiContext = {
    reply: (id, result) => send({ jsonrpc: '2.0', id, result }),
    replyError: (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } }),
    notifyRun: (runId, event) => send({ jsonrpc: '2.0', method: Notify.runEvent, params: { runId, event } }),
    runs,
  }

  socket.on('close', () => {
    for (const runner of runs.values()) runner.kill()
    runs.clear()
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
  if (!Array.isArray(params.files) || params.files.length === 0) return ctx.replyError(id, -32602, '没有文件可编译')

  let entryFile: string
  try {
    entryFile = resolveEntry(pack, params)
  } catch (err) {
    return ctx.replyError(id, -32602, (err as Error).message)
  }

  const paths = pathsOf(params.examId, params.questionId)
  try {
    await materializeWorkspace(paths, params.files)
    await cleanBuild(paths)
  } catch (err) {
    return ctx.replyError(id, -32602, (err as Error).message)
  }

  const runId = randomUUID()
  const emit = (event: RunEvent) => ctx.notifyRun(runId, event)
  ctx.reply(id, { runId })

  emit({ type: 'build-started' })

  let build: Awaited<ReturnType<typeof compileQuestion>>
  try {
    build = await compileQuestion({ pack, paths, entryFile, extraArgs: params.compileArgs })
  } catch (err) {
    emit({ type: 'failed', message: `编译异常：${(err as Error).message}` })
    return
  }

  emit({ type: 'build-finished', ok: build.ok, durationMs: build.durationMs, diagnostics: build.diagnostics })
  if (!build.ok) {
    console.warn(`[engine] 编译失败 ${params.questionId}: ${build.reason ?? '未知原因'}`)
    emit({ type: 'exited', exitCode: null, stopReason: 'exit', durationMs: build.durationMs })
    return
  }

  const timeoutMs = Math.min(params.timeoutMs ?? DEFAULT_TIMEOUT_MS, pack.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  let finished = false

  let runner: Runner
  try {
    runner = startProcess(
      {
        command: build.runCommand,
        cwd: paths.workspaceDir,
        env: envWithToolchain(pack, join(paths.buildDir, 'tmp')),
        timeoutMs,
      },
      {
        onStdout: (data) => emit({ type: 'stdout', data }),
        onStderr: (data) => emit({ type: 'stderr', data }),
        onExit: (result) => {
          finished = true
          ctx.runs.delete(runId)
          emit({ type: 'exited', ...result })
        },
      },
    )
  } catch (err) {
    emit({ type: 'failed', message: `无法启动：${(err as Error).message}` })
    return
  }

  // 程序可能在上面的同步返回前排完（极短命进程），别把尸体留在表里
  if (finished) return
  ctx.runs.set(runId, runner)
}

function resolveEntry(pack: LanguagePack, params: RunStartParams): string {
  if (params.entryFile !== undefined && params.entryFile !== '') {
    if (params.files.some((f) => f.path === params.entryFile)) return params.entryFile
    throw new Error(`入口文件不存在：${params.entryFile}`)
  }
  const hit = params.files.find((f) => pack.extensions.some((ext) => f.path.toLowerCase().endsWith(ext)))
  if (!hit) throw new Error(`没有 ${pack.extensions.join(' / ')} 文件`)
  return hit.path
}
