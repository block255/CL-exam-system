/**
 * 重跑：只用来复核（看完整输入/期望/实际、看是不是偶发），**不写成绩**。
 *
 * 与 `grade.ts` 的区别只有一个：这里要完整输出，不裁 200 字符预览、不算分。
 * 工作区建在 `<dataRoot>/<batchId>/rerun/` 下，跑完即删；学生代码仍然只在
 * `runner-core` 起的子进程里跑（跟判题同一条路）。
 */
import { createHash } from 'node:crypto'
import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { unzipSync } from 'fflate'
import {
  describeExit,
  stdoutMatches,
  type CaseExpect,
  type CaseVerdict,
  type CodeKey,
  type Paper,
  type SourceFile,
  type StopReason,
  type SubmissionPackage,
} from '@hust-exam/shared'
import {
  cleanBuild,
  compileQuestion,
  configureRunnerCore,
  ensureWorkspaceGranted,
  envWithToolchain,
  getPack,
  initSandbox,
  loadBuiltinPacks,
  materializeWorkspace,
  probePack,
  startProcess,
  type LanguagePack,
  type QuestionPaths,
  type SandboxSpec,
} from '@hust-exam/runner-core'
import { loadInputs } from './batch.ts'
import type { RerunCase, RerunJob, RerunResult } from './rerun-types.ts'

const decoder = new TextDecoder()
const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')

export async function runRerun(job: RerunJob): Promise<RerunResult> {
  // 重跑 worker 也是独立进程：先把沙箱状态初始化，ensureWorkspaceGranted 才不是空操作。
  if (job.sandbox !== undefined) {
    const state = await initSandbox({ hostPath: job.sandbox.host, toolsRoot: job.toolsRoot })
    if (state.host === null) throw new Error(`沙箱未就绪：${state.reason}`)
  }
  const { batch, answer } = await loadInputs(job.batchPath, job.answerPath)
  const student = batch.students.find((item) => item.studentId === job.studentId)
  if (student === undefined) throw new Error(`名单里没有学号 ${job.studentId}`)

  const submissionBytes = batch.submissions.get(job.studentId)
  if (submissionBytes === undefined) {
    const reason = batch.submissionErrors.get(job.studentId)
    throw new Error(reason !== undefined ? `提交包校验失败：${reason}` : '这个学生没有提交')
  }

  const key = answer.answer.subs[job.subId]
  if (key === undefined) throw new Error(`答案里没有小问 ${job.subId}`)
  if (key.kind !== 'code') throw new Error(`${job.subId} 不是编程题`)

  const entries = unzipSync(submissionBytes)
  const submission = parseSubmission(entries)
  const codeValue = submission.answers[job.subId]
  if (codeValue === undefined || codeValue.kind !== 'code') throw new Error('这个学生没有交这道题的代码')

  const paperSub = findPaperSub(batch.paper, job.subId)
  const paperCode = paperSub?.answer.kind === 'code' ? paperSub.answer : undefined

  const submittedFiles = collectFiles(entries, job.subId)
  const materialized = new Map<string, SourceFile>()
  for (const file of codeValue.files) {
    const content = submittedFiles.get(file.path)
    if (content === undefined) throw new Error(`缺少文件 ${file.path}`)
    if (sha256(new TextEncoder().encode(content)) !== file.sha256) throw new Error(`文件 ${file.path} 哈希不符`)
    materialized.set(file.path, {
      path: file.path,
      content,
      role: file.role === 'readonly' ? 'readonly' : 'editable',
    })
  }
  for (const file of paperCode?.files ?? []) {
    if (file.role === 'readonly') {
      materialized.set(file.path, { path: file.path, content: file.content, role: 'readonly' })
    }
  }
  if (materialized.size === 0) throw new Error('这道题没有代码文件')

  configureRunnerCore({
    toolsRoot: job.toolsRoot,
    dataRoot: job.workRoot,
    installRoot: job.installRoot,
    languagesDir: job.languagesDir,
    runtimeDir: job.runtimeDir,
  })
  loadBuiltinPacks()

  const pack = getPack(key.language)
  if (pack === undefined) throw new Error(`这台机器上没有 ${key.language} 的语言包`)
  await probePack(pack)
  if (pack.available !== true) throw new Error(pack.unavailableReason ?? `${key.language} 的工具链用不了`)

  const workDir = join(job.workRoot, safeSegment(job.studentId), safeSegment(job.subId))
  const paths: QuestionPaths = {
    sessionDir: workDir,
    workspaceDir: join(workDir, 'workspace'),
    buildDir: join(workDir, 'build'),
    lspDir: join(workDir, 'lsp'),
  }

  try {
    await rm(workDir, { recursive: true, force: true })
    await mkdir(paths.workspaceDir, { recursive: true })
    await materializeWorkspace(paths, [...materialized.values()])
    // 与判题同一条路径：容器要读 workDir（workspace 里的 main.c）。
    await ensureWorkspaceGranted(workDir)
    await cleanBuild(paths)

    const built = await compileQuestion({
      pack,
      paths,
      entryFile: key.entryFile,
      ...(paperCode?.compileArgs !== undefined ? { extraArgs: paperCode.compileArgs } : {}),
      ...(job.sandbox !== undefined ? { sandbox: job.sandbox } : {}),
    })
    const diagnostics = built.diagnostics.map((item) => `${item.file}:${item.line}:${item.column} ${item.message}`)

    if (!built.ok) {
      return {
        status: 'ok',
        studentId: job.studentId,
        subId: job.subId,
        language: key.language,
        compile: { ok: false, durationMs: built.durationMs, diagnostics },
        cases: [],
      }
    }

    const selected =
      job.caseName === undefined ? key.cases : key.cases.filter((item) => item.name === job.caseName)
    if (selected.length === 0) throw new Error(`这道题没有用例 ${job.caseName ?? ''}`.trim())

    const cases: RerunCase[] = []
    for (const item of selected) {
      const outcome = await runCase(pack, built, paths, item.stdin, key, job.sandbox)
      const judged = judge(item.expectedStdout, item.expect, outcome)
      cases.push({
        name: item.name,
        verdict: judged.verdict,
        durationMs: outcome.durationMs,
        exitCode: outcome.exitCode,
        stopReason: outcome.stopReason,
        ...(judged.label !== undefined ? { label: judged.label } : {}),
        input: item.stdin,
        expected: item.expect === 'no-crash' ? '' : item.expectedStdout,
        actual: outcome.stdout,
      })
    }

    return {
      status: 'ok',
      studentId: job.studentId,
      subId: job.subId,
      language: key.language,
      compile: { ok: true, durationMs: built.durationMs, diagnostics },
      cases,
    }
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => undefined)
  }
}

