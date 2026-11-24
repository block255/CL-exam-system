/**
 * 判一个学生：客观题直接比；编程题铺工作区、编译一次、跑全部用例。
 *
 * 这一层碰文件系统与 `runner-core`（编译/运行），但**不碰 Electron**：
 * worker 用它跑，测试也直接用它跑。
 * 规格见 `notes/design/判题器/判题流程.md` §3–§5。
 */
import { createHash } from 'node:crypto'
import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { unzipSync } from 'fflate'
import {
  type AnswerFile,
  type AnswerKey,
  type AnswerValue,
  type CaseResult,
  type CodeDetail,
  type Paper,
  type SourceFile,
  type SubDetail,
  type SubQuestion,
  type SubmissionPackage,
  type SubResult,
  type StudentResult,
} from '@hust-exam/shared'
import {
  computeAutoTotal,
  computeTotal,
  scoreBlank,
  scoreChoice,
  scoreCode,
} from '@hust-exam/grader-core'
import {
  cleanBuild,
  compileQuestion,
  configureRunnerCore,
  ensureWorkspaceGranted,
  envWithToolchain,
  getPack,
  hostFailureFrom,
  loadBuiltinPacks,
  materializeWorkspace,
  probePack,
  startProcess,
  type LanguagePack,
  type QuestionPaths,
  type Runner,
  type SandboxSpec,
} from '@hust-exam/runner-core'
import { judgeCase, type CaseOutcome } from './judge.ts'

export class GradeCancelled extends Error {
  constructor() {
    super('判题已取消')
    this.name = 'GradeCancelled'
  }
}

/**
 * 判题环境本身出问题（语言包/工具链/工作区/进程起不来）。
 *
 * 这类错误**不记到学生头上**：worker 收到后发 `fatal`，整批停；修好环境再继续。
 */
export class GradeEnvironmentError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'GradeEnvironmentError'
  }
}

export interface GradeOptions {
  toolsRoot: string
  languagesDir: string
  runtimeDir: string
  installRoot: string
  /** 每题工作区放这儿：`<workRoot>/<studentId>/<subId>/` */
  workRoot: string
  sandbox?: SandboxSpec
  /** 答案里没写时限时用；编辑器导出的答案总显式写 */
  timeLimitFallbackMs?: number
  memoryFallbackMb?: number
}

export interface GradeHooks {
  /** 开始判某人的某个小问（给进度条用） */
  onSub?(studentId: string, subId: string): void
  /** 一个小问判完（给"当前学生的小问进度"用） */
  onSubDone?(): void
  /**
   * 完成 N 格（给进度条用）：小问本身 1 格，编程小问的每条用例再 1 格。
   * 未作答 / 编译失败的编程小问，没跑的用例在判完时一次补齐，保证累计不会停在半路。
   */
  onUnit?(units: number): void
  isCancelled?(): boolean
  /** 当前正在跑的子进程；取消时杀它 */
  registerRunner?(runner: Runner | null): void
}

const decoder = new TextDecoder()
const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')

