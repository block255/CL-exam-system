/**
 * 重跑 worker（子进程入口）：收一个活、跑完、把结果发回去、退出。
 *
 * 放在独立进程里跑，跟判题 worker 同一个理由：编译/运行卡死能杀，崩了不带走窗口。
 */
import { runRerun } from './rerun.ts'
import type { RerunParentCommand, RerunWorkerMessage } from './protocol.ts'
import type { RerunJob } from './rerun-types.ts'

let started = false

process.on('message', (raw: unknown) => {
  const job = asJob(raw)
  if (job === null || started) return
  started = true
  void run(job)
})

process.on('disconnect', () => process.exit(0))

async function run(job: RerunJob): Promise<void> {
  try {
    const result = await runRerun(job)
    finish({ type: 'done', result })
  } catch (error) {
    finish({ type: 'fatal', message: error instanceof Error ? error.message : String(error) })
  }
}

function send(message: RerunWorkerMessage): void {
  process.send?.(message)
}

function finish(message: RerunWorkerMessage): void {
  const exit = (): void => process.exit(0)
  if (process.send === undefined) {
    exit()
    return
  }
  process.send(message, () => exit())
  setTimeout(exit, 2000).unref()
}

function asJob(raw: unknown): RerunJob | null {
  if (typeof raw !== 'object' || raw === null) return null
  const command = raw as Partial<RerunParentCommand>
  if (command.type !== 'start') return null
  const job = command.job
  if (typeof job !== 'object' || job === null) return null
  const candidate = job as Partial<RerunJob>
  if (typeof candidate.batchPath !== 'string') return null
  if (typeof candidate.answerPath !== 'string') return null
  if (typeof candidate.workRoot !== 'string') return null
  if (typeof candidate.studentId !== 'string') return null
  if (typeof candidate.subId !== 'string') return null
  return job as RerunJob
}
