/**
 * 页面侧的桥：只认识主进程暴露的 `window.hustGrader`。
 *
 * 形状与 `grader-shell/src/ipc.ts` 各写一份（照客户端的做法），改一边记得改另一边。
 * 浏览器里没有这个对象——页面只用于桌面壳，不做浏览器降级。
 */
import type {
  AnswerValue,
  CaseVerdict,
  Paper,
  ResultsFile,
  RosterEntry,
  StopReason,
  StudentResult,
  SubmissionPackage,
  UpdateCheckReply,
  UpdateDownloadReply,
  UpdateProgress,
} from '@hust-exam/shared'

export interface SaveState {
  path?: string
  savedAt?: string
  dirty: boolean
  error?: string
  sourceError?: string
}

export interface AppInfo {
  version: string
  dataRoot: string
  fallback: boolean
  save: SaveState
  settings: {
    lastBatchDir?: string
    lastAnswerDir?: string
    exportDir?: string
    recent?: Array<{ batchPath: string; answerPath: string; title: string; at: string }>
  }
}

export type FilePick =
  | { status: 'canceled' }
  | { status: 'loaded'; path: string; name: string; size: number }
  | { status: 'failed'; message: string }

export interface PairCheck {
  id: 'format' | 'paper' | 'examId'
  label: string
  ok: boolean
  detail?: string
}

export interface PreflightIssue {
  code: string
  message: string
}

export interface PreflightResult {
  ok: boolean
  issues: PreflightIssue[]
  languages: string[]
}

export interface PairSummary {
  batchId: string
  examId: string
  examTitle?: string
  studentCount: number
  maxTotal: number
  paperSha256: string
  answerSha256: string
  paper: Paper
  students: RosterEntry[]
  checks: PairCheck[]
}

export interface RunSummary {
  done: number
  total: number
  pending: string[]
  doneUnits: number
  totalUnits: number
}

export type PairResult =
  | {
      ok: true
      summary: PairSummary
      existing: ResultsFile | null
      preflight: PreflightResult
      run: RunSummary | null
    }
  | { ok: false; errors: string[]; checks: PairCheck[]; preflight: PreflightResult | null }

export type AdoptPathsResult = { ok: true; batchPath: string; answerPath: string } | { ok: false; message: string }

export interface StudentDetail {
  studentId: string
  name: string
  answers: Record<string, AnswerValue>
  files: Record<string, Record<string, string>>
  submission?: {
    submittedAt: string
    reason: SubmissionPackage['reason']
    edition?: SubmissionPackage['edition']
    debugOverride?: SubmissionPackage['debugOverride']
    client?: SubmissionPackage['client']
    events?: SubmissionPackage['events']
  }
  error?: string
}

export interface GradeProgress {
  studentId: string
  subId: string
  gradedCount: number
  totalCount: number
  doneUnits: number
  totalUnits: number
  studentDoneSubs: number
  studentTotalSubs: number
}

export type GradePhase = 'idle' | 'grading' | 'pausing' | 'paused' | 'done' | 'error'

export interface GradeState {
  phase: GradePhase
  gradedCount: number
  totalCount: number
  runRemaining: number
  runPending: string[]
  /** 本轮正在判的学号（学生行显示 `◐`；判完移出） */
  inFlight: string[]
  doneUnits: number
  totalUnits: number
  message?: string
}

export type StartResult =
  | {
      status: 'started'
      gradedCount: number
      totalCount: number
      runRemaining: number
      runPending: string[]
      doneUnits: number
      totalUnits: number
    }
  | { status: 'failed'; message: string }
export type ScoreResult = { ok: true; results: ResultsFile } | { ok: false; message: string }
export type ExportResult =
  | { status: 'canceled' }
  | { status: 'exported'; path: string; at: string }
  | { status: 'failed'; message: string }
export type SaveResult =
  | { status: 'saved'; path: string; savedAt: string }
  | { status: 'failed'; message: string }

export interface RecordEntry {
  batchId: string
  title: string
  recordName: string
  recordPath: string
  savedAt: string
  bytes: number
  studentCount: number
  gradedCount: number
  missingCount: number
  errorCount: number
  pendingCount: number
  sourceOk: boolean
  broken: boolean
}

export type RecordListResult = { records: RecordEntry[] } | { ok: false; message: string }
export type RecordDeleteResult = { ok: true } | { ok: false; message: string }

export interface RerunRequest {
  studentId: string
  subId: string
  caseName?: string
}

export interface RerunCase {
  name: string
  verdict: CaseVerdict
  durationMs: number
  exitCode: number | null
  stopReason: StopReason
  label?: string
  input: string
  expected: string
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

/** 检查更新的桥（`发布与更新.md` §3）：主进程干活，这里只转达；形状与 `exam-ui` 的 `UpdateBridge` 一致。 */
export interface UpdateBridge {
  check(): Promise<UpdateCheckReply>
  download(): Promise<UpdateDownloadReply>
  cancel(): Promise<void>
  openFolder(): Promise<void>
  onProgress(listener: (progress: UpdateProgress) => void): () => void
}

export interface GraderApi {
  appInfo(): Promise<AppInfo>
  openBatch(): Promise<FilePick>
  openAnswer(): Promise<FilePick>
  adoptPaths(batchPath: string, answerPath: string): Promise<AdoptPathsResult>
  pair(): Promise<PairResult>
  preflight(): Promise<PreflightResult>
  start(request: { studentIds?: string[] }): Promise<StartResult>
  stop(): Promise<void>
  loadResults(): Promise<ResultsFile | null>
  studentDetail(studentId: string): Promise<StudentDetail>
  score(request: { studentId: string; target: string; value: number }): Promise<ScoreResult>
  exportResults(request: { format: 'xlsx' | 'csv' }): Promise<ExportResult>
  reset(): Promise<void>
  save(): Promise<SaveResult>
  records(): Promise<RecordListResult>
  recordOpen(batchId: string): Promise<PairResult>
  recordDelete(batchId: string): Promise<RecordDeleteResult>
  rerun(request: RerunRequest): Promise<RerunResponse>
  rerunCancel(): Promise<void>
  onProgress(listener: (progress: GradeProgress) => void): () => void
  onStudent(listener: (result: StudentResult) => void): () => void
  onState(listener: (state: GradeState) => void): () => void
  onSaveState(listener: (state: SaveState) => void): () => void
  /** 检查更新：预加载脚本总会暴露（判题器不分 debug / release），所以不像客户端那样可选 */
  update: UpdateBridge
}

declare global {
  interface Window {
    hustGrader?: GraderApi
  }
}

export function graderApi(): GraderApi | null {
  return window.hustGrader ?? null
}