export async function gradeStudent(input: {
  studentId: string
  name: string
  /** 校验过的提交包 zip 字节；不交卷的学生给 undefined */
  submission?: Uint8Array
  /** 提交包校验失败的原因（该生 error，不再往下判） */
  submissionError?: string
  paper: Paper
  answer: AnswerFile
  options: GradeOptions
  hooks?: GradeHooks
}): Promise<StudentResult> {
  const { studentId, name, paper, answer, options } = input
  const gradedAt = new Date().toISOString()

  if (input.submissionError !== undefined) {
    return corruptStudent(studentId, name, `提交包校验失败：${input.submissionError}`)
  }
  if (input.submission === undefined) {
    return { studentId, name, status: 'missing', autoTotal: 0, total: 0, subs: [] }
  }

  let entries: Record<string, Uint8Array>
  try {
    entries = unzipSync(input.submission)
  } catch (error) {
    return corruptStudent(studentId, name, `提交包打不开：${errorText(error)}`)
  }

  let submission: SubmissionPackage
  try {
    const raw = entries['submission.json']
    if (raw === undefined) throw new Error('包里没有 submission.json')
    submission = JSON.parse(decoder.decode(raw)) as SubmissionPackage
  } catch (error) {
    return corruptStudent(studentId, name, `submission.json 读不出来：${errorText(error)}`)
  }

  if (submission.contract !== 'submission') {
    return corruptStudent(studentId, name, `submission.contract 应为 submission，实际是 ${String(submission.contract)}`)
  }
  if (submission.paperSha256 !== answer.paperSha256) {
    return corruptStudent(studentId, name, '提交里的 paperSha256 与答案不一致')
  }
  if (submission.examId !== answer.examId) {
    return corruptStudent(studentId, name, '提交里的 examId 与答案不一致')
  }
  const extra = Object.keys(submission.answers).filter((subId) => answer.subs[subId] === undefined)
  if (extra.length > 0) {
    return corruptStudent(studentId, name, `提交里有答案里没有的小问：${extra.join('、')}`)
  }

  const filesBySub = collectSubmissionFiles(entries)
  configureRunnerCore({
    toolsRoot: options.toolsRoot,
    dataRoot: options.workRoot,
    installRoot: options.installRoot,
    languagesDir: options.languagesDir,
    runtimeDir: options.runtimeDir,
  })
  loadBuiltinPacks()

  const subs: SubResult[] = []

  for (const section of paper.sections) {
    for (const question of section.questions) {
      for (const paperSub of question.subs) {
        const key = answer.subs[paperSub.id]
        if (key === undefined) continue // 抽屉 / 不判分的小问
        if (input.hooks?.isCancelled?.() === true) throw new GradeCancelled()

        input.hooks?.onSub?.(studentId, paperSub.id)
        const value = submission.answers[paperSub.id]

        if (key.kind === 'choice') {
          const chosen = value?.kind === 'choice' ? value.value : []
          const scored = scoreChoice(key, chosen)
          const detail = { chosen, correct: [...key.correct] }
          subs.push(toSubResult(paperSub.id, key, scored.score, scored.verdict, detail))
          input.hooks?.onUnit?.(1)
          input.hooks?.onSubDone?.()
          continue
        }

        if (key.kind === 'blank') {
          const values = value?.kind === 'blank' ? value.value : []
          const scored = scoreBlank(key, values)
          const detail = { blanks: scored.slots }
          subs.push(toSubResult(paperSub.id, key, scored.score, scored.verdict, detail))
          input.hooks?.onUnit?.(1)
          input.hooks?.onSubDone?.()
          continue
        }

        // code
        const codeValue = value?.kind === 'code' ? value : undefined
        if (codeValue === undefined) {
          subs.push(toSubResult(paperSub.id, key, 0, 'unanswered'))
          input.hooks?.onUnit?.(1 + key.cases.length)
          input.hooks?.onSubDone?.()
          continue
        }
        const outcome = await gradeCodeSub({
          studentId,
          paperSub,
          key,
          codeValue,
          files: filesBySub.get(paperSub.id) ?? new Map(),
          options,
          hooks: input.hooks,
        })
        if (outcome.corrupt !== undefined) return corruptStudent(studentId, name, outcome.corrupt)
        subs.push(outcome.sub)
      }
    }
  }

  return {
    studentId,
    name,
    status: 'graded',
    autoTotal: computeAutoTotal(subs),
    total: computeTotal(subs),
    gradedAt,
    subs,
  }
}

function corruptStudent(studentId: string, name: string, detail: string): StudentResult {
  return {
    studentId,
    name,
    status: 'error',
    autoTotal: 0,
    total: 0,
    subs: [],
    error: `交卷文件损坏：${detail}`,
  }
}

function toSubResult(
  subId: string,
  key: AnswerKey,
  score: number,
  verdict: SubResult['verdict'],
  detail?: SubDetail,
): SubResult {
  return {
    subId,
    questionId: key.questionId,
    kind: key.kind,
    max: key.max,
    autoScore: score,
    score,
    verdict,
    ...(detail !== undefined ? { detail } : {}),
  }
}

function collectSubmissionFiles(entries: Record<string, Uint8Array>): Map<string, Map<string, string>> {
  const out = new Map<string, Map<string, string>>()
  for (const [entry, bytes] of Object.entries(entries)) {
    const match = /^files\/([^/]+)\/(.+)$/.exec(entry)
    if (match === null) continue
    const subId = match[1]
    const path = match[2]
    if (subId === undefined || path === undefined) continue
    let files = out.get(subId)
    if (files === undefined) {
      files = new Map()
      out.set(subId, files)
    }
    files.set(path, decoder.decode(bytes))
  }
  return out
}

