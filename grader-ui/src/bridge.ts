/**
 * 页面侧的桥：只认识主进程暴露的 `window.hustGrader`。
 *
 * 形状与 `grader-shell/src/ipc.ts` 各写一份（照客户端的做法），改一边记得改另一边。
 * 浏览器里没有这个对象——页面只用于桌面壳，不做浏览器降级。
 */
import type {
  AnswerValue,
  Paper,
  ResultsFile,
  StudentResult,
  SubmissionPackage,
} from '@hust-exam/shared'

export interface AppInfo {
  version: string
  dataRoot: string
  fallback: boolean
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

export interface PairSummary {
  batchId: string
  examId: string
  examTitle?: string
  studentCount: number
  maxTotal: number
  paperSha256: string
  answerSha256: string
  paper: Paper
}

export type PairResult =
  | { ok: true; summary: PairSummary; existing: ResultsFile | null }
  | { ok: false; errors: string[] }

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
}

export type GradePhase = 'idle' | 'grading' | 'stopping' | 'done' | 'cancelled' | 'error'

export interface GradeState {
  phase: GradePhase
  gradedCount: number
  totalCount: number
  message?: string
}

export type StartResult = { status: 'started' } | { status: 'failed'; message: string }
export type ScoreResult = { ok: true; results: ResultsFile } | { ok: false; message: string }
export type ExportResult =
  | { status: 'canceled' }
  | { status: 'exported'; path: string }
  | { status: 'failed'; message: string }

export interface GraderApi {
  appInfo(): Promise<AppInfo>
  openBatch(): Promise<FilePick>
  openAnswer(): Promise<FilePick>
  adoptPaths(batchPath: string, answerPath: string): Promise<AdoptPathsResult>
  pair(): Promise<PairResult>
  start(request: { studentIds?: string[] }): Promise<StartResult>
  stop(): Promise<void>
  loadResults(): Promise<ResultsFile | null>
  studentDetail(studentId: string): Promise<StudentDetail>
  score(request: { studentId: string; target: string; value: number }): Promise<ScoreResult>
  exportResults(request: { format: 'xlsx' | 'csv' }): Promise<ExportResult>
  reset(): Promise<void>
  onProgress(listener: (progress: GradeProgress) => void): () => void
  onStudent(listener: (result: StudentResult) => void): () => void
  onState(listener: (state: GradeState) => void): () => void
}

declare global {
  interface Window {
    hustGrader?: GraderApi
  }
}

export function graderApi(): GraderApi | null {
  return window.hustGrader ?? null
}
