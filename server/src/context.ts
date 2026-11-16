/**
 * 服务进程的共享上下文。
 *
 * 单独一个文件是为了避免 `index.ts` 与 `admin.ts` 互相 import 造成循环。
 * **`run` 是可变的**：状态转移之后就地替换，所有人看到同一份。
 */
import type { ExamPolicy, RunConfig } from '@hust-exam/shared'
import type { ServerConfig } from './config.ts'
import type { LoadedPaper } from './paper.ts'
import type { RosterEntry } from './roster.ts'
import type { TokenStore } from './auth.ts'
import type { Presence } from './presence.ts'
import type { Gate } from './limits.ts'
import { appendAudit } from './audit.ts'
import { advanceByClock, saveRun } from './run.ts'

export interface Context {
  config: ServerConfig
  /** 场次定义与状态。转移时**整个换掉**（`ctx.run = next`），别原地改字段 */
  run: RunConfig
  paper: LoadedPaper
  roster: Map<string, RosterEntry>
  tokens: TokenStore
  presence: Presence
  policy: ExamPolicy
  /** 收卷的并发闸门（同时处理多少份、队列多深）*/
  uploads: Gate
  /** 进程启动时刻（`/admin/state` 里给老师看）*/
  bootedAt: string
}

/**
 * 按时间推进状态：到 `startAt` 自动开考、到 `endAt` 自动结束。**变了就落盘**。
 *
 * 每个请求开头调一次。没变化时是一次纯计算，不碰磁盘；
 * 变化一场考试最多发生两次，所以不用定时器。
 */
export async function tickRun(ctx: Context): Promise<void> {
  const next = advanceByClock(ctx.run, new Date())
  if (next === ctx.run) return

  const from = ctx.run.status
  ctx.run = next
  await saveRun(ctx.config, next)
  await appendAudit(
    ctx.config,
    from === 'ready' ? '开考（到点自动）' : '结束（到点自动）',
    `场次 ${next.examId}`,
  )
}
