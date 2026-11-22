/**
 * 参考解执行的核心：编译一次、逐条跑用例、归一化、判断成败。
 *
 * 这里**不碰 Electron / IPC**（worker 与测试都直接调它），路径全部由调用方给。
 * 规格见 `notes/design/试卷编辑器/架构.md` §6 与 `编辑模型.md` §10。
 *
 * 三条口径必须与判题器一致（否则"编辑器生成的对、判题却不过"）：
 *  1. 编译参数：语言包命令 + 题目自己的 `compileArgs`；
 *  2. 时限 / 内存：`judgeTimeLimitMs`（缺省 1000）/ `memoryLimitMb`（缺省 512）；
 *  3. 输出归一化：`@hust-exam/shared` 的 `normalizeStdout`。
 */
import { join } from 'node:path'
import { describeExit, normalizeStdout, type BuildDiagnostic, type StopReason } from '@hust-exam/shared'
import {
  cleanBuild,
  compileQuestion,
  configureRunnerCore,
  envWithToolchain,
  getPack,
  loadBuiltinPacks,
  materializeWorkspace,
  probePack,
  startProcess,
  type BuildResult,
  type LanguagePack,
  type QuestionPaths,
  type Runner,
} from '@hust-exam/runner-core'
import type { CaseResult, ReferenceJob } from './reference-protocol.ts'

export interface ReferenceJobHooks {
  /** 编译结束（成功或失败）时回调一次 */
  onCompile?(result: BuildResult): void
  /** 每跑完一条用例回调一次（成功与失败都回） */
  onCase?(result: CaseResult): void
  /** 取消标记：在两条用例之间检查 */
  isCancelled?(): boolean
  /** 当前正在跑的子进程：取消时由 worker 用它 `killAndWait()` */
  registerRunner?(runner: Runner | null): void
}

export interface ReferenceJobOutcome {
  ok: boolean
  /** 编译失败 / 环境不可用时给人看的一句话 */
  message?: string
  diagnostics: BuildDiagnostic[]
  results: CaseResult[]
  canceled: boolean
}

/** 一次任务的目录形状；`workDir` 由 worker 或测试给。 */
export function pathsOfJob(workDir: string): QuestionPaths {
  return {
    sessionDir: workDir,
    workspaceDir: join(workDir, 'workspace'),
    buildDir: join(workDir, 'build'),
    lspDir: join(workDir, 'lsp'),
  }
}

export async function runReferenceJob(
  job: ReferenceJob,
  workDir: string,
  hooks: ReferenceJobHooks = {},
): Promise<ReferenceJobOutcome> {
  const empty = (): ReferenceJobOutcome => ({ ok: false, diagnostics: [], results: [], canceled: false })

  configureRunnerCore({
    toolsRoot: job.toolsRoot,
    dataRoot: job.workRoot,
    installRoot: job.installRoot,
    languagesDir: job.languagesDir,
    runtimeDir: job.runtimeDir,
  })
  loadBuiltinPacks()

  const pack = getPack(job.language)
  if (pack === undefined) {
    return { ...empty(), message: `这台机器上没有 ${job.language} 的语言包（${job.languagesDir}）` }
  }
  await probePack(pack)
  if (pack.available !== true) {
    return { ...empty(), message: pack.unavailableReason ?? `${job.language} 的工具链用不了` }
  }

  const paths = pathsOfJob(workDir)
  try {
    await materializeWorkspace(paths, job.files)
    await cleanBuild(paths)
  } catch (error) {
    return { ...empty(), message: `准备参考解工作区失败：${errorText(error)}` }
  }

  let built: BuildResult
  try {
    built = await compileQuestion({
      pack,
      paths,
      entryFile: job.entryFile,
      ...(job.compileArgs !== undefined ? { extraArgs: job.compileArgs } : {}),
    })
  } catch (error) {
    return { ...empty(), message: `编译异常：${errorText(error)}` }
  }
  hooks.onCompile?.(built)

  if (!built.ok) {
    return {
      ...empty(),
      diagnostics: built.diagnostics,
      message: built.reason ?? '编译失败',
    }
  }

  const results: CaseResult[] = []
  for (const item of job.cases) {
    if (hooks.isCancelled?.() === true) return { ok: false, diagnostics: [], results, canceled: true }

    const result = await runOneCase(job, pack, built, paths, item.index, item.stdin, hooks)
    if (hooks.isCancelled?.() === true) return { ok: false, diagnostics: [], results, canceled: true }

    results.push(result)
    hooks.onCase?.(result)
  }

  return { ok: true, diagnostics: [], results, canceled: false }
}

function runOneCase(
  job: ReferenceJob,
  pack: LanguagePack,
  built: BuildResult,
  paths: QuestionPaths,
  index: number,
  stdin: string,
  hooks: ReferenceJobHooks,
): Promise<CaseResult> {
  return new Promise<CaseResult>((resolvePromise) => {
    const started = Date.now()
    let stdout = ''
    let stderr = ''
    let done = false

    const finish = (result: CaseResult): void => {
      if (done) return
      done = true
      hooks.registerRunner?.(null)
      resolvePromise(result)
    }

    let runner: Runner
    try {
      runner = startProcess(
        {
          command: built.runCommand,
          cwd: paths.workspaceDir,
          env: envWithToolchain(pack, join(paths.buildDir, 'tmp')),
          timeoutMs: job.timeoutMs,
          memoryLimitMb: job.memoryLimitMb,
        },
        {
          onStdout: (data) => {
            stdout += data
          },
          onStderr: (data) => {
            stderr += data
          },
          onExit: (exit) => {
            const ok = exit.exitCode === 0 && exit.stopReason === 'exit'
            finish({
              index,
              ok,
              stdout: normalizeStdout(stdout),
              exitCode: exit.exitCode,
              stopReason: exit.stopReason,
              durationMs: exit.durationMs,
              ...(ok ? {} : { message: describeFailure(exit.stopReason, exit.exitCode, job.timeoutMs, stderr) }),
            })
          },
        },
      )
    } catch (error) {
      finish({
        index,
        ok: false,
        stdout: '',
        exitCode: null,
        stopReason: 'exit',
        durationMs: Date.now() - started,
        message: `起不了参考解：${errorText(error)}`,
      })
      return
    }

    hooks.registerRunner?.(runner)
    runner.write(stdin)
    runner.eof()
  })
}

/** 失败原因：复用 shared 的"人话版"，再补一句时限或 stderr 首行。 */
function describeFailure(
  stopReason: StopReason,
  exitCode: number | null,
  timeoutMs: number,
  stderr: string,
): string {
  const info = describeExit(exitCode, stopReason)
  if (info.kind === 'timeout') return `${info.label}（>${timeoutMs} ms）`
  if (info.kind === 'killed' || info.kind === 'truncated' || info.kind === 'memory') return info.label
  const first = stderr
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line !== '')
  return first === undefined ? info.label : `${info.label}：${first.slice(0, 160)}`
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
