/**
 * 判题 worker（子进程入口）。
 *
 * 主进程 spawn 它，把批次/答案路径与工具链位置传进来；这里负责：
 *  - 读两份输入、配对校验；
 *  - 按名单并发判（默认 4），每个学生串行；每个小问开始前发进度；
 *  - 判完一个学生就 `process.send` 一条结果，主进程立刻落盘；
 *  - 收到 cancel 就杀掉正在跑的学生程序，把已判的结果留在主进程。
 *
 * 它不写 `results.json`：落盘是主进程的事，worker 崩了也不弄坏已有结果。
 */
import { loadInputs } from './batch.ts'
import { GradeCancelled, GradeEnvironmentError, gradeStudent } from './grade.ts'
import type { ParentCommand, WorkerMessage } from './protocol.ts'
import { initSandbox, type Runner } from '@hust-exam/runner-core'
import { countProgressUnits } from '@hust-exam/grader-core'

let cancelled = false
let started = false
const runners = new Set<Runner>()

process.on('message', (raw: unknown) => {
  const command = asCommand(raw)
  if (command === undefined) return
  if (command.type === 'cancel') {
    cancelled = true
    for (const runner of runners) void runner.killAndWait(3000).catch(() => undefined)
    return
  }
  if (started) return
  started = true
  void run(command.job)
})

process.on('disconnect', () => process.exit(0))

async function run(job: import('./protocol.ts').GradeJob): Promise<void> {
  // worker 是独立进程，runner-core 的沙箱状态不会从主进程继承过来；
  // 不初始化的话 ensureWorkspaceGranted 会静默 no-op，容器读 main.c 会 Permission denied。
  if (job.sandbox !== undefined) {
    const state = await initSandbox({ hostPath: job.sandbox.host, toolsRoot: job.toolsRoot })
    if (state.host === null) {
      finish({ type: 'fatal', message: `沙箱未就绪：${state.reason}` })
      return
    }
  }

  let loaded
  try {
    loaded = await loadInputs(job.batchPath, job.answerPath)
  } catch (error) {
    finish({ type: 'fatal', message: errorText(error) })
    return
  }

  const { batch, answer } = loaded
  const roster = batch.students
  const wanted = job.studentIds === undefined ? undefined : new Set(job.studentIds)
  if (wanted !== undefined) {
    const missing = [...wanted].filter((studentId) => !roster.some((item) => item.studentId === studentId))
    if (missing.length > 0) {
      finish({ type: 'fatal', message: `名单里没有这些学号：${missing.join('、')}` })
      return
    }
  }
  const students = wanted === undefined ? roster : roster.filter((item) => wanted.has(item.studentId))
  if (students.length === 0) {
    finish({ type: 'fatal', message: '没有要判的学生' })
    return
  }

  const totalCount = students.length
  let gradedCount = 0
  let next = 0

  /** 每个有提交的学生格数相同（小问 1 格 + 编程小问每条用例 1 格） */
  const perStudent = countProgressUnits(batch.paper, answer.answer)
  const baselineUnits = job.baselineUnits
  const totalUnits = job.totalUnits
  let doneUnits = 0

  const options = {
    toolsRoot: job.toolsRoot,
    languagesDir: job.languagesDir,
    runtimeDir: job.runtimeDir,
    installRoot: job.installRoot,
    workRoot: job.workRoot,
    ...(job.sandbox !== undefined ? { sandbox: job.sandbox } : {}),
  }

  const workerLoop = async (): Promise<void> => {
    while (!cancelled) {
      const index = next
      next += 1
      if (index >= students.length) return
      const student = students[index]
      if (student === undefined) return

      const submission = batch.submissions.get(student.studentId)
      const submissionError = batch.submissionErrors.get(student.studentId)

      // 缺考 / 交卷校验不过的学生不占格；有提交的按整卷格数算，
      // 中途提前退出（交卷内容坏了）时在判完那一步一次补齐。
      const hasSubmission = submission !== undefined
      const studentTotalUnits = hasSubmission ? perStudent.units : 0
      const studentTotalSubs = hasSubmission ? perStudent.subs : 0
      let studentDoneUnits = 0
      let studentDoneSubs = 0
      let currentSubId = ''

      const emitProgress = (subId: string): void => {
        send({
          type: 'progress',
          studentId: student.studentId,
          subId,
          gradedCount,
          totalCount,
          doneUnits: baselineUnits + doneUnits,
          totalUnits,
          studentDoneSubs,
          studentTotalSubs,
        })
      }

      let result
      try {
        result = await gradeStudent({
          studentId: student.studentId,
          name: student.name,
          ...(submission !== undefined ? { submission } : {}),
          ...(submissionError !== undefined ? { submissionError } : {}),
          paper: batch.paper,
          answer: answer.answer,
          options,
          hooks: {
            onSub: (_studentId, subId) => {
              currentSubId = subId
              emitProgress(subId)
            },
            onUnit: (units) => {
              studentDoneUnits += units
              doneUnits += units
              emitProgress(currentSubId)
            },
            onSubDone: () => {
              studentDoneSubs += 1
            },
            isCancelled: () => cancelled,
            registerRunner: (runner) => {
              if (runner !== null) runners.add(runner)
            },
          },
        })
      } catch (error) {
        if (error instanceof GradeCancelled || cancelled) return
        // 判题环境/判题器自己的问题：整批停，不记到学生头上。
        cancelled = true
        for (const runner of runners) void runner.killAndWait(3000).catch(() => undefined)
        finish({
          type: 'fatal',
          message: error instanceof GradeEnvironmentError ? error.message : `判题器内部错误：${errorText(error)}`,
        })
        return
      }

      if (studentDoneUnits < studentTotalUnits) doneUnits += studentTotalUnits - studentDoneUnits
      if (cancelled) return
      send({ type: 'student', result })
      gradedCount += 1
    }
  }

  const concurrency = Math.max(1, Math.min(job.concurrency, 8))
  await Promise.all(Array.from({ length: concurrency }, () => workerLoop()))
  finish(cancelled ? { type: 'cancelled' } : { type: 'done' })
}

function send(message: WorkerMessage): void {
  process.send?.(message)
}

function finish(message: WorkerMessage): void {
  const exit = (): void => process.exit(0)
  if (process.send === undefined) {
    exit()
    return
  }
  process.send(message, () => exit())
  setTimeout(exit, 2000).unref()
}

function asCommand(raw: unknown): ParentCommand | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const type = (raw as { type?: unknown }).type
  if (type === 'cancel') return { type: 'cancel' }
  if (type !== 'start') return undefined
  const job = (raw as { job?: unknown }).job
  if (typeof job !== 'object' || job === null) return undefined
  if (typeof (job as { batchPath?: unknown }).batchPath !== 'string') return undefined
  if (typeof (job as { answerPath?: unknown }).answerPath !== 'string') return undefined
  return { type: 'start', job: job as import('./protocol.ts').GradeJob }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
