/** 重跑（诊断）的请求/结果形状：页面、主进程、重跑 worker 共用。 */
import type { CaseVerdict, StopReason } from '@hust-exam/shared'
import type { SandboxSpec } from '@hust-exam/runner-core'

export interface RerunCase {
  name: string
  verdict: CaseVerdict
  durationMs: number
  exitCode: number | null
  stopReason: StopReason
  label?: string
  /** 完整用例输入（答案侧） */
  input: string
  /** 完整期望输出（no-crash 为空） */
  expected: string
  /** 完整实际输出 */
  actual: string
}

export interface RerunResult {
  status: 'ok'
  studentId: string
  subId: string
  language: string
  compile: { ok: boolean; durationMs: number; diagnostics: string[] }
  cases: RerunCase[]
}

export type RerunResponse = RerunResult | { status: 'failed'; message: string } | { status: 'cancelled' }

/** 主进程 → 重跑 worker。 */
export interface RerunJob {
  batchPath: string
  answerPath: string
  toolsRoot: string
  languagesDir: string
  runtimeDir: string
  installRoot: string
  /** 重跑临时工作区：`<dataRoot>/<batchId>/rerun/` */
  workRoot: string
  studentId: string
  subId: string
  caseName?: string
  sandbox?: SandboxSpec
}
