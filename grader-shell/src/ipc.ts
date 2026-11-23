/** 壳 ↔ 判题页面的 IPC 通道与返回形状（页面侧 `grader-ui/src/bridge.ts` 照抄一份）。 */
import type {
  AnswerValue,
  Paper,
  ResultsFile,
  StudentResult,
  SubmissionPackage,
} from '@hust-exam/shared'
import type { GraderSettings } from './settings.ts'

export const CHANNELS = {
  appInfo: 'grader:app-info',
  openBatch: 'grader:open-batch',
  openAnswer: 'grader:open-answer',
  adoptPaths: 'grader:adopt-paths',
  pair: 'grader:pair',
  start: 'grader:start',
  stop: 'grader:stop',
  progress: 'grader:progress',
  student: 'grader:student',
  state: 'grader:state',
  loadResults: 'grader:results',
  studentDetail: 'grader:student-detail',
  score: 'grader:score',
  exportResults: 'grader:export',
  reset: 'grader:reset',
} as const

export interface AppInfo {
  version: string
  /** `<软件目录>\data`（不可写时回落 `%LOCALAPPDATA%`） */
  dataRoot: string
  fallback: boolean
  settings: GraderSettings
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
  /** 题面/选项/顺序都在这份里；页面直接拿去渲染 */
  paper: Paper
}

export type PairResult =
  | { ok: true; summary: PairSummary; existing: ResultsFile | null }
  | { ok: false; errors: string[] }

/** 从「最近打开」里取回一对路径（文件可能已经不在了）。 */
export type AdoptPathsResult =
  | { ok: true; batchPath: string; answerPath: string }
  | { ok: false; message: string }

export interface StudentSubmissionInfo {
  submittedAt: string
  reason: SubmissionPackage['reason']
  edition?: SubmissionPackage['edition']
  debugOverride?: SubmissionPackage['debugOverride']
  client?: SubmissionPackage['client']
  events?: SubmissionPackage['events']
}

/** 点开某个学生时按需取：作答 + 代码文件内容（不把整包提交塞给页面）。 */
export interface StudentDetail {
  studentId: string
  name: string
  /** 小问 id → 作答值（choice / blank / code 的 files 只是元数据） */
  answers: Record<string, AnswerValue>
  /** 小问 id → 文件名 → 内容（只有 code 小问有） */
  files: Record<string, Record<string, string>>
  submission?: StudentSubmissionInfo
  /** 提交包读不出来 / 校验失败时的原因 */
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

export interface StartRequest {
  /** 不给 = 只判还没判的（续判）；给了就只判这些人 */
  studentIds?: string[]
}

export type StartResult = { status: 'started' } | { status: 'failed'; message: string }

export interface ScoreRequest {
  studentId: string
  /** 小问 id，或 `"total"` */
  target: string
  value: number
}

export type ScoreResult = { ok: true; results: ResultsFile } | { ok: false; message: string }

export interface ExportRequest {
  format: 'xlsx' | 'csv'
}

export type ExportResult =
  | { status: 'canceled' }
  | { status: 'exported'; path: string }
  | { status: 'failed'; message: string }

export type { StudentResult }
