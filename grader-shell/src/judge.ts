/**
 * 一条用例的判定（纯函数）。
 *
 * 口径与客户端 `app/src/engine/judge.ts` 一致（2026-11-22 定）：
 *  - `stdout`：输出对上就算过，**退出码不参与**；只有崩溃 / 超时 / 内存 / 被停 / 输出超限不过；
 *  - `no-crash`：只要程序没崩就算过，输出与退出码都不看。
 */
import {
  describeExit,
  stdoutMatches,
  type CaseExpect,
  type CaseVerdict,
  type StopReason,
} from '@hust-exam/shared'

export interface CaseOutcome {
  stdout: string
  stderr: string
  exitCode: number | null
  stopReason: StopReason
  durationMs: number
  /** 起不了进程 / 判题器自身出错（不是学生程序的问题） */
  error?: string
}

export interface JudgedCase {
  verdict: CaseVerdict
  expectedPreview: string
  actualPreview: string
  exitCode: number | null
  stopReason: StopReason
  durationMs: number
  /** 崩溃/超时的中文短说明（只有不过的时候有） */
  label?: string
}

/** 判题记录只留前后各 200 字符；要看全文去重跑。 */
export function preview(text: string): string {
  if (text.length <= 400) return text
  return `${text.slice(0, 200)}…${text.slice(-200)}`
}

export function judgeCase(expected: string, outcome: CaseOutcome, expect: CaseExpect = 'stdout'): JudgedCase {
  const exit = describeExit(outcome.exitCode, outcome.stopReason)
  const base = {
    expectedPreview: preview(expect === 'no-crash' ? '' : expected),
    actualPreview: preview(outcome.stdout),
    exitCode: outcome.exitCode,
    stopReason: outcome.stopReason,
    durationMs: outcome.durationMs,
  }

  if (outcome.error !== undefined) return { ...base, verdict: 'error', label: outcome.error }
  if (exit.kind === 'timeout') return { ...base, verdict: 'timeout', label: exit.label }
  if (exit.kind === 'memory') return { ...base, verdict: 'mem', label: exit.label }
  if (exit.kind === 'killed' || exit.kind === 'truncated') return { ...base, verdict: 'killed', label: exit.label }
  if (exit.kind === 'crash') return { ...base, verdict: 'crash', label: exit.label }

  if (expect === 'no-crash') return { ...base, verdict: 'pass' }
  return stdoutMatches(expected, outcome.stdout)
    ? { ...base, verdict: 'pass' }
    : { ...base, verdict: 'fail' }
}
