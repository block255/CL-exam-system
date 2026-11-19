/**
 * 一场考试的收尾：**停 → 等 → 删**。
 *
 * 为什么顺序不能反：学生程序还在跑时 `build\main.exe` 被占着，clangd 的 cwd 就是镜像目录，
 * 调试会话还攥着 inferior —— Windows 删不掉活进程占着的文件或目录（EBUSY）。
 * 所以"清场"不是一句 `rm`，而是"先确认没人占，再删；删不掉就重试"。
 *
 * `keep` 模式只停不删：回首页时答案要靠 `sessions/<examId>` 恢复。
 */
import { rm } from 'node:fs/promises'
import { clearSession } from '@hust-exam/runner-core'

export type TeardownMode = 'clear' | 'keep'

export interface TeardownDeps {
  /** 停掉所有运行中的学生程序（**要等到真的结束**），返回停了几个 */
  stopRuns(): Promise<number>
  stopDebugs(): Promise<void>
  stopLsp(): Promise<void>
}

export interface TeardownReport {
  /** 停了几个学生程序 */
  killed: number
  /** 删掉的顶层条目（`keep` 模式为空） */
  removed: string[]
  /** 第一次失败后又试了几次 */
  retries: number
}

/** 重试间隔：进程刚死时句柄释放是毫秒级，等一等就好 */
export const RM_RETRY_DELAYS_MS = [100, 300, 900]

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * 删一个目录，撞上"还被占着"就重试。
 *
 * 用在**起语言服务之前**清旧镜像：那里删不掉就等于这道题没有语言服务，
 * 而占用方（上一轮的 clangd）通常几十毫秒内就没了。
 *
 * @returns 重试了几次
 */
export async function rmWithRetry(dir: string): Promise<number> {
  for (let retries = 0; ; retries += 1) {
    try {
      await rm(dir, { recursive: true, force: true })
      return retries
    } catch (err) {
      if (retries >= RM_RETRY_DELAYS_MS.length) throw err
      await sleep(RM_RETRY_DELAYS_MS[retries] ?? 900)
    }
  }
}

export async function teardownSession(opts: {
  examId: string
  mode: TeardownMode
  deps: TeardownDeps
}): Promise<TeardownReport> {
  const killed = await opts.deps.stopRuns()
  await opts.deps.stopDebugs()
  await opts.deps.stopLsp()

  if (opts.mode === 'keep') return { killed, removed: [], retries: 0 }

  let retries = 0
  for (;;) {
    try {
      return { killed, removed: await clearSession(opts.examId), retries }
    } catch (err) {
      if (retries >= RM_RETRY_DELAYS_MS.length) throw err
      await sleep(RM_RETRY_DELAYS_MS[retries] ?? 900)
      retries += 1
    }
  }
}