interface RawOutcome {
  stdout: string
  stderr: string
  exitCode: number | null
  stopReason: StopReason
  durationMs: number
  error?: string
}

function runCase(
  pack: LanguagePack,
  built: { runCommand: string[] },
  paths: QuestionPaths,
  stdin: string,
  key: CodeKey,
  sandbox: SandboxSpec | undefined,
): Promise<RawOutcome> {
  return new Promise<RawOutcome>((resolvePromise) => {
    let stdout = ''
    let stderr = ''
    let done = false
    const finish = (outcome: RawOutcome): void => {
      if (done) return
      done = true
      resolvePromise(outcome)
    }

    try {
      const runner = startProcess(
        {
          command: built.runCommand,
          cwd: paths.workspaceDir,
          env: envWithToolchain(pack, join(paths.buildDir, 'tmp')),
          timeoutMs: key.timeLimitMs ?? 10_000,
          memoryLimitMb: key.memoryLimitMb ?? 512,
          ...(sandbox !== undefined ? { sandbox } : {}),
        },
        {
          onStdout: (data) => {
            stdout += data
          },
          onStderr: (data) => {
            stderr += data
          },
          onExit: (exit) => {
            finish({
              stdout,
              stderr,
              exitCode: exit.exitCode,
              stopReason: exit.stopReason,
              durationMs: exit.durationMs,
            })
          },
        },
      )
      runner.write(stdin)
      runner.eof()
    } catch (error) {
      finish({
        stdout,
        stderr,
        exitCode: null,
        stopReason: 'exit',
        durationMs: 0,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  })
}

function judge(
  expected: string,
  expect: CaseExpect = 'stdout',
  outcome: RawOutcome,
): { verdict: CaseVerdict; label?: string } {
  if (outcome.error !== undefined) return { verdict: 'error', label: outcome.error }
  const exit = describeExit(outcome.exitCode, outcome.stopReason)
  if (exit.kind === 'timeout') return { verdict: 'timeout', label: exit.label }
  if (exit.kind === 'memory') return { verdict: 'mem', label: exit.label }
  if (exit.kind === 'killed' || exit.kind === 'truncated') return { verdict: 'killed', label: exit.label }
  if (exit.kind === 'crash') return { verdict: 'crash', label: exit.label }
  if (expect === 'no-crash') return { verdict: 'pass' }
  return { verdict: stdoutMatches(expected, outcome.stdout) ? 'pass' : 'fail' }
}

function parseSubmission(entries: Record<string, Uint8Array>): SubmissionPackage {
  const raw = entries['submission.json']
  if (raw === undefined) throw new Error('包里没有 submission.json')
  try {
    return JSON.parse(decoder.decode(raw)) as SubmissionPackage
  } catch (error) {
    throw new Error(`submission.json 读不出来：${errorText(error)}`)
  }
}

function collectFiles(entries: Record<string, Uint8Array>, subId: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const [entry, bytes] of Object.entries(entries)) {
    const match = /^files\/([^/]+)\/(.+)$/.exec(entry)
    if (match === null) continue
    const entrySub = match[1]
    const path = match[2]
    if (entrySub === undefined || path === undefined || entrySub !== subId) continue
    out.set(path, decoder.decode(bytes))
  }
  return out
}

function findPaperSub(paper: Paper, subId: string) {
  for (const section of paper.sections) {
    for (const question of section.questions) {
      const found = question.subs.find((sub) => sub.id === subId)
      if (found !== undefined) return found
    }
  }
  return undefined
}

function safeSegment(value: string): string {
  const out = value.replace(/[^\w.-]/g, '_')
  return out === '' || out === '.' || out === '..' ? '_' : out
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