async function gradeCodeSub(input: {
  studentId: string
  paperSub: SubQuestion
  key: Extract<AnswerKey, { kind: 'code' }>
  codeValue: Extract<AnswerValue, { kind: 'code' }>
  files: Map<string, string>
  options: GradeOptions
  hooks?: GradeHooks
}): Promise<{ sub: SubResult; corrupt?: string }> {
  const { studentId, paperSub, key, codeValue, files, options, hooks } = input
  const workDir = join(options.workRoot, safeSegment(studentId), safeSegment(paperSub.id))
  const paths: QuestionPaths = {
    sessionDir: workDir,
    workspaceDir: join(workDir, 'workspace'),
    buildDir: join(workDir, 'build'),
    lspDir: join(workDir, 'lsp'),
  }

  // 学生交的文件 + 试卷里的只读原文（后者覆盖前者）
  const materialized = new Map<string, SourceFile>()
  for (const file of codeValue.files) {
    const content = files.get(file.path)
    if (content === undefined) {
      return { sub: toSubResult(paperSub.id, key, 0, 'error'), corrupt: `${paperSub.id} 缺少文件 ${file.path}` }
    }
    if (sha256(new TextEncoder().encode(content)) !== file.sha256) {
      return { sub: toSubResult(paperSub.id, key, 0, 'error'), corrupt: `${paperSub.id} 的文件 ${file.path} 哈希不符` }
    }
    materialized.set(file.path, { path: file.path, content, role: file.role === 'readonly' ? 'readonly' : 'editable' })
  }
  const paperCode = paperSub.answer.kind === 'code' ? paperSub.answer : undefined
  for (const file of paperCode?.files ?? []) {
    if (file.role === 'readonly') {
      materialized.set(file.path, { path: file.path, content: file.content, role: 'readonly' })
    }
  }

  if (materialized.size === 0) {
    hooks?.onUnit?.(1 + key.cases.length)
    hooks?.onSubDone?.()
    return { sub: toSubResult(paperSub.id, key, 0, 'unanswered') }
  }

  const pack = getPack(key.language)
  if (pack === undefined) {
    throw new GradeEnvironmentError(`这台机器上没有 ${key.language} 的语言包`)
  }
  await probePack(pack)
  if (pack.available !== true) {
    throw new GradeEnvironmentError(pack.unavailableReason ?? `${key.language} 的工具链用不了`)
  }

  try {
    await rm(workDir, { recursive: true, force: true })
    await mkdir(paths.workspaceDir, { recursive: true })
    await materializeWorkspace(paths, [...materialized.values()])
    // 先落文件、再授 ACL：容器要读 workDir（workspace 里的 main.c）；不授时 cc1 会报 Permission denied。
    await ensureWorkspaceGranted(workDir)
    await cleanBuild(paths)
  } catch (error) {
    throw new GradeEnvironmentError(`准备 ${paperSub.id} 工作区失败：${errorText(error)}`)
  }

  let built
  try {
    built = await compileQuestion({
      pack,
      paths,
      entryFile: key.entryFile,
      ...(paperCode?.compileArgs !== undefined ? { extraArgs: paperCode.compileArgs } : {}),
      ...(options.sandbox !== undefined ? { sandbox: options.sandbox } : {}),
    })
  } catch (error) {
    throw new GradeEnvironmentError(`编译异常：${errorText(error)}`)
  }

  // 容器宿主/容器 TEMP 坏了不是学生的错：整批停，不记这个学生的分（判题流程 §6）。
  if (built.hostFailure !== undefined) {
    throw new GradeEnvironmentError(`判题环境异常（容器宿主）：${built.hostFailure}`)
  }

  const compile = {
    ok: built.ok,
    durationMs: built.durationMs,
    diagnosticCount: built.diagnostics.length,
    ...(built.diagnostics.length > 0 ? { diagnostics: built.diagnostics.slice(0, 20) } : {}),
  } satisfies CodeDetail['compile']

  // 小问本身算 1 格（编译 / 铺工作区都含在里面）；用例各算 1 格。
  hooks?.onUnit?.(1)

  if (!built.ok) {
    const result = await scoreCode(key, [], false)
    const detail: CodeDetail = { language: key.language, compile, cases: [] }
    // 编译没过，用例不会跑：把它们的格一次补齐，进度条不会停在半路。
    hooks?.onUnit?.(key.cases.length)
    hooks?.onSubDone?.()
    await rm(workDir, { recursive: true, force: true }).catch(() => undefined)
    return { sub: toSubResult(paperSub.id, key, result.score, result.verdict, detail) }
  }

  const cases: CaseResult[] = []
  let caseError: string | undefined
  try {
    for (const item of key.cases) {
      if (hooks?.isCancelled?.() === true) throw new GradeCancelled()
      const outcome = await runCase(pack, built, paths, item.stdin, key, options, hooks)
      const judged = judgeCase(item.expectedStdout, outcome, item.expect)
      if (judged.verdict === 'error') caseError = `${item.name}：判题过程出错`
      cases.push({
        name: item.name,
        verdict: judged.verdict,
        score: judged.verdict === 'pass' ? item.score : 0,
        max: item.score,
        durationMs: judged.durationMs,
        ...(judged.expectedPreview !== '' ? { expectedPreview: judged.expectedPreview } : {}),
        ...(judged.actualPreview !== '' ? { actualPreview: judged.actualPreview } : {}),
        stopReason: judged.stopReason,
        exitCode: judged.exitCode,
        ...(judged.label !== undefined ? { label: judged.label } : {}),
      })
      hooks?.onUnit?.(1)
    }
  } catch (error) {
    if (error instanceof GradeCancelled) throw error
    caseError = errorText(error)
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => undefined)
  }

  if (caseError !== undefined) {
    throw new GradeEnvironmentError(`判题环境异常：${caseError}`)
  }

  const scored = await scoreCode(key, cases.map((item) => ({
    name: item.name,
    verdict: item.verdict,
    score: item.max,
    max: item.max,
  })), true)
  const detail: CodeDetail = { language: key.language, compile, cases }
  hooks?.onSubDone?.()
  return { sub: toSubResult(paperSub.id, key, scored.score, scored.verdict, detail) }
}

