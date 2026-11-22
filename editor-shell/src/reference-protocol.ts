/**
 * 参考解子进程 ↔ 主进程的协议（ADR-052）。
 *
 * 单向：主进程只发 `start` / `cancel`，子进程用 `process.send` 回 `compile` / `case` /
 * `done` / `cancelled` / `error`。**不做双向长连接**——一次任务一个进程，跑完就退。
 *
 * 页面侧看不到这个文件：页面的桥在 `editor-ui/src/bridge.ts`，两边各写一份。
 */
import type { BuildDiagnostic, StopReason } from '@hust-exam/shared'

export interface ReferenceFile {
  /** 单段文件名（工作区相对路径由 runner-core 再校验一遍） */
  path: string
  content: string
}

export interface ReferenceCaseInput {
  /** 用例在 `spec.cases` 里的下标；结果按它回填 */
  index: number
  stdin: string
}

export interface ReferenceJob {
  language: string
  entryFile: string
  files: ReferenceFile[]
  cases: ReferenceCaseInput[]
  /** 单条用例时限（与判题一致，来自 `judgeTimeLimitMs`，缺省 1000） */
  timeoutMs: number
  /** 内存上限（MB，来自 `memoryLimitMb`，缺省 512） */
  memoryLimitMb: number
  compileArgs?: string[]
  /** 临时工作区根：worker 自己在下面建 `<job-uuid>\`，结束就删 */
  workRoot: string
  /** 工具链与语言包位置由壳显式给（不靠 runner-core 按包根自己猜） */
  toolsRoot: string
  languagesDir: string
  runtimeDir: string
  installRoot: string
}

export type WorkerCommand =
  | { type: 'start'; job: ReferenceJob }
  | { type: 'cancel' }

export interface CaseResult {
  /** 用例下标（回填用） */
  index: number
  ok: boolean
  /** **归一化后**的 stdout（见 `编辑模型.md` §10） */
  stdout: string
  exitCode: number | null
  stopReason: StopReason
  durationMs: number
  /** `ok: false` 时给人看的原因（超时 / 崩溃 / 退出码…） */
  message?: string
}

export type WorkerMessage =
  | { type: 'compile'; ok: boolean; durationMs: number; diagnostics: BuildDiagnostic[]; reason?: string }
  | { type: 'case'; result: CaseResult }
  | { type: 'done' }
  | { type: 'cancelled' }
  | { type: 'error'; message: string; diagnostics?: BuildDiagnostic[] }
