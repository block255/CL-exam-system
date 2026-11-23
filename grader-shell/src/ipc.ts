/** 壳 ↔ 判题页面的 IPC 通道与返回形状（页面侧 `grader-ui/src/bridge.ts` 照抄一份）。 */
import type {
  AnswerValue,
  Paper,
  ResultsFile,
  RosterEntry,
  StudentResult,
  SubmissionPackage,
} from '@hust-exam/shared'
import type { RecordEntry } from './store.ts'
import type { GraderSettings } from './settings.ts'

export const CHANNELS = {
  appInfo: 'grader:app-info',
  openBatch: 'grader:open-batch',
  openAnswer: 'grader:open-answer',
  adoptPaths: 'grader:adopt-paths',
  pair: 'grader:pair',
  preflight: 'grader:preflight',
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
  save: 'grader:save',
  saveState: 'grader:save-state',
  records: 'grader:records',
  recordOpen: 'grader:record-open',
  recordDelete: 'grader:record-delete',
  rerun: 'grader:rerun',
  rerunCancel: 'grader:rerun-cancel',
} as const

export interface AppInfo {
  version: string
  /** `<软件目录>\data`（不可写时回落 `%LOCALAPPDATA%`） */
  dataRoot: string
  fallback: boolean
  settings: GraderSettings
  save: SaveState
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
  /** 这份答案实际用到的语言（预检逐门探测的） */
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
  /** 题面/选项/顺序都在这份里；页面直接拿去渲染 */
  paper: Paper
  /** 名单（含没交卷的）；判题前左栏也要能显示 */
  students: RosterEntry[]
  /** 配对三项（格式与 schema / 试卷哈希 / examId） */
  checks: PairCheck[]
}

/** 当前进行中的一轮批改（用于首页打开记录后接着批）。 */
export interface RunSummary {
  done: number
  total: number
  /** 本轮还没重改的学生（暂停时页面上标「待重改」） */
  pending: string[]
  /** 续批基线：本轮已判完的格数 */
  doneUnits: number
  /** 本轮总格数（小问 + 全部判分用例） */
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
  /** 本轮已完成格数（含续批基线） */
  doneUnits: number
  /** 本轮总格数（小问 + 全部判分用例） */
  totalUnits: number
  studentDoneSubs: number
  studentTotalSubs: number
}

export type GradePhase = 'idle' | 'grading' | 'pausing' | 'paused' | 'done' | 'error'

export interface GradeState {
  phase: GradePhase
  /** 本轮已批改人数（没有进行中的一轮时显示记录的已判人数） */
  gradedCount: number
  /** 本轮目标人数（没有进行中的一轮时显示记录的学生数） */
  totalCount: number
  /** 本轮还剩多少人没批改；没有进行中的一轮时为 0 */
  runRemaining: number
  /** 本轮还没重改的学生 id（暂停时页面标「待重改」） */
  runPending: string[]
  /** 本轮正在判的学号（学生行显示 `◐`；判完移出） */
  inFlight: string[]
  /** 本轮已完成格数（含续批基线） */
  doneUnits: number
  /** 本轮总格数（小问 + 全部判分用例） */
  totalUnits: number
  message?: string
}

export interface StartRequest {
  /** 不给 = 接着当前这一轮/续判；给了就开一轮只批这些人的新批改 */
  studentIds?: string[]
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
  | { status: 'exported'; path: string; at: string }
  | { status: 'failed'; message: string }

/** 当前判题记录的落盘状态（顶栏常驻显示）。 */
export interface SaveState {
  path?: string
  savedAt?: string
  dirty: boolean
  error?: string
  /** `source.json` 写失败：记录已保存，但首页「打开」可能需要重新选文件 */
  sourceError?: string
}

export type SaveResult =
  | { status: 'saved'; path: string; savedAt: string }
  | { status: 'failed'; message: string }

export type RecordListResult = { records: RecordEntry[] } | { ok: false; message: string }

export type RecordDeleteResult = { ok: true } | { ok: false; message: string }

export interface RerunRequest {
  studentId: string
  subId: string
  /** 不给 = 重跑这道题的全部用例；给了 = 只重跑这一条 */
  caseName?: string
}

export type { RecordEntry }
export type { RerunCase, RerunResponse, RerunResult } from './rerun-types.ts'
export type { StudentResult }