function runCase(
  pack: LanguagePack,
  built: { runCommand: string[] },
  paths: QuestionPaths,
  stdin: string,
  key: Extract<AnswerKey, { kind: 'code' }>,
  options: GradeOptions,
  hooks?: GradeHooks,
): Promise<CaseOutcome> {
  return new Promise<CaseOutcome>((resolvePromise) => {
    let stdout = ''
    let stderr = ''
    let done = false
    const finish = (outcome: CaseOutcome): void => {
      if (done) return
      done = true
      hooks?.registerRunner?.(null)
      resolvePromise(outcome)
    }

    let runner: Runner
    try {
      runner = startProcess(
        {
          command: built.runCommand,
          cwd: paths.workspaceDir,
          env: envWithToolchain(pack, join(paths.buildDir, 'tmp')),
          timeoutMs: key.timeLimitMs ?? options.timeLimitFallbackMs ?? 10_000,
          memoryLimitMb: key.memoryLimitMb ?? options.memoryFallbackMb ?? 512,
          ...(options.sandbox !== undefined ? { sandbox: options.sandbox } : {}),
        },
        {
          onStdout: (data) => {
            stdout += data
          },
          onStderr: (data) => {
            stderr += data
          },
          onExit: (exit) => {
            // 用例的"空输出 / exit 2"里混着一种不是学生的问题：runner-host 自己起不来。
            // 认出来就标 error，让 gradeCodeSub 整批停，而不是记一条 fail。
            const environment = hostFailureFrom(stderr)
            finish({
              stdout,
              stderr,
              exitCode: exit.exitCode,
              stopReason: exit.stopReason,
              durationMs: exit.durationMs,
              ...(environment !== undefined ? { error: `容器宿主异常：${environment}` } : {}),
            })
          },
        },
      )
    } catch (error) {
      finish({ stdout, stderr: errorText(error), exitCode: null, stopReason: 'exit', durationMs: 0, error: errorText(error) })
      return
    }

    hooks?.registerRunner?.(runner)
    runner.write(stdin)
    runner.eof()
  })
}

function safeSegment(value: string): string {
  const out = value.replace(/[^\w.-]/g, '_')
  return out === '' || out === '.' || out === '..' ? '_' : out
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
