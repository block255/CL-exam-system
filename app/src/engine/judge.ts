/**
 * 可见用例的判定（纯函数，客户端与判题器口径一致）。
 *
 * 两条规则（2026-11-22 定）：
 *  - `stdout`（缺省）：归一化后**输出与期望一致**就算过；退出码不参与判定
 *    （`return 1`、忘写 `return 0`、`-1` 都不影响），只有"没跑完/失控"才不过；
 *  - `no-crash`：**只要程序没崩就算过**——不看输出，也不看退出码；
 *    超时 / 内存超限 / 被停 / 输出超限 / 崩溃码一律不过。
 *
 * 崩溃码用 `describeExit` 判：`0xC0000000–0xC0000FFF` 与断点、C++ 异常；
 * 普通非零退出码（包括 `abort` 常见的 3）不算崩溃。
 */
import { describeExit, type CaseExpect, type StopReason } from '@hust-exam/shared'
import { compareStdout, type DiffSegment } from './compare.ts'

export type CaseStatus = 'pending' | 'running' | 'pass' | 'diff' | 'timeout' | 'crash' | 'build-failed'

export interface Outcome {
  buildOk: boolean
  stdout: string
  stderr: string
  exitCode: number | null
  stopReason: StopReason
  durationMs: number
}

export interface CaseVerdict {
  status: CaseStatus
  actual: string
  /** 差异分段：期望侧标绿、实际侧标红；通过或没跑时不填 */
  diff?: { expected: DiffSegment[]; actual: DiffSegment[] }
  exitLabel?: string
  durationMs: number
}

/** 这几种退出方式算"没跑完/失控"：两种判定都直接不过，不比对输出。 */
function failedToFinish(kind: string): boolean {
  return kind === 'crash' || kind === 'timeout' || kind === 'killed' || kind === 'truncated' || kind === 'memory'
}

export function judgeCase(expected: string, outcome: Outcome, expect: CaseExpect = 'stdout'): CaseVerdict {
  const exit = describeExit(outcome.exitCode, outcome.stopReason)
  const base = { actual: outcome.stdout, exitLabel: exit.label, durationMs: outcome.durationMs }

  if (exit.kind === 'timeout') return { ...base, status: 'timeout' }
  if (failedToFinish(exit.kind)) return { ...base, status: 'crash' }

  // 到这里说明程序结束了；退出码是 0 / 1 / -1 / 3 都不影响判定
  if (expect === 'no-crash') return { ...base, status: 'pass' }

  const diff = compareStdout(expected, outcome.stdout)
  return diff.same ? { ...base, status: 'pass' } : { ...base, status: 'diff', diff }
}
