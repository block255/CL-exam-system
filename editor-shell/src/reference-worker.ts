/**
 * 参考解子进程入口（ADR-052；ESM 产物 `dist/reference-worker.mjs`）。
 *
 * 主进程用 `spawn(process.execPath, [本文件], { ELECTRON_RUN_AS_NODE: '1', stdio: […, 'ipc'] })`
 * 起它；这里只做四件事：收 `start` / `cancel`、跑 `runReferenceJob`、把进度与结果
 * `process.send` 回去、清掉自己的临时工作区。
 *
 * **不套 AppContainer**：跑的是老师自己的参考解，不是敌对输入（ADR-052）。
 */
import { rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { Runner } from '@hust-exam/runner-core'
import { runReferenceJob } from './reference-job.ts'
import type { ReferenceJob, WorkerCommand, WorkerMessage } from './reference-protocol.ts'

let current: Runner | null = null
let canceled = false
let started = false

process.on('message', (raw: unknown) => {
  const command = asCommand(raw)
  if (command === undefined) return

  if (command.type === 'cancel') {
    canceled = true
    // 只结束正在跑的那一条；runReferenceJob 会在下一轮循环看到取消标记
    void current?.killAndWait(3000)
    return
  }

  if (started) return
  started = true
  void runJob(command.job)
})

// 主进程没了就跟着退，别留孤儿
process.on('disconnect', () => process.exit(0))

async function runJob(job: ReferenceJob): Promise<void> {
  const workDir = join(job.workRoot, `job-${randomUUID()}`)
  let final: WorkerMessage

  try {
    const outcome = await runReferenceJob(job, workDir, {
      onCompile: (result) => {
        send({
          type: 'compile',
          ok: result.ok,
          durationMs: result.durationMs,
          diagnostics: result.diagnostics,
          ...(result.reason !== undefined ? { reason: result.reason } : {}),
        })
      },
      onCase: (result) => send({ type: 'case', result }),
      isCancelled: () => canceled,
      registerRunner: (runner) => {
        current = runner
      },
    })

    if (outcome.canceled) final = { type: 'cancelled' }
    else if (!outcome.ok) {
      final = {
        type: 'error',
        message: outcome.message ?? '生成失败',
        ...(outcome.diagnostics.length > 0 ? { diagnostics: outcome.diagnostics } : {}),
      }
    } else final = { type: 'done' }
  } catch (error) {
    final = { type: 'error', message: error instanceof Error ? error.message : String(error) }
  } finally {
    current = null
  }

  // 先清工作区再回执：主进程收到终态时目录已经不在了
  await rm(workDir, { recursive: true, force: true }).catch(() => undefined)
  finish(final)
}

function send(message: WorkerMessage): void {
  process.send?.(message)
}

/** 发完终态再退；通道断了也别赖着。 */
function finish(message: WorkerMessage): void {
  const exit = (): void => process.exit(0)
  if (process.send === undefined) {
    exit()
    return
  }
  process.send(message, () => exit())
  setTimeout(exit, 2000).unref()
}

function asCommand(raw: unknown): WorkerCommand | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const type = (raw as { type?: unknown }).type
  if (type === 'cancel') return { type: 'cancel' }
  if (type !== 'start') return undefined
  const job = (raw as { job?: unknown }).job
  if (typeof job !== 'object' || job === null) return undefined
  if (typeof (job as { language?: unknown }).language !== 'string') return undefined
  if (!Array.isArray((job as { files?: unknown }).files)) return undefined
  if (!Array.isArray((job as { cases?: unknown }).cases)) return undefined
  return { type: 'start', job: job as ReferenceJob }
}
